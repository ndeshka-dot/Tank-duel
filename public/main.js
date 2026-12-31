import * as THREE from 'three';
import {
  DT, ARENA, HULLS, TURRETS, DEFAULT_LOADOUT, sanitizeLoadout,
  createMatch, stepMatch, emptyInput, computeBotInput,
  clamp, wrapAngle, angleTo, dirFromAngle, resolveTankCollisions,
} from './shared/sim.js';
import { AudioEngine } from './audio.js';
import { World3D } from './world.js';

const $ = id => document.getElementById(id);
const audio = new AudioEngine();
const world = new World3D($('game'));

const OVERLAYS = ['menu', 'garage', 'online', 'match-over'];
let mode = 'menu'; // menu | bot | local2p | online
let screen = 'menu';
let loadout = loadSavedLoadout();
let state = null;
let botDifficulty = 'officer';
let botMemory = {};
let matchOverShown = false;
let acc = 0;
let lastTime = performance.now();
let wpWarnTimer = 0;
let lastChargeStage = -1;
let lastSoundAt = {};

const keys = new Set();
const mouse = { x: 0, y: 0, left: false, right: false, moved: false };
let keyboardAim = false; // true after Z/X/C: keep turret off mouse aim until mouse moves again
let turretResetUntil = 0;
let aimPoint = { x: -10, z: 0 };
const raycaster = new THREE.Raycaster();
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const ndc = new THREE.Vector2();

let currentInput = emptyInput();
const net = {
  ws: null, status: 'idle', code: '', side: 0,
  snap: null, prevSnap: null, snapAt: 0, pred: null,
  self: null, opponent: null, sendTimer: 0,
};

function loadSavedLoadout() {
  try {
    const raw = JSON.parse(localStorage.getItem('mto2009-loadout') || 'null');
    return sanitizeLoadout(raw);
  } catch { return { ...DEFAULT_LOADOUT }; }
}
function saveLoadout() {
  try { localStorage.setItem('mto2009-loadout', JSON.stringify(loadout)); } catch {}
}

function setScreen(name) {
  screen = name;
  for (const id of OVERLAYS) $(id).classList.toggle('hidden', id !== name);
  const inGame = name === 'game';
  $('hud').classList.toggle('hidden', !inGame);
  $('center-banner').classList.toggle('hidden', !inGame);
  world.menuCamera = !inGame;
  world.reticle.visible = inGame;
  world.guide.visible = inGame;
  $('mode-label').textContent = name === 'online' ? 'ОНЛАЙН PvP · ЛОББИ'
    : mode === 'online' ? 'ОНЛАЙН PvP · 1v1'
    : mode === 'local2p' ? 'ЛОКАЛЬНЫЙ PvP · 1v1'
    : mode === 'bot' ? 'ДУЭЛЬ С БОТОМ · 1v1' : 'PvP ДУЭЛЬ · 3D';
  updateNetStatus();
}

function updateNetStatus() {
  const el = $('net-status');
  if (mode === 'online' || screen === 'online') {
    el.innerHTML = `<i></i> ОНЛАЙН ${net.code ? '· ' + net.code : ''}`;
    el.classList.remove('off');
  } else {
    el.innerHTML = `<i></i> ЛОКАЛЬНО`;
    el.classList.remove('off');
  }
}

function toast(text, color) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  if (color) el.style.borderColor = color;
  $('toast-area').appendChild(el);
  setTimeout(() => el.remove(), 2100);
}

function killfeed(text) {
  const el = document.createElement('div');
  el.className = 'kf-item';
  el.textContent = text;
  $('killfeed').appendChild(el);
  setTimeout(() => el.remove(), 4500);
  while ($('killfeed').children.length > 5) $('killfeed').firstChild.remove();
}

function playThrottled(type, fn, minGap = 45) {
  const now = performance.now();
  if (lastSoundAt[type] && now - lastSoundAt[type] < minGap) return;
  lastSoundAt[type] = now;
  fn();
}

