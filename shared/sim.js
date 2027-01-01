// Shared deterministic simulation for Mini Tanks Online 2009-style PvP duels.
// Used verbatim by the authoritative Node server and by the browser (bot / local 2P / prediction).

import { TankPhysics, HULL_HALF_HEIGHT } from './tankPhysics.js';

export const TICK_RATE = 60;
export const DT = 1 / TICK_RATE;
export const WIN_SCORE = 3; // best of 5
export const ROUND_TIME = 90;

export const ARENA = {
  halfW: 22,
  halfD: 16,
  wallHeight: 2.4,
  obstacles: [
    { x: -9, z: 0, w: 3.4, d: 5.2, h: 2.1, kind: 'concrete' },
    { x: 9, z: 0, w: 3.4, d: 5.2, h: 2.1, kind: 'concrete' },
    { x: 0, z: -9.5, w: 5.2, d: 2.6, h: 1.8, kind: 'crate' },
    { x: 0, z: 9.5, w: 5.2, d: 2.6, h: 1.8, kind: 'crate' },
    { x: -15.5, z: -9.5, w: 2.8, d: 2.8, h: 1.5, kind: 'crate' },
    { x: 15.5, z: -9.5, w: 2.8, d: 2.8, h: 1.5, kind: 'crate' },
    { x: -15.5, z: 9.5, w: 2.8, d: 2.8, h: 1.5, kind: 'crate' },
    { x: 15.5, z: 9.5, w: 2.8, d: 2.8, h: 1.5, kind: 'crate' },
  ],
  spawns: [
    { x: -18, z: 0, angle: Math.PI / 2 },
    { x: 18, z: 0, angle: -Math.PI / 2 },
  ],
};

// Old Tanki Flash archive loadout: two hulls (Wasp M3, Hornet M3) and one turret (Railgun M3).
// Hull handling follows the Tanki patch 11.12.2013 Mk1 parameters:
//   speed (m/s), lateral accel (m/s^2), turning speed (deg/s),
//   turning accel (deg/s^2). Turn accel is shared: 130 deg/s^2, with
//   anti-inertial turning accel 280 deg/s^2 when the turn input reverses.
const DEG = Math.PI / 180;
export const ANTI_INERTIAL_TURN_ACCEL = 280 * DEG;
// Half the distance between the two track centers (m). Yaw rate comes from
// the track speed difference: turnRate = (vLeft - vRight) / (2 * TRACK_D).
export const TRACK_D = 0.62;
export const HULLS = {
  wasp: {
    id: 'wasp', name: 'Олд Васп M3', desc: 'Лёгкий и самый быстрый корпус',
    hp: 82, speed: 10.0, accel: 15, turn: 100 * DEG, turnAccel: 130 * DEG,
    wpRegen: 18.5, radius: 0.98, halfW: 0.87, halfL: 1.52, mass: 7000,
  },
  hornet: {
    id: 'hornet', name: 'Олд Хорнет M3', desc: 'Прочнее Васпа, чуть медленнее',
    hp: 112, speed: 9.8, accel: 10, turn: 120 * DEG, turnAccel: 130 * DEG,
    wpRegen: 16, radius: 1.12, halfW: 0.83, halfL: 1.52, mass: 15000,
  },
};

export const TURRETS = {
  railgun: {
    // Canonical Tanki railgun: press fire -> short warmup (muzzle flash lights
    // up and demasks the shooter) -> automatic instant piercing shot -> long
    // reload. One shot per press; damage is a fraction of the target's max HP.
    id: 'railgun', name: 'Олд Рейлган M3', desc: 'Разогрев и один пробивающий выстрел на половину HP врага, длинная перезарядка',
    damageFrac: 0.5,
    warmupTime: 1.05,
    reloadTime: 5, range: 70, hitscan: true,
    speed: 400, powerSpeed: 400,
    splash: 0, powerSplash: 0, color: 0xffd27a,
  },
};

export const DEFAULT_LOADOUT = { hull: 'wasp', turret: 'railgun' };

const physicsByState = new WeakMap();
function physicsFor(state) {
  let phys = physicsByState.get(state);
  if (!phys) {
    phys = new TankPhysics(state, { hulls: HULLS, arena: ARENA, trackD: TRACK_D });
    physicsByState.set(state, phys);
  }
  return phys;
}

const LEGACY_HULLS = { scout: 'wasp', medium: 'wasp', heavy: 'hornet' };

export function sanitizeLoadout(l) {
  const hull = HULLS[l?.hull] ? l.hull : (LEGACY_HULLS[l?.hull] || DEFAULT_LOADOUT.hull);
  return {
    hull,
    turret: TURRETS[l?.turret] ? l.turret : DEFAULT_LOADOUT.turret,
  };
}

export function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
export function dirFromAngle(a) { return { x: Math.sin(a), z: Math.cos(a) }; }
export function angleTo(dx, dz) { return Math.atan2(dx, dz); }
export function dist2(ax, az, bx, bz) { const dx = ax - bx, dz = az - bz; return dx * dx + dz * dz; }

export function emptyInput() {
  return { move: 0, turn: 0, aim: null, fire: false, power: false, turretDelta: 0, jump: false };
}

function makeTank(index, loadout, name) {
  const lo = sanitizeLoadout(loadout);
  const hull = HULLS[lo.hull];
  const sp = ARENA.spawns[index];
  return {
    index,
    name: name || (index === 0 ? 'ИГРОК 1' : 'ИГРОК 2'),
    loadout: lo,
    x: sp.x, z: sp.z,
    hullAngle: sp.angle,
    turretAngle: sp.angle,
    hp: hull.hp, maxHp: hull.hp,
    wp: 100, maxWp: 100,
    radius: hull.radius,
    fireCd: 0,
    gunState: 'ready', // ready | warmup | reload (railgun)
    prevFire: false,
    warmupLeft: 0, warmupDur: 0, warmupPower: false, warmup01: 0,
    reloadDur: 5,
    speedCur: 0,
    turnCur: 0,
    y: 0, vy: 0, prevJump: false, // vertical hop (J)
    pitch: 0, roll: 0, tipping: false, tipPitchTarget: 0, tipRollTarget: 0, tipBoxI: -1,
    trackL: 0, trackR: 0, // actual track speeds read back from the rigid body
    _cmdL: 0, _cmdR: 0, _driveL: 0, _driveR: 0, _jumpQueued: false, _hullDelta: 0, q: null, vel: [0, 0, 0], angVel: [0, 0, 0],
    nitro: 0, // seconds of nitro (pickup) left: +30% speed, +0.5 accel
    alive: true,
    recoil: 0,
    hitFlash: 0,
    kills: 0,
    deaths: 0,
  };
}

export function createMatch({ loadouts = [DEFAULT_LOADOUT, DEFAULT_LOADOUT], names = ['ИГРОК 1', 'ИГРОК 2'], seed = 1 } = {}) {
  const state = {
    tick: 0,
    time: 0,
    phase: 'countdown',
    phaseTimer: 2.6,
    round: 1,
    scores: [0, 0],
    roundWinner: -1,
    matchWinner: -1,
    tanks: [makeTank(0, loadouts[0], names[0]), makeTank(1, loadouts[1], names[1])],
    shells: [],
    pickups: [],
    pickupTimer: 5.0,
    nextShellId: 0,
    nextPickupId: 0,
    events: [],
    cheats: {}, // local cheat flags (HESOYAM panel); empty on the server
    rng: (seed >>> 0) || 1,
  };
  physicsFor(state);
  return state;
}

