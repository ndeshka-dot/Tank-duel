// Rigid-body tank physics on cannon-es.
//
// One dynamic box body per hull. The tracks are NOT separate bodies:
// each tick the drive controller applies impulses at the four track contact
// points (front/rear of each track) so every point's forward speed tracks
// its commanded track speed. The average of the two track speeds drives
// the hull, their difference yaws it (skid steering). Ground, arena walls
// and obstacles are static bodies, so wall stalls, pivoting around a
// blocked track, pushing the other tank, landing on boxes and tipping
// over edges all come out of the contact solver. Body angles are never
// locked: a hull can pitch/roll/flip exactly like a real rigid body.
//
// cannon-es note: Body.applyImpulse(impulse, relativePoint) expects the
// point RELATIVE to the center of mass in world orientation (not a world
// point) — relativePoint = quaternion * localPoint. We convert the local
// track/turret points that way below.

import * as CANNON from 'cannon-es';

// Game-world gravity: the cheat jump (impulse 7.5 m/s, tuned long before
// cannon-es) was balanced against 22 m/s^2, so the rigid-body world uses
// the same arcade gravity instead of Earth's 9.82.
export const PHYSICS_GRAVITY = -22;
export const HULL_HALF_HEIGHT = 0.775; // hull collision box is 1.55 m tall (deck + turret)
export const TRACK_DRIVE_GAIN = 0.85; // impulse servo gain per track point
export const LATERAL_GRIP_GAIN = 0.22; // arcade anti-slide impulse at the COM
export const RECOIL_IMPULSE = 12000; // N*s, fixed: light hulls get kicked harder

const _v1 = new CANNON.Vec3();
const _v2 = new CANNON.Vec3();
const _v3 = new CANNON.Vec3();

export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

// Euler YXZ (yaw, pitch, roll) -> quaternion, matching the renderer's
// root.rotation.order = 'YXZ'.
export function quatFromYawPitchRoll(yaw, pitch, roll) {
  const q = new CANNON.Quaternion();
  q.setFromEuler(pitch, yaw, roll, 'YXZ');
  return q;
}

// Quaternion -> yaw/pitch/roll for the renderer's YXZ root.
export function yawPitchRollFromQuat(q) {
  const f = q.vmult(new CANNON.Vec3(0, 0, 1)); // hull forward (+Z local)
  const r = q.vmult(new CANNON.Vec3(1, 0, 0)); // hull right (+X local)
  const yaw = Math.atan2(f.x, f.z);
  const pitch = -Math.asin(clamp(f.y, -1, 1));
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  // Undo the yaw, then roll is the tilt of the right axis around forward.
  const ux = cy * r.x - sy * r.z;
  const roll = Math.atan2(r.y, ux);
  return { yaw, pitch, roll };
}