function consumeEvents(events, ownIndex) {
  if (!events || !events.length) return;
  world.handleEvents(events, ownIndex);
  for (const ev of events) {
    switch (ev.type) {
      case 'fire':
        playThrottled('fire', () => audio.fire(ev.power), 60);
        break;
      case 'railgun':
        playThrottled('railgun', () => audio.railgun(ev.power, ev.charge), 30);
        break;
      case 'bounce':
        playThrottled('bounce', () => audio.bounce(), 60);
        break;
      case 'hit':
        playThrottled('hit', () => audio.hit(), 55);
        break;
      case 'explosion':
        playThrottled('explosion', () => audio.explosion(!!ev.power), 90);
        break;
      case 'tankDestroyed': {
        audio.explosion(true);
        const names = currentNames();
        killfeed(`${names[ev.by] || 'СНАРЯД'} ✕ ${names[ev.tank] || 'ТАНК'}`);
        break;
      }
      case 'pickup': {
        audio.pickup(ev.kind);
        if (ownIndex === ev.tank || mode === 'local2p') {
          const msg = ev.kind === 'repair' ? '+28 HP · РЕМОНТ'
            : ev.kind === 'energy' ? '+45 WP · ЭНЕРГИЯ' : 'WP 100% · ПЕРЕГРУЗКА';
          toast(msg, ev.kind === 'repair' ? '#78c850' : ev.kind === 'energy' ? '#46c6e8' : '#ffd15c');
        }
        break;
      }
      case 'roundStart':
        audio.countdown(true);
        toast('БОЙ!', '#f0a93b');
        break;
      case 'roundTimeout':
        toast('ВРЕМЯ ВЫШЛО', '#f0a93b');
        break;
      case 'suddenDeath':
        toast('ВНЕЗАПНАЯ СМЕРТЬ!', '#e55a42');
        break;
    }
  }
}

function currentNames() {
  if (mode === 'online' && net.snap) return net.snap.tanks.map(t => t.name);
  if (state) return state.tanks.map(t => t.name);
  return ['ИГРОК 1', 'ИГРОК 2'];
}

