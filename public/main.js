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

// --- Cheat menu (type HESOYAM in-game to open). Local bot/2P modes only:
// the online server is authoritative and ignores these flags. ---
const cheats = {
  pierceWalls: false, // прострел стен
  autoAim: false,     // автоаим: башня сама целится во врага
  autoShot: false,    // автошот: огонь по готовности и прицеливании
  botStop: false,     // бот стоп: вражеский бот замер
  god: false,         // бессмертие игрока 1
  instantReload: false, // мгновенная перезарядка игрока 1
  jump: false,         // прыжок на J (чит): можно спамить в воздухе
};
let cheatBuf = '';
function toggleCheatPanel() {
  const panel = document.getElementById('cheat-panel');
  if (!panel) return;
  panel.classList.toggle('hidden');
  const online = mode === 'online';
  panel.classList.toggle('online', online);
  panel.querySelectorAll('input[data-cheat]').forEach(inp => {
    inp.disabled = online;
    inp.checked = !!cheats[inp.dataset.cheat];
  });
  audio.ensure(); audio.click();
}
window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (e.key === 'Escape') {
    const panel = document.getElementById('cheat-panel');
    if (panel) panel.classList.add('hidden');
    return;
  }
  if (e.code && e.code.startsWith('Key')) {
    cheatBuf = (cheatBuf + e.code.slice(3).toLowerCase()).slice(-7);
    if (cheatBuf.endsWith('hesoyam')) { toggleCheatPanel(); cheatBuf = ''; }
  }
});
document.querySelectorAll('#cheat-panel input[data-cheat]').forEach(inp => {
  inp.addEventListener('change', () => {
    cheats[inp.dataset.cheat] = inp.checked;
    audio.ensure(); audio.click();
  });
});
document.getElementById('cheat-close')?.addEventListener('click', () => {
  document.getElementById('cheat-panel').classList.add('hidden');
  audio.click();
});
let screen = 'menu';
let loadout = loadSavedLoadout();
let state = null;
let botDifficulty = 'officer';
let botMemory = {};
let matchOverShown = false;
let acc = 0;
let prevLocalTanks = null; // tank pose before the last sim tick (render interpolation)
let prevOwnTurret = null; // for turret-rotation sound speed
let lastTime = performance.now();
let wpWarnTimer = 0;
let lastChargeStage = -1;
let lastSoundAt = {};

const keys = new Set();
const mouse = { left: false }; // mouse: fire button + wheel zoom only (no turret aim)
let turretResetUntil = 0;

let currentInput = emptyInput();
const net = {
  ws: null, status: 'idle', code: '', side: 0,
  snap: null, prevSnap: null, snapAt: 0, pred: null, snapBuf: [],
  corr: { x: 0, z: 0, hull: 0, turret: 0 },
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
      case 'railgunWarmup':
        audio.warmupRailgun(ev.power, ev.tank === ownIndex || mode === 'local2p');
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
  }
  const timer = $('timer');
  timer.textContent = view.phase === 'playing' ? Math.ceil(view.phaseTimer) : '--';
  timer.classList.toggle('low', view.phase === 'playing' && view.phaseTimer <= 15);

  const own = t[ownIndex];
  const turret = own ? TURRETS[own.loadout.turret] : TURRETS.railgun;
  const wpOk = own && own.gunState === 'ready';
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
    ? `ПЕРЕЗАРЯДКА… ${Math.round(own.wp || 0)}%`
    : '';
  $('wp-warning').classList.toggle('hidden', !(reloadingOwn || (wpWarnTimer > 0 && !wpOk)));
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
    // Solo/online turret: X/Z. Local 2P player 1: R/F (Q/E are camera zoom).
    const turretLeft = arrows ? keys.has('KeyX') : keys.has('KeyF');
    const turretRight = arrows ? keys.has('KeyZ') : keys.has('KeyR');
    // Turret is keyboard-only (Z/X). C drives it back in line with the hull.
    if (arrows && tank && (keys.has('KeyC') || performance.now() < turretResetUntil)) {
      inp.turretDelta = clamp(wrapAngle(tank.hullAngle - tank.turretAngle) * 4, -1, 1);
    } else {
      inp.turretDelta = (turretRight ? 1 : 0) - (turretLeft ? 1 : 0);
    }
    inp.fire = mouse.left || keys.has('Space');
    inp.jump = keys.has('KeyJ'); // прыжок
    inp.power = false; // powered-shot variant removed
  } else {
    inp.move = (keys.has('ArrowUp') ? 1 : 0) - (keys.has('ArrowDown') ? 1 : 0);
    inp.turn = (keys.has('ArrowLeft') ? 1 : 0) - (keys.has('ArrowRight') ? 1 : 0);
    if (tank && (keys.has('KeyC') || performance.now() < turretResetUntil)) {
      inp.turretDelta = clamp(wrapAngle(tank.hullAngle - tank.turretAngle) * 4, -1, 1);
    } else {
      const turretLeft = keys.has('KeyX') || keys.has('Comma');
      const turretRight = keys.has('KeyZ') || keys.has('Period');
      inp.turretDelta = (turretRight ? 1 : 0) - (turretLeft ? 1 : 0);
    }
    inp.fire = keys.has('Enter') || keys.has('Numpad0') || keys.has('Slash');
    inp.jump = keys.has('Numpad1'); // прыжок игрока 2
    inp.power = false;
  }
  return inp;
}