export function rand(state) {
  // xorshift32, deterministic
  let x = state.rng;
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
  state.rng = x >>> 0;
  return state.rng / 4294967296;
}

export function resetRound(state) {
  state.phase = 'countdown';
  state.phaseTimer = 2.4;
  state.shells.length = 0;
  state.pickups.length = 0;
  state.pickupTimer = 5.5;
  state.roundWinner = -1;
  for (let i = 0; i < 2; i++) {
    const t = state.tanks[i];
    const hull = HULLS[t.loadout.hull];
    const sp = ARENA.spawns[i];
    t.x = sp.x; t.z = sp.z;
    t.hullAngle = sp.angle; t.turretAngle = sp.angle;
    t.hp = t.maxHp = hull.hp;
    t.wp = t.maxWp = 100;
    t.fireCd = 0; t.gunState = 'ready'; t.prevFire = false;
    t.warmupLeft = 0; t.warmupDur = 0; t.warmupPower = false; t.warmup01 = 0; t.reloadDur = turretReloadOf(t);
    t.speedCur = 0; t.turnCur = 0; t.trackL = 0; t.trackR = 0; t._cmdL = 0; t._cmdR = 0; t._driveL = 0; t._driveR = 0; t.q = null; t.vel = [0, 0, 0]; t.angVel = [0, 0, 0]; t.nitro = 0;
    t.y = 0; t.vy = 0; t.prevJump = false;
    t.pitch = 0; t.roll = 0; t.tipping = false; t.tipPitchTarget = 0; t.tipRollTarget = 0; t.tipBoxI = -1;
    t.alive = true; t.recoil = 0; t.hitFlash = 0;
  }
  const phys = physicsByState.get(state) || physicsFor(state);
  for (const t of state.tanks) phys.resetTank(t);
}

function emit(state, ev) {
  ev.tick = state.tick;
  state.events.push(ev);
}

function circleVsRect(x, z, r, rect) {
  const hw = rect.w / 2, hd = rect.d / 2;
  const cx = clamp(x, rect.x - hw, rect.x + hw);
  const cz = clamp(z, rect.z - hd, rect.z + hd);
  const dx = x - cx, dz = z - cz;
  const d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return null;
  const d = Math.sqrt(d2);
  if (d > 1e-6) {
    return { nx: dx / d, nz: dz / d, pen: r - d };
  }
  // Center inside rect: push along shallowest axis
  const px = hw - Math.abs(x - rect.x);
  const pz = hd - Math.abs(z - rect.z);
  if (px < pz) return { nx: x < rect.x ? -1 : 1, nz: 0, pen: px + r };
  return { nx: 0, nz: z < rect.z ? -1 : 1, pen: pz + r };
}

function obbVsAabb(x, z, angle, halfW, halfL, rect) {
  const f = dirFromAngle(angle);
  const r = { x: f.z, z: -f.x };
  const hw = rect.w / 2, hd = rect.d / 2;
  const rel = { x: x - rect.x, z: z - rect.z };
  const axes = [[1, 0], [0, 1], [f.x, f.z], [r.x, r.z]];
  let best = null;
  for (const [ax, az] of axes) {
    const tankRad = halfL * Math.abs(f.x * ax + f.z * az) + halfW * Math.abs(r.x * ax + r.z * az);
    const rectRad = hw * Math.abs(ax) + hd * Math.abs(az);
    const overlap = tankRad + rectRad - Math.abs(rel.x * ax + rel.z * az);
    if (overlap <= 0) return null;
    if (!best || overlap < best.pen) {
      const sign = (rel.x * ax + rel.z * az) >= 0 ? 1 : -1;
      best = { nx: ax * sign, nz: az * sign, pen: overlap };
    }
  }
  return best;
}