export class TankPhysics {
  constructor(state, { hulls, arena, trackD }) {
    this.hulls = hulls;
    this.arena = arena;
    this.trackD = trackD;

    this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, PHYSICS_GRAVITY, 0) });
    this.world.broadphase = new CANNON.SAPBroadphase(this.world);
    if (this.world.solver && 'iterations' in this.world.solver) this.world.solver.iterations = 12;
    this.world.defaultContactMaterial.friction = 0.0004;
    this.world.defaultContactMaterial.restitution = 0;

    this.groundMat = new CANNON.Material('ground');
    this.hullMat = new CANNON.Material('hull');
    this.wallMat = new CANNON.Material('wall');
    this.world.addContactMaterial(new CANNON.ContactMaterial(this.hullMat, this.groundMat, {
      // cannon-es quirk: the friction slip limit is mu*m*g used directly
      // as an impulse limit (no dt factor), so the ContactMaterial mu has
      // to be scaled by dt to get a small physical mu (~0.025 here): the
      // velocity servo and the lateral grip term provide the actual
      // tread grip, this friction only grounds the hull. Unscaled,
      // even mu=0.12 behaves like glue: the bottom contacts stick and eat
      // the track impulses instead of letting the hull drive. Track
      // propulsion is delivered by the drive impulses at the track points
      // (like tread thrust); this friction only grounds the hull.
      friction: 0.0004, restitution: 0,
      contactEquationStiffness: 1e7, contactEquationRelaxation: 3,
      frictionEquationStiffness: 1e7, frictionEquationRelaxation: 3,
    }));
    this.world.addContactMaterial(new CANNON.ContactMaterial(this.hullMat, this.wallMat, {
      friction: 0.0004, restitution: 0,
      contactEquationStiffness: 1e7, contactEquationRelaxation: 3,
      frictionEquationStiffness: 1e7, frictionEquationRelaxation: 3,
    }));
    this.world.defaultContactMaterial.contactEquationStiffness = 1e7;
    this.world.defaultContactMaterial.contactEquationRelaxation = 3;

    // Ground plane.
    const ground = new CANNON.Body({ mass: 0, material: this.groundMat, shape: new CANNON.Plane() });
    ground.quaternion.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), -Math.PI / 2);
    this.world.addBody(ground);

    // Arena containment walls. The playfield edge (halfW/halfD minus the
    // old 0.55 m wall slack) is preserved, but the physics walls are tall
    // so even cheat-flight cannot leave the arena, as before.
    const ARENA = arena;
    const wallH = 24;
    const mkWall = (x, z, hx, hz) => {
      const b = new CANNON.Body({
        mass: 0, material: this.wallMat,
        shape: new CANNON.Box(new CANNON.Vec3(hx, wallH / 2, hz)),
        position: new CANNON.Vec3(x, wallH / 2, z),
      });
      this.world.addBody(b);
      return b;
    };
    const limX = ARENA.halfW - 0.55, limZ = ARENA.halfD - 0.55;
    mkWall(limX + 1, 0, 1, ARENA.halfD + 2);
    mkWall(-limX - 1, 0, 1, ARENA.halfD + 2);
    mkWall(0, limZ + 1, ARENA.halfW + 2, 1);
    mkWall(0, -limZ - 1, ARENA.halfW + 2, 1);

    // Static obstacle boxes (their tops are drivable, like the models).
    for (const ob of ARENA.obstacles) {
      const b = new CANNON.Body({
        mass: 0, material: this.wallMat,
        shape: new CANNON.Box(new CANNON.Vec3(ob.w / 2, ob.h / 2, ob.d / 2)),
        position: new CANNON.Vec3(ob.x, ob.h / 2, ob.z),
      });
      this.world.addBody(b);
    }

    this.records = state.tanks.map(tank => {
      const hull = this.hulls[tank.loadout.hull];
      const body = new CANNON.Body({
        mass: hull.mass,
        material: this.hullMat,
        shape: new CANNON.Box(new CANNON.Vec3(hull.halfW, HULL_HALF_HEIGHT, hull.halfL)),
        position: new CANNON.Vec3(tank.x, (tank.y || 0) + HULL_HALF_HEIGHT, tank.z),
        linearDamping: 0.01,
        angularDamping: 0.06,
        allowSleep: false,
      });
      body.quaternion.copy(quatFromYawPitchRoll(tank.hullAngle, tank.pitch || 0, tank.roll || 0));
      this.world.addBody(body);
      const trackZ = hull.halfL * 0.72;
      const trackY = -0.25; // drive points below the COM but above the sole: thrust without pitch-up
      const rec = {
        body,
        hull,
        last: null,
        prevY: tank.y || 0,
        prevVy: tank.vy || 0,
        // Track contact points (local): left/right x front/rear.
        pointsL: [
          new CANNON.Vec3(-trackD, trackY, -trackZ),
          new CANNON.Vec3(-trackD, trackY, trackZ),
        ],
        pointsR: [
          new CANNON.Vec3(trackD, trackY, -trackZ),
          new CANNON.Vec3(trackD, trackY, trackZ),
        ],
      };
      this.captureLast(tank, rec);
      return rec;
    });
  }

  record(tank) { return this.records[tank.index]; }

  captureLast(tank, rec) {
    rec.last = {
      x: tank.x, z: tank.z, y: tank.y || 0, vy: tank.vy || 0,
      hullAngle: tank.hullAngle, pitch: tank.pitch || 0, roll: tank.roll || 0,
    };
  }

  // Place the rigid body exactly on the tank's logical transform and stop
  // it. Used on round reset and when game code teleports a tank.
  teleport(tank, { withVelocity = false } = {}) {
    const rec = this.record(tank);
    if (!rec) return;
    const { body } = rec;
    body.position.set(tank.x, (tank.y || 0) + HULL_HALF_HEIGHT, tank.z);
    body.quaternion.copy(quatFromYawPitchRoll(tank.hullAngle, tank.pitch || 0, tank.roll || 0));
    if (withVelocity) {
      const fx = Math.sin(tank.hullAngle), fz = Math.cos(tank.hullAngle);
      const s = tank.speedCur || 0;
      body.velocity.set(fx * s, tank.vy || 0, fz * s);
      body.angularVelocity.set(0, tank.turnCur || 0, 0);
      tank._cmdL = Number.isFinite(tank.trackL) ? tank.trackL : 0;
      tank._cmdR = Number.isFinite(tank.trackR) ? tank.trackR : 0;
    } else {
      body.velocity.set(0, tank.vy || 0, 0);
      body.angularVelocity.set(0, 0, 0);
    }
    body.wakeUp();
    this.captureLast(tank, rec);
  }

  resetTank(tank) {
    tank.vy = 0;
    this.teleport(tank);
    const rec = this.record(tank);
    if (rec) rec.body.velocity.set(0, 0, 0);
    this.captureLast(tank, rec);
  }

  stopTank(tank) {
    const rec = this.record(tank);
    if (!rec) return;
    rec.body.velocity.set(0, 0, 0);
    rec.body.angularVelocity.set(0, 0, 0);
  }

  // Game code (tests, spawns) sometimes writes tank.x/y/hullAngle directly.
  // If the logical transform no longer matches the last synced one, put the
  // body there so the physics world and the game state stay in agreement.
  syncBodyFromTankIfMoved(tank) {
    const rec = this.record(tank);
    if (!rec || !rec.last) return;
    const l = rec.last;
    const posMoved = Math.abs(tank.x - l.x) > 1e-4 || Math.abs(tank.z - l.z) > 1e-4
      || Math.abs((tank.y || 0) - l.y) > 1e-4;
    const angMoved = Math.abs(wrapAngle(tank.hullAngle - l.hullAngle)) > 1e-4
      || Math.abs((tank.pitch || 0) - l.pitch) > 1e-4
      || Math.abs((tank.roll || 0) - l.roll) > 1e-4;
    const vyMoved = Math.abs((tank.vy || 0) - l.vy) > 1e-3;
    if (posMoved || angMoved) {
      this.teleport(tank, { withVelocity: true });
    } else if (vyMoved) {
      rec.body.velocity.y = tank.vy || 0;
      this.captureLast(tank, rec);
    }
  }

  // Velocity of a hull-local point, world frame (for track servo + readback).
  _pointVelocity(body, localPoint, outVel) {
    const rel = body.quaternion.vmult(localPoint, _v1);
    body.angularVelocity.cross(rel, _v2);
    outVel.set(
      body.velocity.x + _v2.x,
      body.velocity.y + _v2.y,
      body.velocity.z + _v2.z,
    );
    return rel; // _v1 holds the COM-relative world offset (for applyImpulse)
  }

  _driveTrack(rec, points, desiredSpeed, fwdH, dt) {
    const { body } = rec;
    const perPoint = (body.mass / 4) * TRACK_DRIVE_GAIN;
    // Cap the thrust per point per tick (engine-force limit): a track
    // wedged against a wall must push like an engine, not like an
    // unbounded velocity teleport into the contact solver.
    const maxJ = (body.mass / 4) * 40 * dt;
    for (const p of points) {
      const rel = this._pointVelocity(body, p, _v3);
      const fwdSpeed = _v3.x * fwdH.x + _v3.z * fwdH.z;
      const err = desiredSpeed - fwdSpeed;
      if (Math.abs(err) < 1e-9) continue;
      const j = clamp(err * perPoint, -maxJ, maxJ);
      body.applyImpulse(new CANNON.Vec3(fwdH.x * j, 0, fwdH.z * j), rel.clone());
    }
  }

  drive(tank, dt) {
    const rec = this.record(tank);
    if (!rec) return;
    const { body, hull } = rec;
    if (!tank.alive) {
      body.velocity.set(0, 0, 0);
      body.angularVelocity.set(0, 0, 0);
      return;
    }
    // Horizontal hull forward (the drive plane), robust even when the
    // hull pitches/rolls during a tip or a flip.
    let fx = Math.sin(tank.hullAngle), fz = Math.cos(tank.hullAngle);
    const fl = Math.hypot(fx, fz);
    if (fl > 1e-6) { fx /= fl; fz /= fl; }
    const fwdH = { x: fx, z: fz };

    const desiredL = Number.isFinite(tank._driveL) ? tank._driveL : (tank.trackL || 0);
    const desiredR = Number.isFinite(tank._driveR) ? tank._driveR : (tank.trackR || 0);
    this._driveTrack(rec, rec.pointsL, desiredL, fwdH, dt);
    this._driveTrack(rec, rec.pointsR, desiredR, fwdH, dt);

    // Arcade grip: bleed off lateral slide relative to the hull. Contact
    // friction with the wall still lets the hull travel along a wall,
    // because along-wall motion is mostly forward, not lateral.
    const rx = fwdH.z, rz = -fwdH.x; // hull right axis (matches sim.js)
    const latVel = body.velocity.x * rx + body.velocity.z * rz;
    const grip = -latVel * body.mass * LATERAL_GRIP_GAIN;
    body.applyImpulse(new CANNON.Vec3(rx * grip, 0, rz * grip), new CANNON.Vec3(0, 0, 0));

    // Standstill stabilization: with no drive command and barely any
    // motion, damp the body hard so contact-solver jitter cannot slowly
    // walk a parked hull (and its turret) around.
    const hSpeed = Math.hypot(body.velocity.x, body.velocity.z);
    const upright = Math.abs(tank.pitch || 0) < 0.03 && Math.abs(tank.roll || 0) < 0.03;
    if (upright && Math.abs(desiredL) < 0.05 && Math.abs(desiredR) < 0.05 && hSpeed < 0.15) {
      body.velocity.x *= 0.5;
      body.velocity.z *= 0.5;
      // Yaw-only damping: pitch/roll must stay free so a hull half-off a
      // crate edge can tip over the edge under gravity.
      body.angularVelocity.y *= 0.35;
    }

    // Keep the yaw rate inside the hull's designed turning band; contact
    // torque between ticks may exceed it briefly after a hard wall hit.
    const maxYaw = hull.turn * 1.15;
    body.angularVelocity.y = clamp(body.angularVelocity.y, -maxYaw, maxYaw);

    // Safety cap so recoil/contacts can never fling a tank across the map.
    const maxHoriz = hull.speed * 1.5 + 2;
    const hs = Math.hypot(body.velocity.x, body.velocity.z);
    if (hs > maxHoriz) {
      const k = maxHoriz / hs;
      body.velocity.x *= k;
      body.velocity.z *= k;
    }
  }

  // Shot recoil: a fixed impulse opposite the barrel at the turret mount.
  // Same N*s for every hull — the light one flies back harder. Returns the
  // velocity change projected on the hull's forward axis (m/s), so the
  // legacy track state used by the drive controller stays consistent.
  applyRecoil(tank, turretAngle) {
    const rec = this.record(tank);
    if (!rec || !tank.alive) return 0;
    const { body } = rec;
    const relAngle = wrapAngle(turretAngle - tank.hullAngle);
    const localDir = new CANNON.Vec3(Math.sin(relAngle), 0, Math.cos(relAngle));
    const worldDir = body.quaternion.vmult(localDir);
    worldDir.y = 0;
    const len = worldDir.length();
    if (len < 1e-6) return 0;
    worldDir.scale(1 / len, worldDir);
    const impulse = worldDir.scale(-RECOIL_IMPULSE);
    const relPoint = body.quaternion.vmult(new CANNON.Vec3(0, 0.45, 0.1));
    body.applyImpulse(impulse, relPoint);
    body.wakeUp();
    return -Math.cos(relAngle) * (RECOIL_IMPULSE / body.mass);
  }

  // Read the rigid body back into the plain tank fields the game logic
  // (bot, beam, pickups, snapshot) works with.
  syncTankFromBody(tank) {
    const rec = this.record(tank);
    if (!rec) return 0;
    const { body, hull } = rec;
    const { yaw, pitch, roll } = yawPitchRollFromQuat(body.quaternion);
    const hullDelta = wrapAngle(yaw - tank.hullAngle);

    tank.x = body.position.x;
    tank.z = body.position.z;
    tank.y = Math.max(0, body.position.y - HULL_HALF_HEIGHT);
    tank.vy = body.velocity.y;
    tank.hullAngle = yaw;
    tank.pitch = pitch;
    tank.roll = roll;
    tank.q = [body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w];
    tank.vel = [body.velocity.x, body.velocity.y, body.velocity.z];
    tank.angVel = [body.angularVelocity.x, body.angularVelocity.y, body.angularVelocity.z];

    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const trackSpeed = (points) => {
      let sum = 0;
      for (const p of points) {
        this._pointVelocity(body, p, _v3);
        sum += _v3.x * fx + _v3.z * fz;
      }
      return sum / points.length;
    };
    tank.trackL = trackSpeed(rec.pointsL);
    tank.trackR = trackSpeed(rec.pointsR);
    tank.speedCur = body.velocity.x * fx + body.velocity.z * fz;
    tank.turnCur = (tank.trackL - tank.trackR) / (2 * this.trackD);
    tank._hullDelta = hullDelta;
    void hull;
    this.captureLast(tank, rec);
    return hullDelta;
  }

  // Exact support height (ground / crate top / foe top): settle the body so
  // gameplay reads clean values (y == crate height) instead of solver jitter.
  setTankSupportY(tank, y) {
    const rec = this.record(tank);
    if (!rec) return;
    rec.body.position.y = y + HULL_HALF_HEIGHT;
    if (rec.body.velocity.y < 0) rec.body.velocity.y = 0;
    tank.y = y;
    tank.vy = rec.body.velocity.y;
    tank.vel = [rec.body.velocity.x, rec.body.velocity.y, rec.body.velocity.z];
    this.captureLast(tank, rec);
  }

  // One fixed physics tick for both tanks: (re)sync bodies from any direct
  // logical writes, queue the cheat jump, apply track impulses, step the
  // world once, then read both bodies back into the tank fields.
  step(state, dt) {
    for (const tank of state.tanks) {
      const rec = this.record(tank);
      if (!rec) continue;
      rec.prevY = tank.y || 0;
      rec.prevVy = tank.vy || 0;
      this.syncBodyFromTankIfMoved(tank);
      if (tank.alive && tank._jumpQueued) {
        rec.body.velocity.y = 7.5; // cheat jump impulse (J), matches the old hop
        rec.body.wakeUp();
      }
      tank._jumpQueued = false;
    }
    for (const tank of state.tanks) this.drive(tank, dt);
    this.world.step(dt);
    for (const tank of state.tanks) this.syncTankFromBody(tank);
  }
}