window.addEventListener('mousedown', e => {
  audio.ensure();
  if (screen !== 'game') return;
  if (e.target?.closest?.('button')) return;
  if (e.button === 0) mouse.left = true;
});
window.addEventListener('mouseup', e => {
  if (e.button === 0) mouse.left = false;
});
window.addEventListener('contextmenu', e => e.preventDefault());
window.addEventListener('blur', () => { keys.clear(); mouse.left = false; });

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
// Mouse wheel zooms the chase camera (closer / higher above), Tanki-style
window.addEventListener('wheel', e => {
  if (screen === 'game') world.addZoom(e.deltaY);
}, { passive: true });

// ---------------------------------------------------------------------------
// Local match modes
// ---------------------------------------------------------------------------
function startLocal(kind) {
  audio.ensure();
  connectWS(); // warm up websocket for quick online switch later
  mode = kind;
  acc = 0;
  prevLocalTanks = null;
  prevOwnTurret = null;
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
  keys.clear(); mouse.left = false;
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
    b.innerHTML = `<b>${t.name}</b><small>${t.desc} · выстрел ${Math.round(t.damageFrac * 100)}% HP · разогрев ${t.warmupTime} с · перезарядка ${t.reloadTime} с</small>`;
    b.onclick = () => { loadout.turret = t.id; saveLoadout(); renderGarage(); audio.click(); };
    turretList.appendChild(b);
  }
  const h = HULLS[loadout.hull], t = TURRETS[loadout.turret];
  $('stat-hp').style.width = `${clamp(h.hp / 140 * 100, 0, 100)}%`;
  $('stat-speed').style.width = `${clamp(h.speed / 10 * 100, 0, 100)}%`;
  $('stat-dmg').style.width = `${clamp(t.damageFrac * 100, 0, 100)}%`;
  $('stat-wp').style.width = `${clamp((t.reloadTime || 5) / 7 * 100, 0, 100)}%`;
  $('stat-hp-num').textContent = h.hp;
  $('stat-speed-num').textContent = h.speed;
  $('stat-dmg-num').textContent = t.damage;
  $('stat-wp-num').textContent = `${t.reloadTime} с`;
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
      net.snapBuf = [{ at: net.snapAt, s: msg.snapshot }];
      net.corr = { x: 0, z: 0, hull: 0, turret: 0 };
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
      net.snapBuf = net.snapBuf || [];
      net.snapBuf.push({ at: net.snapAt, s: msg.s });
      while (net.snapBuf.length > 14) net.snapBuf.shift();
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
  net.corr = { x: 0, z: 0, hull: 0, turret: 0 };
}