// Legacy kinematic resolver: kept ONLY for the online client's local
// prediction (public/main.js stepPrediction). The authoritative movement
// uses the cannon-es rigid bodies in shared/tankPhysics.js.
export function resolveTankCollisions(state, tank) {
  const r = tank.radius;
  const hull = HULLS[tank.loadout?.hull];
  const halfW = hull?.halfW ?? r * 0.9, halfL = hull?.halfL ?? r;
  const f = dirFromAngle(tank.hullAngle);
  const rv = { x: f.z, z: -f.x }; // hull right axis
  // Track contact: a track driving into a wall stalls (its speed is zeroed);
  // the other track keeps driving, so the hull pivots around the blocked
  // side and settles parallel to the wall instead of sliding nose-first
  // into it or freezing. Frontal contact (wall normal mostly along forward)
  // stalls both tracks: head-on hit = full stop.
  const ensureTracks = () => {
    if (!Number.isFinite(tank.trackL) || !Number.isFinite(tank.trackR)) {
      const s0 = tank.speedCur || 0, q0 = (tank.turnCur || 0) * TRACK_D;
      tank.trackL = s0 + q0; tank.trackR = s0 - q0;
    }
  };
  // side: -1 = left track only, 0 = both tracks, 1 = right track only.
  const applyContact = (nx, nz, side, wnx = null, wnz = null) => {
    ensureTracks();
    const dFwd = f.x * nx + f.z * nz;
    let stalled = false;
    if (side <= 0 && tank.trackL * dFwd < 0) { tank.trackL = 0; stalled = true; }
    if (side >= 0 && tank.trackR * dFwd < 0) { tank.trackR = 0; stalled = true; }
    // Cap the resulting yaw by scaling BOTH track speeds down
    // proportionally. The blocked track stays at 0 and the free track is
    // cut to match. And when a track actually stalled, the free track is
    // ~4x weaker still: the wedged part of the hull (its weight leaning on
    // the wall) pushes back against the pivot, so alignment against a wall
    // settles gradually at a quarter of the free turning rate.
    const maxTurn = (hull?.turn ?? 2) * (stalled ? 0.25 : 1);
    let yawNow = (tank.trackL - tank.trackR) / (2 * TRACK_D);
    if (Math.abs(yawNow) > maxTurn) {
      const k = maxTurn / Math.abs(yawNow);
      tank.trackL *= k;
      tank.trackR *= k;
      yawNow = (tank.trackL - tank.trackR) / (2 * TRACK_D);
    }
    // The wall must not swing the hull AGAINST the driver's commanded turn:
    // if contact-induced yaw opposes the command (e.g. steering away from a
    // wall the nose leans on), the hull instead settles along the wall —
    // yaw follows the command at quarter rate against the rubbing
    // resistance, and the push-out keeps the flank sliding along the wall.
    let preserveTangential = false;
    if (stalled && tank.cmdYaw && Math.sign(yawNow) !== Math.sign(tank.cmdYaw)) {
      preserveTangential = true;
      yawNow = tank.cmdYaw * 0.25;
      const sMid = (tank.trackL + tank.trackR) / 2;
      tank.trackL = sMid + yawNow * TRACK_D;
      tank.trackR = sMid - yawNow * TRACK_D;
    }
    tank.turnCur = yawNow;
    tank.speedCur = (tank.trackL + tank.trackR) / 2;
    // Preserve translation ALONG the wall: contact may stall a track and
    // weaken the pivot, but the hull should still travel along the wall
    // (track pressed to it, flank sliding) instead of just twisting in
    // place. Keep the commanded speed's tangential share (relative to the
    // wall normal); head-on that share is ~0, so the stop is preserved.
    const dWall = f.x * (wnx ?? nx) + f.z * (wnz ?? nz);
    const tang = Math.sqrt(Math.max(0, 1 - dWall * dWall));
    const sTang = (tank.cmdSpeed || 0) * tang;
    if (preserveTangential && Math.abs(sTang) > Math.abs(tank.speedCur)) {
      tank.speedCur = sTang;
      tank.trackL = sTang + yawNow * TRACK_D;
      tank.trackR = sTang - yawNow * TRACK_D;
    }
  };
  const hullCorners = (cx, cz) => {
    const out = [];
    for (const sf of [-1, 1]) for (const sr of [-1, 1]) {
      out.push({
        lat: sr * halfW,
        x: cx + f.x * halfL * sf + rv.x * halfW * sr,
        z: cz + f.z * halfL * sf + rv.z * halfW * sr,
      });
    }
    return out;
  };
  for (let obI = 0; obI < ARENA.obstacles.length; obI++) {
    const ob = ARENA.obstacles[obI];
    const hit = obbVsAabb(tank.x, tank.z, tank.hullAngle, halfW, halfL, ob);
    if (hit) {
      // Height matters: at/above the obstacle top a falling tank LANDS on
      // it and can stand/drive up there; rising past the edge passes over.
      // Below the top the wall behaves exactly as before (side collision).
      // Support requires the tank CENTER to be over the box (small margin):
      // a mere corner graze on the edge must not hold the tank floating in
      // the air beside the wall.
      const ty = tank.y || 0, tvy = tank.vy || 0;
      const overBox = Math.abs(tank.x - ob.x) <= ob.w / 2 + 0.3
        && Math.abs(tank.z - ob.z) <= ob.d / 2 + 0.3;
      if (overBox && ty >= ob.h - 0.45) {
        if (tvy <= 0) {
          if (tvy < -2) emit(state, { type: 'land', tank: tank.index, x: tank.x, z: tank.z });
          tank.y = ob.h; tank.vy = 0; tank.tipping = false;
        }
        continue;
      }
      if (ty >= ob.h - 0.45 && tvy > 0) continue; // rising past the edge
      // Half-off the edge at box-top level: TIP over the edge (pitch/roll
      // toward the overhang side) and sink slowly, instead of losing
      // support instantly and teleport-dropping to the ground.
      const wasTippingThis = tank.tipping && tank.tipBoxI === obI;
      if (tvy <= 0 && ty <= ob.h + 0.05 && (ty >= ob.h - 0.45 || wasTippingThis)) {
        const ex = Math.max(0, Math.abs(tank.x - ob.x) - ob.w / 2);
        const ez = Math.max(0, Math.abs(tank.z - ob.z) - ob.d / 2);
        const exit = ex >= ez
          ? { x: Math.sign(tank.x - ob.x) || 1, z: 0, over: ex }
          : { x: 0, z: Math.sign(tank.z - ob.z) || 1, over: ez };
        const amt = Math.min(1, exit.over / 0.9) * 0.55;
        tank.tipPitchTarget = (exit.x * f.x + exit.z * f.z) * amt;
        tank.tipRollTarget = -(exit.x * rv.x + exit.z * rv.z) * amt;
        tank.tipping = true;
        tank.tipBoxI = obI;
        continue;
      }
      // Which tracks are blocked? The ones whose hull corners penetrate the
      // obstacle. One corner in = that track stalls and the other pivots
      // the hull flat against the wall; both front corners in = full stop.
      let side = 0, blockL = false, blockR = false, anyCorner = false;
      for (const c of hullCorners(tank.x, tank.z)) {
        if (Math.abs(c.x - ob.x) < ob.w / 2 && Math.abs(c.z - ob.z) < ob.d / 2) {
          anyCorner = true;
          if (c.lat < 0) blockL = true; else blockR = true;
        }
      }
      if (!anyCorner) {
        // Edge crossing without a corner inside: fall back to the closest
        // point on the rect relative to the hull's lateral axis.
        const px = clamp(tank.x, ob.x - ob.w / 2, ob.x + ob.w / 2);
        const pz = clamp(tank.z, ob.z - ob.d / 2, ob.z + ob.d / 2);
        const lat = (px - tank.x) * rv.x + (pz - tank.z) * rv.z;
        side = Math.abs(lat) > 0.45 ? Math.sign(lat) : 0;
      } else {
        side = (blockL && blockR) ? 0 : (blockR ? 1 : -1);
      }
      // Wall (face) normal from the closest point on the rect: tangential
      // slide is measured against the face, not the SAT push-out axis.
      let wnx = hit.nx, wnz = hit.nz;
      {
        const cpx = clamp(tank.x, ob.x - ob.w / 2, ob.x + ob.w / 2);
        const cpz = clamp(tank.z, ob.z - ob.d / 2, ob.z + ob.d / 2);
        let fx = 0, fz = 0;
        if (cpx <= ob.x - ob.w / 2 + 1e-6) fx = -1; else if (cpx >= ob.x + ob.w / 2 - 1e-6) fx = 1;
        if (cpz <= ob.z - ob.d / 2 + 1e-6) fz = -1; else if (cpz >= ob.z + ob.d / 2 - 1e-6) fz = 1;
        if (fx !== 0 || fz !== 0) {
          const fl = Math.hypot(fx, fz);
          wnx = fx / fl; wnz = fz / fl;
        }
      }
      tank.x += hit.nx * hit.pen; tank.z += hit.nz * hit.pen;
      applyContact(hit.nx, hit.nz, side, wnx, wnz);
    }
  }
  // Tipping ends when the hull footprint leaves the box entirely (free
  // fall with the current pitch, which settles on the ground).
  if (tank.tipping) {
    const tipOb = ARENA.obstacles[tank.tipBoxI];
    if (!tipOb || !obbVsAabb(tank.x, tank.z, tank.hullAngle, halfW, halfL, tipOb)) {
      tank.tipping = false;
    }
  }
  const ex = Math.abs(f.x) * halfL + Math.abs(rv.x) * halfW;
  const ez = Math.abs(f.z) * halfL + Math.abs(rv.z) * halfW;
  const limX = ARENA.halfW - ex - 0.55, limZ = ARENA.halfD - ez - 0.55;
  const corners = hullCorners(tank.x, tank.z);
  const hitXp = tank.x > limX, hitXm = tank.x < -limX;
  const hitZp = tank.z > limZ, hitZm = tank.z < -limZ;
  tank.x = clamp(tank.x, -limX, limX);
  tank.z = clamp(tank.z, -limZ, limZ);
  const wallX = ARENA.halfW - 0.55, wallZ = ARENA.halfD - 0.55;
  const boundSide = (test, nx, nz) => {
    let blockL = false, blockR = false, any = false;
    for (const c of corners) if (test(c)) { any = true; if (c.lat < 0) blockL = true; else blockR = true; }
    if (any) applyContact(nx, nz, (blockL && blockR) ? 0 : (blockR ? 1 : -1));
  };
  if (hitXp) boundSide(c => c.x > wallX - 0.01, -1, 0);
  if (hitXm) boundSide(c => c.x < -wallX + 0.01, 1, 0);
  if (hitZp) boundSide(c => c.z > wallZ - 0.01, 0, -1);
  if (hitZm) boundSide(c => c.z < -wallZ + 0.01, 0, 1);
  // Tank vs tank: on the ground they separate as circles; a tank high
  // enough in the air LANDS on top of the other (and can ride it), instead
  // of being pushed apart through the air.
  const other = state.tanks[1 - tank.index];
  if (other.alive) {
    const dx = tank.x - other.x, dz = tank.z - other.z;
    const min = r + other.radius;
    const d2 = dx * dx + dz * dz;
    if (d2 < min * min && d2 > 1e-6) {
      const myY = tank.y || 0, otherY = other.y || 0;
      const TANK_TOP = 1.55;
      const d = Math.sqrt(d2);
      const overFoe = d < other.radius + 0.35;
      if (myY >= 1.05 && overFoe) {
        if ((tank.vy || 0) <= 0) {
          if ((tank.vy || 0) < -2) emit(state, { type: 'land', tank: tank.index, x: tank.x, z: tank.z });
          tank.y = TANK_TOP; tank.vy = 0;
        }
        // rising above the foe: overlap allowed, no separation
      } else if (otherY < 1.05 || myY >= 1.05) {
        const pen = (min - d) * 0.5;
        const nx = dx / d, nz = dz / d;
        tank.x += nx * pen; tank.z += nz * pen;
        other.x -= nx * pen; other.z -= nz * pen;
      }
      // foe airborne above me: he is landing on me / passing over — no push
    }
  }
}