function updateHUD(view, ownIndex) {
  const t = view.tanks;
  $('score-0').textContent = view.scores[0];
  $('score-1').textContent = view.scores[1];
  $('round-num').textContent = view.round;
  for (let i = 0; i < 2; i++) {
    $(`hud-name-${i}`).textContent = t[i].name;
    $(`panel-name-${i}`).textContent = t[i].name;
    $(`loadout-${i}`).textContent = `${HULLS[t[i].loadout.hull].name} / ${TURRETS[t[i].loadout.turret].name}`;
    const hpPct = clamp(t[i].hp / t[i].maxHp, 0, 1) * 100;
    const wpPct = clamp(t[i].wp / t[i].maxWp, 0, 1) * 100;
    $(`hp-bar-${i}`).style.width = `${hpPct}%`;
    $(`wp-bar-${i}`).style.width = `${wpPct}%`;
    $(`hp-bar-${i}`).classList.toggle('low', hpPct < 30);
    $(`wp-bar-${i}`).classList.toggle('low', wpPct < 25);
    $(`hp-val-${i}`).textContent = Math.round(t[i].hp);
    $(`wp-val-${i}`).textContent = Math.round(t[i].wp);
  }
  const timer = $('timer');
  timer.textContent = view.phase === 'playing' ? Math.ceil(view.phaseTimer) : '--';
  timer.classList.toggle('low', view.phase === 'playing' && view.phaseTimer <= 15);

  const own = t[ownIndex];
  const turret = own ? TURRETS[own.loadout.turret] : TURRETS.railgun;
  const wpOk = own && own.wp > 0 && own.gunState !== 'reload';
  const banner = $('center-banner');
  const bTitle = $('banner-title'), bKicker = $('banner-kicker'), bSub = $('banner-sub');
  bTitle.classList.remove('lose');
  if (view.phase === 'matchEnd') {
    banner.classList.add('hidden');
    if (!matchOverShown) {
      matchOverShown = true;
      const local = mode === 'local2p';
      const won = view.matchWinner === ownIndex;
      const winnerName = view.tanks[view.matchWinner]?.name || 'ИГРОК';
      $('over-result').textContent = local ? `${winnerName} ПОБЕДИЛ!` : won ? 'ПОБЕДА!' : 'ПОРАЖЕНИЕ';
      $('over-result').classList.toggle('lose', !won && !local);
      $('over-score').textContent = `${view.scores[0]} : ${view.scores[1]}`;
      $('over-detail').textContent = local ? 'Матч завершён. Реванш — одной кнопкой!' : won ? 'Отличная дуэль, командир!' : 'Попробуйте ещё раз — реванш!';
      $('btn-rematch').classList.toggle('hidden', mode === 'online');
      setScreen('match-over');
      if (local || won) audio.win(); else audio.lose();
    }
  } else {
    banner.classList.remove('hidden');
    if (view.phase === 'countdown') {
      bKicker.textContent = `РАУНД ${view.round} · СЧЁТ ${view.scores[0]} : ${view.scores[1]}`;
      bTitle.textContent = 'ПРИГОТОВЬТЕСЬ';
      bSub.textContent = `Бой начнётся через ${Math.max(1, Math.ceil(view.phaseTimer))} сек.`;
    } else if (view.phase === 'roundEnd') {
      const won = view.roundWinner === ownIndex;
      bKicker.textContent = `РАУНД ${view.round} ЗАВЕРШЁН`;
      if (mode === 'local2p' && view.roundWinner >= 0) {
        bTitle.textContent = `${t[view.roundWinner].name} — РАУНД!`;
        bTitle.classList.remove('lose');
      } else {
        bTitle.textContent = won ? 'ПОБЕДА В РАУНДЕ!' : 'РАУНД ПРОИГРАН';
        bTitle.classList.toggle('lose', !won);
      }
      bSub.textContent = `Счёт ${view.scores[0]} : ${view.scores[1]} · пауза ${Math.max(1, Math.ceil(view.phaseTimer))} сек.`;
    } else {
      banner.classList.add('hidden');
    }
  }

  const reloadingOwn = !!(own && own.gunState === 'reload');
  $('wp-warning').textContent = reloadingOwn
    ? `БАЛЛОН ЗАРЯЖАЕТСЯ… ${Math.round(own.wp || 0)}%`
    : 'БАЛЛОН ПУСТ!';
  $('wp-warning').classList.toggle('hidden', !reloadingOwn && (wpWarnTimer <= 0 || !!wpOk));
  $('wp-hint-0').textContent = mode === 'local2p'
    ? 'WASD · мышь · ЛКМ / ПКМ' : 'Стрелки/WASD · Z→/X← башня · C исходная';
  $('wp-hint-1').textContent = mode === 'local2p'
    ? 'Стрелки · Z→/X← башня · C исходная · Enter' : `HP ${t[1].hp} · БАЛЛОН ${t[1].wp}`;
  $('controls-hint').innerHTML = mode === 'local2p'
    ? '<span><b>ИГРОК 1:</b> WASD + мышь + ЛКМ/ПКМ</span><span><b>ИГРОК 2:</b> стрелки — ход · Z→/X← — башня · C — исходная · Enter держать — очередь лучом</span><span><b>ESC</b> меню</span>'
    : '<span><b>СТРЕЛКИ</b> движение</span><span><b>Z/X</b> башня →/←</span><span><b>C</b> башня в исходную</span><span><b>SPACE/ЛКМ держать</b> очередь лучом · баллон пуст — перезарядка</span><span><b>ПКМ/SHIFT</b> мощный луч (больше расход)</span><span><b>WASD + мышь</b> тоже работают</span>';
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------
function readInput(side, tank) {
  const inp = emptyInput();
  if (side === 0) {
    // Solo/online: arrows are an alternative to WASD. In local 2P the arrows
    // belong to player 2, so player 1 keeps WASD + mouse there.
    const arrows = mode !== 'local2p';
    inp.move = ((keys.has('KeyW') || (arrows && keys.has('ArrowUp'))) ? 1 : 0)
      - ((keys.has('KeyS') || (arrows && keys.has('ArrowDown'))) ? 1 : 0);
    inp.turn = ((keys.has('KeyA') || (arrows && keys.has('ArrowLeft'))) ? 1 : 0)
      - ((keys.has('KeyD') || (arrows && keys.has('ArrowRight'))) ? 1 : 0);
    const turretLeft = keys.has('KeyQ') || (!arrows ? false : keys.has('KeyX'));
    const turretRight = keys.has('KeyE') || (!arrows ? false : keys.has('KeyZ'));
    const resetTurret = arrows && tank && (keys.has('KeyC') || performance.now() < turretResetUntil);
    if (resetTurret) {
      // C: turret back to its initial position (aligned with the hull)
      keyboardAim = true;
      inp.aim = tank.hullAngle;
    } else if (turretLeft || turretRight) {
      keyboardAim = true;
      inp.turretDelta = (turretRight ? 1 : 0) - (turretLeft ? 1 : 0);
    } else if (!keyboardAim && mouse.moved && tank) {
      inp.aim = angleTo(aimPoint.x - tank.x, aimPoint.z - tank.z);
    }
    inp.fire = mouse.left || mouse.right || keys.has('Space');
    inp.power = mouse.right || keys.has('ShiftLeft');
  } else {
    inp.move = (keys.has('ArrowUp') ? 1 : 0) - (keys.has('ArrowDown') ? 1 : 0);
    inp.turn = (keys.has('ArrowLeft') ? 1 : 0) - (keys.has('ArrowRight') ? 1 : 0);
    if (tank && (keys.has('KeyC') || performance.now() < turretResetUntil)) {
      // C: turret back to its initial position (aligned with the hull)
      inp.aim = tank.hullAngle;
    } else {
      const turretLeft = keys.has('KeyX') || keys.has('Comma');
      const turretRight = keys.has('KeyZ') || keys.has('Period');
      inp.turretDelta = (turretRight ? 1 : 0) - (turretLeft ? 1 : 0);
    }
    inp.fire = keys.has('Enter') || keys.has('Numpad0') || keys.has('Slash');
    inp.power = keys.has('ShiftRight');
  }
  return inp;
}

function updateAimPoint() {
  ndc.set(mouse.x, mouse.y);
  raycaster.setFromCamera(ndc, world.camera);
  const p = new THREE.Vector3();
  if (raycaster.ray.intersectPlane(groundPlane, p)) {
    aimPoint.x = clamp(p.x, -ARENA.halfW, ARENA.halfW);
    aimPoint.z = clamp(p.z, -ARENA.halfD, ARENA.halfD);
  }
}

window.addEventListener('mousemove', e => {
  mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  mouse.y = -(e.clientY / window.innerHeight) * 2 + 1;
  mouse.moved = true;
  keyboardAim = false;
});
window.addEventListener('mousedown', e => {
  audio.ensure();
  if (screen !== 'game') return;
  if (e.target?.closest?.('button')) return;
  if (e.button === 0) mouse.left = true;
  if (e.button === 2) mouse.right = true;
});
window.addEventListener('mouseup', e => {
  if (e.button === 0) mouse.left = false;
  if (e.button === 2) mouse.right = false;
});
window.addEventListener('contextmenu', e => e.preventDefault());
window.addEventListener('blur', () => { keys.clear(); mouse.left = mouse.right = false; });

window.addEventListener('keydown', e => {
  if (screen === 'game' && ['Enter', 'Space', 'Numpad0'].includes(e.code)) {
    e.preventDefault();
    if (document.activeElement?.tagName === 'BUTTON') document.activeElement.blur();
  }
  if (e.code === 'Escape') {
    if (screen === 'game') openMenu();
    else if (screen === 'garage' || screen === 'online') setScreen('menu');
    return;
  }
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'Slash'].includes(e.code)) e.preventDefault();
  keys.add(e.code);
  if (screen === 'game' && e.code === 'KeyC') turretResetUntil = performance.now() + 500;
  if (screen === 'online' && e.code === 'Enter' && document.activeElement === $('join-code')) joinRoom();
});
window.addEventListener('keyup', e => {
  if (screen === 'game' && ['Enter', 'Space'].includes(e.code)) e.preventDefault();
  keys.delete(e.code);
});
window.addEventListener('resize', () => world.resize());