function reconcilePrediction() {
  const s = net.snap;
  if (!s) return;
  const auth = s.tanks[net.side];
  const p = net.pred;
  const c = net.corr || (net.corr = { x: 0, z: 0, hull: 0, turret: 0 });
  if (!p || s.phase === 'countdown'
    || Math.hypot(auth.x - (p.x + c.x), auth.z - (p.z + c.z)) > 3.5) {
    initPrediction(auth);
    return;
  }
  // Keep the rendered pose continuous: store the prediction error as an
  // offset that decays smoothly over the next frames (no visible snap).
  c.x = clamp((p.x + c.x) - auth.x, -1.2, 1.2);
  c.z = clamp((p.z + c.z) - auth.z, -1.2, 1.2);
  c.hull = clamp(wrapAngle(p.hullAngle + c.hull - auth.hullAngle), -0.6, 0.6);
  c.turret = clamp(wrapAngle(p.turretAngle + c.turret - auth.turretAngle), -0.8, 0.8);
  p.x = auth.x; p.z = auth.z;
  p.hullAngle = auth.hullAngle; p.turretAngle = auth.turretAngle;
  p.wp = auth.wp;
  p.speedCur = auth.speedCur || 0;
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
  // Jump mirror (same impulse/gravity as the server sim)
  p.vy = p.vy || 0; p.y = p.y || 0;
  if (inp.jump && !p.prevJump && p.y <= 0.001 && cheats.jump && mode !== 'online') p.vy = 7.5;
  p.prevJump = !!inp.jump;
  if (p.y > 0 || p.vy > 0) {
    p.vy -= 22 * dt; p.y += p.vy * dt;
    if (p.y <= 0) { p.y = 0; p.vy = 0; }
  }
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
  const buf = (net.snapBuf && net.snapBuf.length)
    ? net.snapBuf
    : [{ at: net.snapAt || performance.now(), s }];
  const rt = performance.now() - 90; // render slightly in the past: smooth interpolation
  let a = buf[0], b = buf[buf.length - 1];
  if (rt <= buf[0].at) { a = buf[0]; b = buf[0]; }
  else if (rt >= buf[buf.length - 1].at) {
    b = buf[buf.length - 1];
    a = buf.length > 1 ? buf[buf.length - 2] : b;
  } else {
    for (let i = 0; i < buf.length - 1; i++) {
      if (rt >= buf[i].at && rt <= buf[i + 1].at) { a = buf[i]; b = buf[i + 1]; break; }
    }
  }
  const span = Math.max(1, b.at - a.at);
  const alpha = clamp((rt - a.at) / span, 0, 1.3); // slight extrapolation absorbs jitter
  const lerp = (x, y) => x + (y - x) * alpha;
  const lerpAng = (x, y) => x + wrapAngle(y - x) * alpha;
  const tanks = s.tanks.map((t, i) => {
    if (i === net.side && net.pred) {
      const c = net.corr || { x: 0, z: 0, hull: 0, turret: 0 };
      return { ...t, x: net.pred.x + c.x, z: net.pred.z + c.z, y: net.pred.y || 0, pitch: net.pred.pitch || 0, roll: net.pred.roll || 0, q: null,
        hullAngle: wrapAngle(net.pred.hullAngle + c.hull),
        turretAngle: wrapAngle(net.pred.turretAngle + c.turret),
        wp: net.pred.wp, speedCur: net.pred.speedCur || 0, speedHint: Math.abs(currentInput.move) > 0 };
    }
    const at = a.s.tanks[i] || t, bt = b.s.tanks[i] || t;
    return { ...t, x: lerp(at.x, bt.x), z: lerp(at.z, bt.z), y: lerp(at.y || 0, bt.y || 0),
      pitch: lerp(at.pitch || 0, bt.pitch || 0), roll: lerp(at.roll || 0, bt.roll || 0),
      q: lerpQuat(at.q, bt.q, alpha),
      hullAngle: lerpAng(at.hullAngle, bt.hullAngle), turretAngle: lerpAng(at.turretAngle, bt.turretAngle),
      speedHint: false };
  });
  const blendEntities = (curr, ea, eb) => curr.map(ent => {
    const pa = ea.find(e => e.id === ent.id), pb = eb.find(e => e.id === ent.id);
    if (!pa || !pb) return ent;
    return { ...ent, x: lerp(pa.x, pb.x), z: lerp(pa.z, pb.z) };
  });
  const shells = blendEntities(s.shells, a.s.shells, b.s.shells);
  const pickups = blendEntities(s.pickups, a.s.pickups, b.s.pickups);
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
function lerpQuat(a, b, t) {
  if (!Array.isArray(a) || a.length !== 4) return Array.isArray(b) ? b : null;
  if (!Array.isArray(b) || b.length !== 4) return a;
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  if (a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; }
  const x = a[0] + (bx - a[0]) * t, y = a[1] + (by - a[1]) * t;
  const z = a[2] + (bz - a[2]) * t, w = a[3] + (bw - a[3]) * t;
  const n = Math.hypot(x, y, z, w) || 1;
  return [x / n, y / n, z / n, w / n];
}

function buildLocalView(alpha) {
  const tanks = state.tanks.map((t, i) => {
    const p = prevLocalTanks && prevLocalTanks[i];
    if (!p) return t;
    const dx = t.x - p.x, dz = t.z - p.z;
    if (Math.hypot(dx, dz) > 3 || Math.abs(wrapAngle(t.hullAngle - p.hullAngle)) > 1.2) return t; // teleport (round reset)
    return { ...t,
      x: p.x + dx * alpha, z: p.z + dz * alpha, y: (p.y || 0) + ((t.y || 0) - (p.y || 0)) * alpha,
      pitch: (p.pitch || 0) + ((t.pitch || 0) - (p.pitch || 0)) * alpha,
      roll: (p.roll || 0) + ((t.roll || 0) - (p.roll || 0)) * alpha,
      q: lerpQuat(p.q, t.q, alpha),
      hullAngle: wrapAngle(p.hullAngle + wrapAngle(t.hullAngle - p.hullAngle) * alpha),
      turretAngle: wrapAngle(p.turretAngle + wrapAngle(t.turretAngle - p.turretAngle) * alpha),
    };
  });
  return { ...state, tanks };
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - lastTime) / 1000, 0.1);
  lastTime = now;
  wpWarnTimer = Math.max(0, wpWarnTimer - dt);

  let view = null;
  let ownIndex = 0;

  if (mode === 'bot' || mode === 'local2p') {
    state.cheats = cheats;
    acc += dt;
    let steps = 0;
    while (acc >= DT && steps < 6) {
      prevLocalTanks = state.tanks.map(t => ({ x: t.x, z: t.z, y: t.y || 0, pitch: t.pitch || 0, roll: t.roll || 0, q: t.q || null, hullAngle: t.hullAngle, turretAngle: t.turretAngle }));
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
    if (acc > DT * 6) acc = 0; // long stall: drop the backlog, don't spiral
    if (!prevLocalTanks) {
      prevLocalTanks = state.tanks.map(t => ({ x: t.x, z: t.z, y: t.y || 0, pitch: t.pitch || 0, roll: t.roll || 0, q: t.q || null, hullAngle: t.hullAngle, turretAngle: t.turretAngle }));
    }
    view = buildLocalView(clamp(acc / DT, 0, 1));
    ownIndex = 0;
    if (currentInput.fire && state.phase === 'playing' && state.tanks[0].alive) {
      const tk = state.tanks[0];
      if (tk.gunState !== 'ready') wpWarnTimer = 0.55;
    }
  } else if (mode === 'online' && net.snap) {
    currentInput = readInput(0, net.snap.tanks[net.side]);
    stepPrediction(dt, currentInput);
    { const cf = Math.exp(-dt * 7); const c = net.corr; if (c) { c.x *= cf; c.z *= cf; c.hull *= cf; c.turret *= cf; } }
    net.sendTimer -= dt;
    if (net.sendTimer <= 0 && net.ws?.readyState === 1) {
      sendNet({ type: 'input', input: currentInput });
      net.sendTimer = 1 / 60;
      if (currentInput.fire && net.snap.phase === 'playing') {
        const tk = net.snap.tanks[net.side];
        if (tk.gunState !== 'ready') wpWarnTimer = 0.55;
      }
    }
    view = buildOnlineView();
    ownIndex = net.side;
  }

  if (view) {
    world.syncTanks(view.tanks, dt, ownIndex, mode === 'local2p');
    world.syncEntities(view.shells, view.pickups, dt);
    const own = view.tanks[ownIndex];
    const turret = own ? TURRETS[own.loadout.turret] : TURRETS.railgun;
    if (screen === 'game') {
      world.updateAim(); // reticle removed: stays hidden
    } else {
      world.reticle.visible = false;
      world.guide.visible = false;
    }
    // Q/E dolly the camera in/out (Tanki-style); the wheel works too.
    if (screen === 'game') {
      if (keys.has('KeyQ')) world.dollyBy(-16 * dt);
      if (keys.has('KeyE')) world.dollyBy(16 * dt);
    }
    world.updateCamera(view.tanks, dt, mode === 'local2p', ownIndex);
    updateHUD(view, ownIndex);
    // Engine + turret sounds follow the own tank's live state
    const ownTank = view.tanks[ownIndex];
    const turretSpeed = (ownTank && prevOwnTurret !== null && dt > 0)
      ? clamp(wrapAngle(ownTank.turretAngle - prevOwnTurret) / dt, -6, 6) : 0;
    if (ownTank) prevOwnTurret = ownTank.turretAngle;
    audio.updateEngine({
      on: screen === 'game' && !!(ownTank && ownTank.alive),
      speed: ownTank ? (ownTank.speedCur || 0) : 0,
      turretSpeed,
    });
    const chargeStage = own && own.gunState === 'reload' ? Math.min(4, Math.floor(clamp(own.wp || 0, 0, 100) / 25)) : -1;
    if (chargeStage > lastChargeStage) audio.chargeTone(chargeStage / 4);
    lastChargeStage = chargeStage;
  } else {
    audio.updateEngine({ on: false, speed: 0, turretSpeed: 0 });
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