export function hasLineOfSight(ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const len = Math.hypot(dx, dz);
  const steps = Math.max(2, Math.ceil(len / 0.45));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const px = ax + dx * t, pz = az + dz * t;
    for (const ob of ARENA.obstacles) {
      if (Math.abs(px - ob.x) < ob.w / 2 && Math.abs(pz - ob.z) < ob.d / 2) return false;
    }
  }
  return true;
}

// --- Railgun: hold fire to charge, release to loose a piercing beam ---
function rayNearestBlock(ox, oz, dx, dz, maxDist) {
  let best = maxDist;
  // Arena walls (inner faces)
  if (dx > 1e-9) best = Math.min(best, (ARENA.halfW - 0.05 - ox) / dx);
  else if (dx < -1e-9) best = Math.min(best, (-ARENA.halfW + 0.05 - ox) / dx);
  if (dz > 1e-9) best = Math.min(best, (ARENA.halfD - 0.05 - oz) / dz);
  else if (dz < -1e-9) best = Math.min(best, (-ARENA.halfD + 0.05 - oz) / dz);
  // Obstacles as AABBs (slab test)
  for (const ob of ARENA.obstacles) {
    const minx = ob.x - ob.w / 2, maxx = ob.x + ob.w / 2;
    const minz = ob.z - ob.d / 2, maxz = ob.z + ob.d / 2;
    let tmin = 0, tmax = Infinity;
    if (Math.abs(dx) < 1e-9) { if (ox < minx || ox > maxx) continue; }
    else {
      let t1 = (minx - ox) / dx, t2 = (maxx - ox) / dx;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    }
    if (Math.abs(dz) < 1e-9) { if (oz < minz || oz > maxz) continue; }
    else {
      let t1 = (minz - oz) / dz, t2 = (maxz - oz) / dz;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
    }
    if (tmax >= tmin && tmin > 0) best = Math.min(best, tmin);
  }
  return Math.max(0, best);
}

function fireRailgunBeam(state, tank, turret, power) {
  tank.recoil = Math.max(tank.recoil, power ? 0.32 : 0.2);
  // Shot recoil kicks the hull: impulse opposite the turret direction,
  // projected onto the hull's forward axis (scalar speed model).
  // Rigid-body recoil: fixed impulse opposite the barrel at the turret
  // mount (cannon-es). Light hulls are kicked back harder than heavy ones.
  // The returned value is the forward-projected velocity change, folded
  // into the legacy track state so the drive controller keeps it.
  const kick = physicsFor(state).applyRecoil(tank, tank.turretAngle);
  tank.speedCur = (tank.speedCur || 0) + kick;
  if (Number.isFinite(tank.trackL)) tank.trackL += kick;
  if (Number.isFinite(tank.trackR)) tank.trackR += kick;
  if (Number.isFinite(tank._cmdL)) tank._cmdL += kick;
  if (Number.isFinite(tank._cmdR)) tank._cmdR += kick;
  const dir = dirFromAngle(tank.turretAngle);
  const muzzle = 1.7 + tank.radius * 0.42;
  const ox = tank.x + dir.x * muzzle;
  const oz = tank.z + dir.z * muzzle;
  const tWall = state.cheats?.pierceWalls
    ? (turret.range || 70) // cheat: прострел стен — beam ignores obstacles
    : rayNearestBlock(ox, oz, dir.x, dir.z, turret.range || 70);
  const foe = state.tanks[1 - tank.index];
  const foeLow = foe && foe.alive && (foe.y || 0) < 0.9; // jumping tanks fly over the beam
  let hitTank = -1;
  let len = tWall; // piercing: the beam travels on to the wall/obstacle
  let hitDist = -1;
  let damage = 0;
  if (foeLow) {
    const rx = foe.x - ox, rz = foe.z - oz;
    const tca = rx * dir.x + rz * dir.z;
    const frac = turret.damageFrac ?? 0.5;
    const fullDamage = Math.max(1, Math.round(foe.maxHp * frac));
    if (tca > 0 && tca < tWall) {
      const px = ox + dir.x * tca, pz = oz + dir.z * tca;
      if (Math.hypot(foe.x - px, foe.z - pz) < foe.radius + 0.35) {
        hitTank = foe.index;
        hitDist = tca;
        damage = fullDamage;
      }
    }
    if (hitTank < 0) {
      // The barrel itself is solid: sample points along the enemy barrel segment
      const fdir = dirFromAngle(foe.turretAngle);
      const barrelLen = 2.0 + foe.radius * 0.3;
      for (let dLen = 1.0; dLen <= barrelLen; dLen += 0.25) {
        const bx = foe.x + fdir.x * dLen, bz = foe.z + fdir.z * dLen;
        const brx = bx - ox, brz = bz - oz;
        const bt = brx * dir.x + brz * dir.z;
        if (bt <= 0 || bt >= tWall) continue;
        const px = ox + dir.x * bt, pz = oz + dir.z * bt;
        if (Math.hypot(bx - px, bz - pz) < 0.42) {
          hitTank = foe.index;
          hitDist = bt;
          damage = Math.round(fullDamage * 0.5);
          break;
        }
      }
    }
  }
  emit(state, {
    type: 'railgun', tank: tank.index, x: ox, z: oz,
    dir: tank.turretAngle, len, hitDist, power, scale: 1, charge: 1, hitTank,
  });
  if (hitTank >= 0 && damage > 0) applyDamage(state, foe, damage, tank.index);
}