// ---------------------------------------------------------------------------
// Local match modes
// ---------------------------------------------------------------------------
function startLocal(kind) {
  audio.ensure();
  connectWS(); // warm up websocket for quick online switch later
  mode = kind;
  acc = 0;
  matchOverShown = false;
  botMemory = {};
  const botLabel = { rookie: 'НОВИЧОК', officer: 'ОФИЦЕР', ace: 'АС' }[botDifficulty] || 'ОФИЦЕР';
  const names = kind === 'bot' ? ['ИГРОК', `БОТ · ${botLabel}`] : ['ИГРОК 1', 'ИГРОК 2'];
  const botLoadout = { hull: loadout.hull === 'wasp' ? 'hornet' : 'wasp', turret: 'railgun' };
  const loadouts = kind === 'bot' ? [loadout, botLoadout] : [loadout, loadout];
  state = createMatch({ loadouts, names, seed: (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0 });
  world.setLoadouts(state.tanks.map(t => t.loadout));
  $('killfeed').innerHTML = '';
  $('toast-area').innerHTML = '';
  setScreen('game');
  audio.click();
}

function openMenu() {
  if (mode === 'online') sendNet({ type: 'leave' });
  mode = 'menu';
  state = null;
  net.snap = null;
  net.pred = null;
  matchOverShown = false;
  keys.clear(); mouse.left = mouse.right = false;
  setScreen('menu');
  audio.click();
}

function rematch() {
  audio.click();
  if (mode === 'online') {
    sendNet({ type: 'rematch' });
    return;
  }
  startLocal(mode);
}

// ---------------------------------------------------------------------------
// Garage
// ---------------------------------------------------------------------------
function renderGarage() {
  const hullList = $('hull-list'), turretList = $('turret-list');
  hullList.innerHTML = '';
  turretList.innerHTML = '';
  for (const h of Object.values(HULLS)) {
    const b = document.createElement('button');
    b.className = 'garage-card' + (loadout.hull === h.id ? ' sel' : '');
    b.innerHTML = `<b>${h.name}</b><small>${h.desc} · HP ${h.hp} · скорость ${h.speed}</small>`;
    b.onclick = () => { loadout.hull = h.id; saveLoadout(); renderGarage(); audio.click(); };
    hullList.appendChild(b);
  }
  for (const t of Object.values(TURRETS)) {
    const b = document.createElement('button');
    b.className = 'garage-card' + (loadout.turret === t.id ? ' sel' : '');
    b.innerHTML = `<b>${t.name}</b><small>${t.desc} · урон ${t.damage} · баллон ${Math.round(100 / t.drainPerShot)} выстр.</small>`;
    b.onclick = () => { loadout.turret = t.id; saveLoadout(); renderGarage(); audio.click(); };
    turretList.appendChild(b);
  }
  const h = HULLS[loadout.hull], t = TURRETS[loadout.turret];
  $('stat-hp').style.width = `${clamp(h.hp / 140 * 100, 0, 100)}%`;
  $('stat-speed').style.width = `${clamp(h.speed / 10 * 100, 0, 100)}%`;
  $('stat-dmg').style.width = `${clamp(t.damage / 30 * 100, 0, 100)}%`;
  $('stat-wp').style.width = `${clamp(Math.round(100 / t.drainPerShot) / 20 * 100, 0, 100)}%`;
  $('stat-hp-num').textContent = h.hp;
  $('stat-speed-num').textContent = h.speed;
  $('stat-dmg-num').textContent = t.damage;
  $('stat-wp-num').textContent = Math.round(100 / t.drainPerShot);
}

// ---------------------------------------------------------------------------
// Online client
// ---------------------------------------------------------------------------
function sendNet(obj) {
  if (net.ws && net.ws.readyState === 1) net.ws.send(JSON.stringify(obj));
}

function setOnlineStatus(text, err = false) {
  const el = $('online-status');
  el.textContent = text;
  el.classList.toggle('err', err);
}

function connectWS() {
  if (location.hostname.endsWith('github.io')) {
    setOnlineStatus('Онлайн недоступен на статическом сайте — доступны бот и локальный режим.');
    return;
  }
  if (net.ws && (net.ws.readyState === 0 || net.ws.readyState === 1)) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}`);
  net.ws = ws;
  setOnlineStatus('Подключение к серверу…');
  ws.onopen = () => setOnlineStatus('Сервер онлайн. Выберите режим:');
  ws.onerror = () => setOnlineStatus('Не удалось подключиться к серверу. Обновите страницу.', true);
  ws.onclose = () => {
    if (mode === 'online') {
      setOnlineStatus('Соединение потеряно.', true);
      toast('СОЕДИНЕНИЕ ПОТЕРЯНО', '#e55a42');
      openMenu();
    }
  };
  ws.onmessage = e => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    handleNetMsg(msg);
  };
}

function handleNetMsg(msg) {
  switch (msg.type) {
    case 'queued':
      setOnlineStatus('Ищем соперника… Ожидание в очереди.');
      break;
    case 'roomCreated':
      net.code = msg.code;
      net.status = 'created';
      $('created-code').textContent = msg.code;
      $('created-code-box').classList.remove('hidden');
      setOnlineStatus(`Комната создана. Сообщите код ${msg.code} другу и ждите.`);
      updateNetStatus();
      audio.click();
      break;
    case 'error':
      setOnlineStatus(msg.message || 'Ошибка', true);
      break;
    case 'matched': {
      mode = 'online';
      net.status = 'playing';
      net.side = msg.side;
      net.self = msg.self;
      net.opponent = msg.opponent;
      net.snap = msg.snapshot;
      net.prevSnap = msg.snapshot;
      net.snapAt = performance.now();
      net.pred = null;
      net.sendTimer = 0;
      matchOverShown = false;
      const lo = msg.side === 0
        ? [msg.self.loadout, msg.opponent.loadout]
        : [msg.opponent.loadout, msg.self.loadout];
      world.setLoadouts(lo);
      $('killfeed').innerHTML = '';
      $('toast-area').innerHTML = '';
      setScreen('game');
      toast('СОПЕРНИК НАЙДЕН · БОЙ!', '#f0a93b');
      audio.click();
      break;
    }
    case 'snapshot':
      if (mode !== 'online') return;
      net.prevSnap = net.snap || msg.s;
      net.snap = msg.s;
      net.snapAt = performance.now();
      reconcilePrediction();
      consumeEvents(msg.events, net.side);
      break;
    case 'opponentLeft':
      toast('СОПЕРНИК ВЫШЕЛ', '#e55a42');
      openMenu();
      break;
    case 'pong':
      break;
  }
}

function initPrediction(tank) {
  net.pred = {
    index: net.side,
    x: tank.x, z: tank.z,
    hullAngle: tank.hullAngle, turretAngle: tank.turretAngle,
    wp: tank.wp, fireCd: 0,
    speedCur: tank.speedCur || 0, turnCur: 0,
    radius: HULLS[tank.loadout.hull].radius,
  };
}

function reconcilePrediction() {
  const s = net.snap;
  if (!s) return;
  const auth = s.tanks[net.side];
  if (!net.pred || s.phase === 'countdown' || Math.hypot(auth.x - (net.pred?.x ?? auth.x), auth.z - (net.pred?.z ?? auth.z)) > 3.5) {
    initPrediction(auth);
    return;
  }
  const p = net.pred;
  p.x += (auth.x - p.x) * 0.3;
  p.z += (auth.z - p.z) * 0.3;
  p.hullAngle = wrapAngle(p.hullAngle + wrapAngle(auth.hullAngle - p.hullAngle) * 0.3);
  p.turretAngle = wrapAngle(p.turretAngle + wrapAngle(auth.turretAngle - p.turretAngle) * 0.35);
  p.wp += (auth.wp - p.wp) * 0.35;
  p.speedCur = p.speedCur || 0;
  p.speedCur += ((auth.speedCur || 0) - p.speedCur) * 0.3;
  p.radius = HULLS[auth.loadout.hull].radius;
}

function stepPrediction(dt, inp) {
  const p = net.pred;
  const s = net.snap;
  if (!p || !s || s.phase !== 'playing') return;
  const auth = s.tanks[net.side];
  const hull = HULLS[auth.loadout.hull];
  // Mirror the server hull inertia so prediction does not overshoot
  p.turnCur = p.turnCur || 0;
  p.turnCur += clamp(clamp(inp.turn, -1, 1) * hull.turn - p.turnCur, -9 * dt, 9 * dt);
  const prevHull = p.hullAngle;
  p.hullAngle = wrapAngle(p.hullAngle + p.turnCur * dt);
  const hullDelta = wrapAngle(p.hullAngle - prevHull);
  const move = clamp(inp.move, -1, 1);
  const targetSpeed = move >= 0 ? move * hull.speed : move * hull.speed * 0.68;
  p.speedCur = p.speedCur || 0;
  const accelerating = Math.sign(targetSpeed) === Math.sign(p.speedCur)
    && Math.abs(targetSpeed) > Math.abs(p.speedCur);
  p.speedCur += clamp(targetSpeed - p.speedCur, -(accelerating ? 13 : 26) * dt, (accelerating ? 13 : 26) * dt);
  const dir = dirFromAngle(p.hullAngle);
  p.x += dir.x * p.speedCur * dt;
  p.z += dir.z * p.speedCur * dt;
  if (typeof inp.aim === 'number') {
    const diff = wrapAngle(inp.aim - p.turretAngle);
    p.turretAngle = wrapAngle(p.turretAngle + clamp(diff, -3.6 * dt, 3.6 * dt));
  } else {
    p.turretAngle = wrapAngle(p.turretAngle + hullDelta + clamp(inp.turretDelta || 0, -1, 1) * 2.0 * dt);
  }
  resolveTankCollisions({
    tanks: s.tanks.map((t, i) => i === net.side ? p : {
      x: t.x, z: t.z, radius: HULLS[t.loadout.hull].radius, alive: t.alive,
    }),
  }, p);
}

function buildOnlineView() {
  const s = net.snap;
  const prev = net.prevSnap || s;
  const alpha = clamp((performance.now() - net.snapAt) / 33, 0, 1);
  const lerp = (a, b) => a + (b - a) * alpha;
  const lerpAng = (a, b) => a + wrapAngle(b - a) * alpha;
  const tanks = s.tanks.map((t, i) => {
    if (i === net.side && net.pred) {
      return { ...t, x: net.pred.x, z: net.pred.z, hullAngle: net.pred.hullAngle,
        turretAngle: net.pred.turretAngle, wp: net.pred.wp, speedCur: net.pred.speedCur || 0, speedHint: Math.abs(currentInput.move) > 0 };
    }
    const pt = prev.tanks[i] || t;
    return { ...t, x: lerp(pt.x, t.x), z: lerp(pt.z, t.z),
      hullAngle: lerpAng(pt.hullAngle, t.hullAngle), turretAngle: lerpAng(pt.turretAngle, t.turretAngle),
      speedHint: false };
  });
  const prevShells = new Map(prev.shells.map(sh => [sh.id, sh]));
  const shells = s.shells.map(sh => {
    const ps = prevShells.get(sh.id);
    return ps ? { ...sh, x: lerp(ps.x, sh.x), z: lerp(ps.z, sh.z) } : sh;
  });
  const prevPickups = new Map(prev.pickups.map(p => [p.id, p]));
  const pickups = s.pickups.map(p => {
    const pp = prevPickups.get(p.id);
    return pp ? { ...p, x: lerp(pp.x, p.x), z: lerp(pp.z, p.z) } : p;
  });
  return { ...s, tanks, shells, pickups };
}

function quickMatch() {
  audio.ensure();
  connectWS();
  net.code = '';
  $('created-code-box').classList.add('hidden');
  sendNet({ type: 'queue', loadout, name: 'ТАНКИСТ' });
  setOnlineStatus('Ищем соперника… Ожидание в очереди.');
  audio.click();
}
function createRoom() {
  audio.ensure();
  connectWS();
  net.code = '';
  sendNet({ type: 'create', loadout, name: 'ТАНКИСТ' });
  audio.click();
}
function joinRoom() {
  audio.ensure();
  connectWS();
  const code = $('join-code').value.trim().toUpperCase();
  if (code.length !== 4) {
    setOnlineStatus('Введите 4-значный код комнаты.', true);
    return;
  }
  sendNet({ type: 'join', code, loadout, name: 'ТАНКИСТ' });
  setOnlineStatus(`Подключаемся к комнате ${code}…`);
  audio.click();
}

// ---------------------------------------------------------------------------
// UI bindings
// ---------------------------------------------------------------------------
$('mode-bot').onclick = () => startLocal('bot');
$('mode-local').onclick = () => startLocal('local2p');
$('mode-online').onclick = () => {
  audio.ensure();
  connectWS();
  setScreen('online');
  audio.click();
};
$('mode-garage').onclick = () => { renderGarage(); setScreen('garage'); audio.click(); };
$('garage-back').onclick = () => setScreen('menu');
$('garage-apply').onclick = () => { saveLoadout(); setScreen('menu'); audio.click(); };
$('online-back').onclick = () => { sendNet({ type: 'leave' }); net.code = ''; setScreen('menu'); audio.click(); };
$('btn-quick').onclick = quickMatch;
$('btn-create').onclick = createRoom;
$('btn-join').onclick = joinRoom;
$('btn-copy').onclick = () => {
  navigator.clipboard?.writeText(net.code).catch(() => {});
  toast('КОД СКОПИРОВАН', '#f0a93b');
};
$('btn-menu').onclick = openMenu;
$('btn-rematch').onclick = rematch;
$('btn-over-menu').onclick = openMenu;
$('btn-sound').onclick = () => {
  const muted = audio.toggle();
  $('btn-sound').classList.toggle('muted', muted);
  $('btn-sound').textContent = muted ? '✕' : '♫';
};
$('btn-full').onclick = () => {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.();
};
$('join-code').addEventListener('input', e => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
});

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - lastTime) / 1000, 0.1);
  lastTime = now;
  wpWarnTimer = Math.max(0, wpWarnTimer - dt);
  updateAimPoint();

  let view = null;
  let ownIndex = 0;

  if (mode === 'bot' || mode === 'local2p') {
    acc += dt;
    let steps = 0;
    while (acc >= DT && steps < 6) {
      currentInput = readInput(0, state.tanks[0]);
      const inp1 = mode === 'bot'
        ? computeBotInput(state, 1, botDifficulty, botMemory)
        : readInput(1, state.tanks[1]);
      stepMatch(state, [currentInput, inp1], DT);
      consumeEvents(state.events, 0);
      state.tanks[0].speedHint = currentInput.move !== 0;
      state.tanks[1].speedHint = inp1.move !== 0;
      acc -= DT;
      steps++;
    }
    view = state;
    ownIndex = 0;
    if (currentInput.fire && state.phase === 'playing' && state.tanks[0].alive) {
      const tk = state.tanks[0];
      if (tk.wp <= 0 || tk.gunState === 'reload') wpWarnTimer = 0.55;
    }
  } else if (mode === 'online' && net.snap) {
    currentInput = readInput(0, net.snap.tanks[net.side]);
    stepPrediction(dt, currentInput);
    net.sendTimer -= dt;
    if (net.sendTimer <= 0 && net.ws?.readyState === 1) {
      sendNet({ type: 'input', input: currentInput });
      net.sendTimer = 1 / 30;
      if (currentInput.fire && net.snap.phase === 'playing') {
        const tk = net.snap.tanks[net.side];
        if (tk.wp <= 0 || tk.gunState === 'reload') wpWarnTimer = 0.55;
      }
    }
    view = buildOnlineView();
    ownIndex = net.side;
  }

  if (view) {
    world.syncTanks(view.tanks, dt);
    world.syncEntities(view.shells, view.pickups, dt);
    const own = view.tanks[ownIndex];
    const turret = own ? TURRETS[own.loadout.turret] : TURRETS.railgun;
    if (screen === 'game') {
      world.updateAim(aimPoint, own && own.alive ? own : null, own ? (own.wp > 0 && own.gunState !== 'reload') : false);
    } else {
      world.reticle.visible = false;
      world.guide.visible = false;
    }
    world.updateCamera(view.tanks, dt, mode === 'local2p', ownIndex);
    updateHUD(view, ownIndex);
    const chargeStage = own && own.gunState === 'reload' ? Math.min(4, Math.floor(clamp(own.wp || 0, 0, 100) / 25)) : -1;
    if (chargeStage > lastChargeStage) audio.chargeTone(chargeStage / 4);
    lastChargeStage = chargeStage;
  } else {
    world.syncEntities([], [], dt);
    world.updateCamera([], dt, false, 0);
  }

  world.updateParticles(dt);
  world.render();
}

// Initial idle scene behind menu: player's hull vs the other archive hull
const idleLoadouts = [
  loadout,
  { hull: loadout.hull === 'wasp' ? 'hornet' : 'wasp', turret: 'railgun' },
];
world.setLoadouts(idleLoadouts);
world.syncTanks([
  { x: ARENA.spawns[0].x, z: ARENA.spawns[0].z,
    hullAngle: Math.PI / 2, turretAngle: Math.PI / 2, hp: HULLS[idleLoadouts[0].hull].hp, maxHp: HULLS[idleLoadouts[0].hull].hp, wp: 100, maxWp: 100, alive: true, name: 'ИГРОК 1' },
  { x: ARENA.spawns[1].x, z: ARENA.spawns[1].z,
    hullAngle: -Math.PI / 2, turretAngle: -Math.PI / 2, hp: HULLS[idleLoadouts[1].hull].hp, maxHp: HULLS[idleLoadouts[1].hull].hp, wp: 100, maxWp: 100, alive: true, name: 'ИГРОК 2' },
], 0);
setScreen('menu');
requestAnimationFrame(frame);