function turretReloadOf(tank) {
  const turret = TURRETS[tank.loadout.turret];
  return tank.reloadDur || turret.reloadTime || 5;
}

function updateRailgun(state, tank, inp, dt) {
  const turret = TURRETS[tank.loadout.turret];
  tank.gunState = tank.gunState || 'ready';
  tank.warmup01 = tank.warmup01 || 0;
  // One shot per distinct press: holding fire down never queues extra beams.
  const pressed = !!inp.fire && !tank.prevFire;
  tank.prevFire = !!inp.fire;

  if (!tank.alive) {
    tank.gunState = 'ready';
    tank.warmupLeft = 0;
    tank.warmup01 = 0;
    return;
  }

  // WARMUP: the muzzle flash lights up (demasking the shooter); the beam
  // fires automatically when the delay elapses, wherever the barrel points.
  if (tank.gunState === 'warmup') {
    tank.warmupLeft -= dt;
    tank.warmup01 = clamp(1 - tank.warmupLeft / (tank.warmupDur || turret.warmupTime || 0.6), 0, 1);
    // The balloon empties INTO the shot: it drains 100% -> 0 over the warmup,
    // then starts refilling from zero once the beam has fired (reload).
    tank.wp = Math.max(0, 100 * (1 - tank.warmup01));
    if (tank.warmupLeft <= 0) {
      const power = !!tank.warmupPower;
      fireRailgunBeam(state, tank, turret, power);
      tank.gunState = 'reload';
      tank.warmupLeft = 0;
      tank.warmup01 = 0;
      tank.wp = 0; // WP bar now shows reload progress filling back up
      tank.reloadDur = turret.reloadTime || 5;
    }
    return;
  }

  // RELOAD: long cooldown after every shot, firing is forbidden.
  if (tank.gunState === 'reload') {
    const dur = turretReloadOf(tank);
    tank.wp = Math.min(100, tank.wp + (100 / dur) * dt);
    if (tank.wp >= 100) {
      tank.wp = 100;
      tank.gunState = 'ready';
    }
    return;
  }

  // READY: a fresh press starts the warmup; releasing early never cancels it.
  if (pressed) {
    // No powered variant: Shift/RMB no longer change the shot.
    const power = false;
    tank.warmupPower = power;
    tank.warmupDur = turret.warmupTime || 0.6;
    tank.warmupLeft = tank.warmupDur;
    tank.warmup01 = 0;
    tank.gunState = 'warmup';
    emit(state, { type: 'railgunWarmup', tank: tank.index, power });
  }
}

function applyDamage(state, tank, amount, attacker) {
  if (!tank.alive) return;
  if (state.cheats?.god && tank.index === 0) return; // cheat: бессмертие (игрок 1)
  tank.hp = Math.max(0, tank.hp - amount);
  tank.hitFlash = 0.18;
  emit(state, { type: 'hit', tank: tank.index, x: tank.x, z: tank.z, damage: amount, hp: tank.hp });
  if (tank.hp <= 0) {
    tank.alive = false;
    physicsByState.get(state)?.stopTank(tank);
    tank.speedCur = 0; tank.turnCur = 0; tank.gunState = 'ready'; tank.warmupLeft = 0; tank.warmup01 = 0;
    tank.deaths++;
    if (attacker !== tank.index && state.tanks[attacker]) state.tanks[attacker].kills++;
    emit(state, { type: 'tankDestroyed', tank: tank.index, by: attacker, x: tank.x, z: tank.z });
    const winner = 1 - tank.index;
    state.scores[winner]++;
    state.roundWinner = winner;
    state.phase = 'roundEnd';
    state.phaseTimer = 3.2;
    if (state.scores[winner] >= WIN_SCORE) {
      state.matchWinner = winner;
    }
  }
}

function updateShells(state, dt) {
  for (let i = state.shells.length - 1; i >= 0; i--) {
    const s = state.shells[i];
    s.life -= dt;
    if (s.life <= 0) { state.shells.splice(i, 1); continue; }
    let nx = s.x + s.vx * dt;
    let nz = s.z + s.vz * dt;
    let bounced = false;
    // Arena walls
    const limX = ARENA.halfW - s.radius - 0.15;
    const limZ = ARENA.halfD - s.radius - 0.15;
    if (nx < -limX || nx > limX) {
      s.vx = -s.vx;
      nx = clamp(nx, -limX, limX);
      bounced = true;
    }
    if (nz < -limZ || nz > limZ) {
      s.vz = -s.vz;
      nz = clamp(nz, -limZ, limZ);
      bounced = true;
    }
    // Obstacles: axis-aligned reflection
    for (const ob of ARENA.obstacles) {
      const hw = ob.w / 2 + s.radius, hd = ob.d / 2 + s.radius;
      if (Math.abs(nx - ob.x) < hw && Math.abs(nz - ob.z) < hd) {
        const relX = Math.abs(s.x - ob.x), relZ = Math.abs(s.z - ob.z);
        const penX = hw - relX, penZ = hd - relZ;
        if (penX < penZ) {
          s.vx = -s.vx;
          nx = s.x + Math.sign(s.x - ob.x || -s.vx) * (penX + 0.02);
        } else {
          s.vz = -s.vz;
          nz = s.z + Math.sign(s.z - ob.z || -s.vz) * (penZ + 0.02);
        }
        bounced = true;
        break;
      }
    }
    s.x = nx; s.z = nz;
    if (bounced) {
      s.bounces++;
      emit(state, { type: 'bounce', x: s.x, z: s.z, power: s.power });
      if (s.bounces > s.maxBounces) {
        emit(state, { type: 'explosion', x: s.x, z: s.z, power: s.power, splash: 0, owner: s.owner, direct: -1 });
        state.shells.splice(i, 1);
        continue;
      }
    }
    // Tank hit
    let hit = null;
    for (const tank of state.tanks) {
      if (!tank.alive || tank.index === s.owner) continue;
      const rr = s.radius + tank.radius;
      if (dist2(s.x, s.z, tank.x, tank.z) <= rr * rr) { hit = tank; break; }
    }
    if (hit) {
      emit(state, { type: 'explosion', x: s.x, z: s.z, power: s.power, splash: s.splash, owner: s.owner, direct: hit.index });
      applyDamage(state, hit, s.damage, s.owner);
      state.shells.splice(i, 1);
    }
  }
}

const PICKUP_SPOTS = [
  { x: 0, z: 0 }, { x: -4, z: -4 }, { x: 4, z: -4 },
  { x: -4, z: 4 }, { x: 4, z: 4 }, { x: 0, z: -13 }, { x: 0, z: 13 },
  { x: -19, z: -5 }, { x: 19, z: 5 }, { x: -19, z: 5 }, { x: 19, z: -5 },
];

function spawnPickup(state) {
  const candidates = PICKUP_SPOTS.filter(p => {
    if (state.pickups.some(q => q.x === p.x && q.z === p.z)) return false;
    if (state.tanks.some(t => t.alive && dist2(t.x, t.z, p.x, p.z) < 4)) return false;
    for (const ob of ARENA.obstacles) {
      if (Math.abs(p.x - ob.x) < ob.w / 2 + 1.3 && Math.abs(p.z - ob.z) < ob.d / 2 + 1.3) return false;
    }
    return true;
  });
  if (!candidates.length) return;
  const spot = candidates[Math.floor(rand(state) * candidates.length)];
  const r = rand(state);
  const kind = r < 0.38 ? 'repair' : r < 0.82 ? 'energy' : 'overdrive';
  state.pickups.push({ id: ++state.nextPickupId, x: spot.x, z: spot.z, kind, life: 16 });
  emit(state, { type: 'pickupSpawn', x: spot.x, z: spot.z, kind });
}

function updatePickups(state, dt) {
  state.pickupTimer -= dt;
  if (state.pickupTimer <= 0 && state.pickups.length < 3) {
    spawnPickup(state);
    state.pickupTimer = 8 + rand(state) * 4;
  }
  for (let i = state.pickups.length - 1; i >= 0; i--) {
    const p = state.pickups[i];
    p.life -= dt;
    if (p.life <= 0) { state.pickups.splice(i, 1); continue; }
    for (const t of state.tanks) {
      if (!t.alive) continue;
      if (dist2(t.x, t.z, p.x, p.z) < (t.radius + 0.95) ** 2) {
        if (p.kind === 'repair') t.hp = Math.min(t.maxHp, t.hp + 28);
        else if (p.kind === 'energy') t.wp = Math.min(t.maxWp, t.wp + 45);
        else t.nitro = 6; // 'overdrive' box = nitro: +30% speed, +0.5 accel for 6 s
        emit(state, { type: 'pickup', x: p.x, z: p.z, kind: p.kind, tank: t.index });
        state.pickups.splice(i, 1);
        break;
      }
    }
  }
}

function prepareTankDrive(state, tank, input, dt) {
  const hull = HULLS[tank.loadout.hull];
  const inp = input || emptyInput();
  const ch = state.cheats || {};
  tank._driveL = 0; tank._driveR = 0; tank._jumpQueued = false; tank._hullDelta = 0;
  if (!tank.alive) return inp;
  // Cheats (local modes only, player 1): автоаим / автошот.
  if (tank.index === 0 && (ch.autoAim || ch.autoShot)) {
    const foe = state.tanks[1 - tank.index];
    if (foe && foe.alive) {
      const desired = angleTo(foe.x - tank.x, foe.z - tank.z);
      const aimErr = wrapAngle(desired - tank.turretAngle);
      if (ch.autoAim) inp.turretDelta = clamp(aimErr * 3.5, -1, 1);
      if (ch.autoShot) {
        const los = ch.pierceWalls || hasLineOfSight(tank.x, tank.z, foe.x, foe.z);
        inp.fire = !!(tank.gunState === 'ready' && Math.abs(aimErr) < 0.12 && los);
      }
    }
  }

  // Jump (J): cheat-only hop. The impulse itself is applied to the rigid
  // body inside the physics step (velocity.y = 7.5); pressing again
  // mid-air re-triggers it, so the cheat jump can be spammed to fly.
  const jumpPressed = !!inp.jump && !tank.prevJump;
  tank.prevJump = !!inp.jump;
  if (jumpPressed && state.cheats?.jump) { tank._jumpQueued = true; tank.tipping = false; }

  // Tracked differential drive targets (2013 patch numbers): center speed
  // MoveTowards by lateral accel, differential MoveTowards by turn accel
  // (anti-inertial 280 deg/s^2 on reversal). TankPhysics turns these two
  // desired track speeds into impulses at the four track contact points
  // of the rigid hull body.
  tank.nitro = Math.max(0, (tank.nitro || 0) - dt);
  const nitroOn = tank.nitro > 0;
  const move = clamp(inp.move || 0, -1, 1);
  const maxSpeed = hull.speed * (nitroOn ? 1.3 : 1);
  const baseTarget = move >= 0 ? move * maxSpeed : move * maxSpeed * 0.68;
  const diffTarget = clamp(inp.turn || 0, -1, 1) * hull.turn * TRACK_D;
  // The commanded track speeds persist across ticks (they ramp by the
  // 2013 accel limits); the actual speeds are read back from the rigid
  // body after each physics step and may lag when the hull is wedged.
  let vL = tank._cmdL, vR = tank._cmdR;
  if (!Number.isFinite(vL) || !Number.isFinite(vR)) {
    vL = tank.trackL; vR = tank.trackR;
  }
  if (!Number.isFinite(vL) || !Number.isFinite(vR)) {
    const s0 = tank.speedCur || 0, q0 = (tank.turnCur || 0) * TRACK_D;
    vL = s0 + q0; vR = s0 - q0;
  }
  let s = (vL + vR) / 2, q = (vL - vR) / 2;
  const accel = (hull.accel || 13) + (nitroOn ? 0.5 : 0);
  s += clamp(baseTarget - s, -accel * dt, accel * dt);
  let qRate = hull.turnAccel * TRACK_D;
  if (diffTarget !== 0 && Math.sign(diffTarget) !== Math.sign(q)) {
    qRate = ANTI_INERTIAL_TURN_ACCEL * TRACK_D;
  }
  q += clamp(diffTarget - q, -qRate * dt, qRate * dt);
  tank._driveL = s + q; tank._driveR = s - q;
  tank._cmdL = tank._driveL; tank._cmdR = tank._driveR;
  tank.cmdYaw = diffTarget / TRACK_D; // driver-commanded yaw this tick
  tank.cmdSpeed = baseTarget; // driver-demanded center speed this tick
  return inp;
}

// After the rigid-body step, settle tanks that are resting on a support
// (ground, crate top, foe top) onto the exact height. The support rule is
// the v3.7 one: the tank CENTER must be over the support, so a corner
// graze beside a crate falls instead of floating; a half-off hull tips
// over the edge through the contact solver (no snap, natural pitch/roll).
function applySupportSnap(state, tank, phys) {
  const rec = phys.records[tank.index];
  if (!rec) return;
  const prevY = rec.prevY || 0, prevVy = rec.prevVy || 0;
  if ((tank.vy || 0) > 0.6) return;
  let support = null;
  for (const ob of ARENA.obstacles) {
    const overBox = Math.abs(tank.x - ob.x) <= ob.w / 2 + 0.3
      && Math.abs(tank.z - ob.z) <= ob.d / 2 + 0.3;
    if (overBox && tank.y >= ob.h - 0.55 && tank.y <= ob.h + 0.45) support = ob.h;
  }
  const foe = state.tanks[1 - tank.index];
  if (foe && foe.alive) {
    const foeTop = (foe.y || 0) + 2 * HULL_HALF_HEIGHT;
    const d = Math.hypot(tank.x - foe.x, tank.z - foe.z);
    if (d < foe.radius + 0.35 && tank.y >= foeTop - 0.55 && tank.y <= foeTop + 0.45) {
      support = support === null ? foeTop : Math.max(support, foeTop);
    }
  }
  if (support === null && tank.y <= 0.35) support = 0;
  if (support === null) return;
  const landedHard = prevVy < -2 || prevY > support + 0.3;
  phys.setTankSupportY(tank, support);
  if (landedHard && prevY > support + 0.05) {
    emit(state, { type: 'land', tank: tank.index, x: tank.x, z: tank.z });
  }
}

function finishTank(state, tank, inp, dt) {
  const ch = state.cheats || {};
  if (tank.alive) {
    // Turret is keyboard-driven only (Z/X) — mouse aim is gone. Turning
    // the hull carries the turret with it, preserving the relative angle.
    const hullDelta = tank._hullDelta || 0;
    tank.turretAngle = wrapAngle(tank.turretAngle + hullDelta
      + clamp(inp.turretDelta || 0, -1, 1) * 2.0 * dt);
    tank.fireCd = Math.max(0, tank.fireCd - dt);
    if (ch.instantReload && tank.index === 0 && tank.gunState === 'reload') {
      tank.gunState = 'ready'; tank.wp = tank.maxWp; // cheat: мгновенная перезарядка
    }
    tank.recoil = Math.max(0, tank.recoil - dt * 2.4);
    tank.hitFlash = Math.max(0, tank.hitFlash - dt);
  }
  updateRailgun(state, tank, inp, dt);
}

export function stepMatch(state, inputs, dt = DT) {
  state.events.length = 0;
  state.tick++;
  state.time += dt;

  if (state.phase === 'countdown') {
    state.phaseTimer -= dt;
    // Allow aiming & repositioning slightly before start? No: freeze until 0.
    if (state.phaseTimer <= 0) {
      state.phase = 'playing';
      state.phaseTimer = ROUND_TIME;
      emit(state, { type: 'roundStart', round: state.round });
    }
    return state;
  }

  if (state.phase === 'roundEnd') {
    // Let remaining shells fly out harmlessly while the round banner shows
    for (let i = state.shells.length - 1; i >= 0; i--) {
      state.shells[i].life -= dt;
      if (state.shells[i].life <= 0) state.shells.splice(i, 1);
    }
    state.phaseTimer -= dt;
    if (state.phaseTimer <= 0) {
      if (state.matchWinner >= 0) {
        state.phase = 'matchEnd';
      } else {
        state.round++;
        resetRound(state);
      }
    }
    return state;
  }

  if (state.phase === 'matchEnd') return state;

  state.phaseTimer -= dt;
  const prepared = [
    prepareTankDrive(state, state.tanks[0], inputs[0], dt),
    prepareTankDrive(state, state.tanks[1], inputs[1], dt),
  ];
  const phys = physicsFor(state);
  phys.step(state, dt);
  for (const tank of state.tanks) applySupportSnap(state, tank, phys);
  finishTank(state, state.tanks[0], prepared[0], dt);
  finishTank(state, state.tanks[1], prepared[1], dt);
  updateShells(state, dt);
  updatePickups(state, dt);

  if (state.phaseTimer <= 0 && state.phase === 'playing') {
    // Time out: higher HP% wins, tie => sudden death both take damage
    const a = state.tanks[0].hp / state.tanks[0].maxHp;
    const b = state.tanks[1].hp / state.tanks[1].maxHp;
    if (Math.abs(a - b) > 0.01) {
      const winner = a > b ? 0 : 1;
      state.scores[winner]++;
      state.roundWinner = winner;
      state.phase = 'roundEnd';
      state.phaseTimer = 3.0;
      if (state.scores[winner] >= WIN_SCORE) state.matchWinner = winner;
      emit(state, { type: 'roundTimeout', winner });
    } else {
      state.phaseTimer = 15;
      applyDamage(state, state.tanks[0], 20, 1);
      if (state.tanks[0].alive) applyDamage(state, state.tanks[1], 20, 0);
      emit(state, { type: 'suddenDeath' });
    }
  }
  return state;
}

export function snapshot(state) {
  return {
    tick: state.tick,
    phase: state.phase,
    phaseTimer: Math.max(0, +state.phaseTimer.toFixed(3)),
    round: state.round,
    scores: state.scores.slice(),
    roundWinner: state.roundWinner,
    matchWinner: state.matchWinner,
    tanks: state.tanks.map(t => {
      const rec = physicsByState.get(state)?.records?.[t.index];
      const q = rec?.body?.quaternion || null;
      const vel = rec?.body?.velocity || null;
      const ang = rec?.body?.angularVelocity || null;
      return {
        index: t.index, name: t.name, loadout: t.loadout,
        x: +t.x.toFixed(3), z: +t.z.toFixed(3), y: +(t.y || 0).toFixed(3), vy: +(t.vy || 0).toFixed(3),
        pitch: +(t.pitch || 0).toFixed(3), roll: +(t.roll || 0).toFixed(3),
        q: q ? [+q.x.toFixed(4), +q.y.toFixed(4), +q.z.toFixed(4), +q.w.toFixed(4)]
          : (Array.isArray(t.q) ? t.q.map(v => +(+v).toFixed(4)) : null),
        vel: vel ? [+vel.x.toFixed(3), +vel.y.toFixed(3), +vel.z.toFixed(3)] : (t.vel || [0, 0, 0]),
        angVel: ang ? [+ang.x.toFixed(3), +ang.y.toFixed(3), +ang.z.toFixed(3)] : (t.angVel || [0, 0, 0]),
        hullAngle: +t.hullAngle.toFixed(4), turretAngle: +t.turretAngle.toFixed(4),
        hp: Math.round(t.hp), maxHp: t.maxHp,
        wp: Math.round(t.wp), maxWp: t.maxWp,
        alive: t.alive, recoil: +t.recoil.toFixed(3), hitFlash: +t.hitFlash.toFixed(3),
        gunState: t.gunState || 'ready', warmup01: +(t.warmup01 || 0).toFixed(3), speedCur: +(t.speedCur || 0).toFixed(3),
        nitro: +(t.nitro || 0).toFixed(2), turnCur: +(t.turnCur || 0).toFixed(4),
        kills: t.kills,
      };
    }),
    shells: state.shells.map(s => ({
      id: s.id, owner: s.owner, x: +s.x.toFixed(3), z: +s.z.toFixed(3),
      vx: +s.vx.toFixed(2), vz: +s.vz.toFixed(2), power: s.power, bounces: s.bounces,
    })),
    pickups: state.pickups.map(p => ({ id: p.id, x: p.x, z: p.z, kind: p.kind, life: +p.life.toFixed(2) })),
  };
}

// ---------------------------------------------------------------------------
// Bot AI: patrols, uses cover, leads shots, grabs pickups.
// ---------------------------------------------------------------------------
const BOT_LEVELS = {
  rookie: { aimJitter: 0.16, reaction: 0.55, lead: 0.35, aggression: 0.55, inaccuracy: 0.12 },
  officer: { aimJitter: 0.08, reaction: 0.30, lead: 0.70, aggression: 0.75, inaccuracy: 0.055 },
  ace: { aimJitter: 0.035, reaction: 0.16, lead: 0.95, aggression: 0.92, inaccuracy: 0.025 },
};

export function computeBotInput(state, selfIndex, difficulty = 'officer', memory = {}) {
  if (selfIndex === 1 && state.cheats?.botStop) return emptyInput(); // cheat: бот стоп
  const cfg = BOT_LEVELS[difficulty] || BOT_LEVELS.officer;
  const me = state.tanks[selfIndex], foe = state.tanks[1 - selfIndex];
  const inp = emptyInput();
  if (!me.alive || !foe.alive || state.phase !== 'playing') return inp;
  memory.think = (memory.think || 0) - DT;
  memory.desiredAngle = memory.desiredAngle ?? me.turretAngle;
  memory.strafe = memory.strafe || 1;
  memory.nextStrafe = (memory.nextStrafe || 0) - DT;

  const dx = foe.x - me.x, dz = foe.z - me.z;
  const directDist = Math.hypot(dx, dz);
  const los = hasLineOfSight(me.x, me.z, foe.x, foe.z);

  // Choose destination: pickup if needed, or flanking/strafe position
  if (memory.think <= 0) {
    memory.think = cfg.reaction;
    let target = null;
    if ((me.hp < me.maxHp * 0.6 || me.wp < 40) && state.pickups.length) {
      let best = null, bestD = Infinity;
      for (const p of state.pickups) {
        if (p.kind === 'repair' && me.hp > me.maxHp * 0.8) continue;
        const d = Math.hypot(p.x - me.x, p.z - me.z);
        if (d < bestD) { bestD = d; best = p; }
      }
      if (best) target = best;
    }
    memory.target = target;
    if (rand(state) < cfg.inaccuracy) memory.strafe *= -1;
  }
  if (memory.nextStrafe <= 0) {
    memory.nextStrafe = 1.8 + rand(state) * 2.4;
    if (rand(state) < 0.45) memory.strafe *= -1;
  }

  const goal = memory.target || { x: foe.x * 0.35 + Math.cos(state.time * 0.6 + selfIndex) * 7 * memory.strafe,
                                  z: foe.z * 0.35 + Math.sin(state.time * 0.6 + selfIndex) * 7 * memory.strafe };
  let gx = goal.x - me.x, gz = goal.z - me.z;
  // Avoid obstacles by steering around their inflated rectangle: if the
  // straight line to the goal crosses it, aim at the nearest point on its
  // boundary (pushed slightly outward) and follow the perimeter around.
  for (const ob of ARENA.obstacles) {
    const hw = ob.w / 2 + 2.3, hd = ob.d / 2 + 2.3;
    let blocked = false;
    for (let i = 1; i < 12 && !blocked; i++) {
      const px = me.x + gx * i / 12, pz = me.z + gz * i / 12;
      if (Math.abs(px - ob.x) < hw && Math.abs(pz - ob.z) < hd) blocked = true;
    }
    if (blocked) {
      const bx = clamp(me.x, ob.x - hw, ob.x + hw);
      const bz = clamp(me.z, ob.z - hd, ob.z + hd);
      let ox = bx - ob.x, oz = bz - ob.z;
      if (Math.abs(ox) < 0.01 && Math.abs(oz) < 0.01) { ox = 1; oz = 0; }
      const ol = Math.hypot(ox, oz);
      const wx = bx + ox / ol * 1.4 - me.x;
      const wz = bz + oz / ol * 1.4 - me.z;
      gx = wx; gz = wz;
      break;
    }
  }
  // Keep inside arena
  if (Math.abs(me.x) > ARENA.halfW - 3.5) gx += -Math.sign(me.x) * 8;
  if (Math.abs(me.z) > ARENA.halfD - 3.5) gz += -Math.sign(me.z) * 8;

  const desiredHull = angleTo(gx, gz);
  const hullDiff = wrapAngle(desiredHull - me.hullAngle);
  inp.turn = clamp(hullDiff * 2.2, -1, 1);
  const aligned = Math.abs(hullDiff) < 0.7;
  // Big heading error: pivot in place (counter-rotating tracks) instead of
  // creeping forward — creeping into a wall stalls both tracks and freezes
  // the turn.
  inp.move = aligned ? (directDist < 5 && los ? -0.45 : 0.95) : (Math.abs(hullDiff) > 0.9 ? 0 : 0.25);

  // Aim with lead prediction (hitscan railgun needs no lead)
  const turret = TURRETS[me.loadout.turret];
  const shellSpeed = turret.speed;
  const leadTime = turret.hitscan ? 0 : clamp(directDist / shellSpeed, 0, 0.9) * cfg.lead;
  const foeHull = HULLS[foe.loadout.hull];
  const fdir = dirFromAngle(foe.hullAngle);
  const predX = foe.x + fdir.x * foeHull.speed * leadTime * 0.55;
  const predZ = foe.z + fdir.z * foeHull.speed * leadTime * 0.55;
  const targetAngle = angleTo(predX - me.x, predZ - me.z);
  memory.desiredAngle = wrapAngle(memory.desiredAngle + wrapAngle(targetAngle - memory.desiredAngle) * clamp(cfg.reaction * 3, 0.08, 0.6));
  const aimTarget = wrapAngle(memory.desiredAngle + (rand(state) - 0.5) * cfg.aimJitter);
  // Keyboard-style turret traverse (no mouse aim in the sim anymore)
  inp.turretDelta = clamp(wrapAngle(aimTarget - me.turretAngle) * 3.5, -1, 1);

  const aimError = Math.abs(wrapAngle(aimTarget - angleTo(dx, dz)));
  // Canonical railgun: tap fire to start the warmup; the beam fires on its
  // own after the delay, so press only when ready with the aim settled.
  if (los && aimError < 0.10 + cfg.inaccuracy && me.gunState === 'ready'
    && state.tick >= (memory.nextShotTick || 0)) {
    inp.fire = true;
    const cycle = (turret.warmupTime || 0.6) + (turret.reloadTime || 5);
    memory.nextShotTick = state.tick + Math.round((cycle + 0.4) * 60);
  }
  // Anti-stuck: wall hits now stop the hull, so a bot nose-first against an
  // obstacle must back out and turn away instead of grinding forever.
  if (memory.unstuckT > 0) {
    memory.unstuckT -= DT;
    inp.move = -0.85;
    inp.turn = memory.stuckDir || 1;
    inp.fire = false;
  } else if (Math.abs(me.speedCur || 0) < 0.4 && Math.abs(inp.move) > 0.15) {
    memory.stuckT = (memory.stuckT || 0) + DT;
    if (memory.stuckT > 1.1) {
      memory.stuckT = 0;
      memory.unstuckT = 0.9;
      memory.stuckDir = Math.sign(wrapAngle(desiredHull - me.hullAngle)) || (rand(state) < 0.5 ? -1 : 1);
    }
  } else {
    memory.stuckT = 0;
  }
  return inp;
}
