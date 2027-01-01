import assert from 'node:assert/strict';
import {
  createMatch, stepMatch, emptyInput, computeBotInput, DT, snapshot,
  TURRETS, HULLS, ARENA, WIN_SCORE,
} from '../shared/sim.js';

function run(state, ticks, inputsFn) {
  for (let i = 0; i < ticks; i++) {
    stepMatch(state, inputsFn(i), DT);
  }
  return state;
}

// 1. Countdown -> playing, HP/WP initialized
{
  const s = createMatch({ seed: 42 });
  assert.equal(s.phase, 'countdown');
  run(s, 180, () => [emptyInput(), emptyInput()]);
  assert.equal(s.phase, 'playing');
  assert.equal(s.tanks[0].hp, HULLS.wasp.hp);
  assert.equal(s.tanks[0].wp, 100);
}

// 2. Canonical railgun: press -> warmup delay (no instant shot) -> auto beam -> long reload
{
  const s = createMatch({ seed: 7 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const press = { ...emptyInput(), fire: true, aim: Math.PI / 2 };
  const stepCount = (inp, n) => {
    let beams = 0;
    for (let i = 0; i < n; i++) {
      stepMatch(s, [inp, emptyInput()], DT);
      beams += s.events.filter(e => e.type === 'railgun').length;
    }
    return beams;
  };
  stepCount(press, 1); // single-tick press starts the warmup
  assert.equal(s.tanks[0].gunState, 'warmup', 'press should start the warmup');
  assert.ok(s.events.some(e => e.type === 'railgunWarmup'), 'warmup event (muzzle flash) expected');
  let beams = stepCount(emptyInput(), 20); // released already: shot must still come after the delay
  assert.equal(beams, 0, 'no shot during the first moments of warmup');
  assert.ok(s.tanks[0].wp < 75 && s.tanks[0].wp > 5,
    'balloon must drain during warmup, got ' + s.tanks[0].wp);
  beams += stepCount(emptyInput(), 70);
  assert.equal(beams, 1, 'exactly one beam after the warmup delay');
  assert.equal(s.tanks[0].gunState, 'reload', 'shot must trigger the long reload');
  // Holding fire through warmup+reload must not queue extra shots
  beams += stepCount(press, 60);
  assert.equal(beams, 1, 'held fire must not stream extra beams');
  // Fresh presses during reload do nothing
  stepCount(emptyInput(), 1);
  beams += stepCount(press, 30);
  assert.equal(beams, 1, 'no shots during reload');
  assert.ok(s.tanks[0].wp > 0 && s.tanks[0].wp < 100, 'charge refills during reload: ' + s.tanks[0].wp);
  run(s, 400, () => [emptyInput(), emptyInput()]);
  assert.equal(s.tanks[0].wp, 100);
  assert.equal(s.tanks[0].gunState, 'ready');
  // Second press fires a second single beam after its warmup
  stepCount(press, 1);
  beams += stepCount(emptyInput(), 90);
  assert.equal(beams, 2);
}

// 3. No powered variant anymore: even with the old power flag set, a press fires one normal shot
{
  const s = createMatch({ seed: 9 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const pw = { ...emptyInput(), fire: true, power: true, aim: Math.PI / 2 };
  stepMatch(s, [pw, emptyInput()], DT);
  assert.equal(s.tanks[0].gunState, 'warmup');
  let beams = 0, powerBeams = 0;
  for (let i = 0; i < 90; i++) {
    stepMatch(s, [emptyInput(), emptyInput()], DT);
    for (const e of s.events) if (e.type === 'railgun') { beams++; if (e.power) powerBeams++; }
  }
  assert.equal(beams, 1, 'one normal beam after the warmup');
  assert.equal(powerBeams, 0, 'Shift/power variant removed');
  assert.equal(s.tanks[0].gunState, 'reload');
  assert.ok(s.tanks[0].wp < 40, 'normal 5s reload just started');
}

// 4. One press fires one beam worth half the target's max HP; enough shots win the match
{
  const s = createMatch({ seed: 11 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  s.tanks[0].z = 13; s.tanks[1].z = 13; // clear northern lane
  const maxHp1 = s.tanks[1].maxHp;
  stepMatch(s, [{ ...emptyInput(), aim: Math.PI / 2, fire: true }, emptyInput()], DT);
  let beams = 0;
  for (let i = 0; i < 120 && s.tanks[1].hp >= maxHp1; i++) {
    stepMatch(s, [emptyInput(), emptyInput()], DT);
    beams += s.events.filter(e => e.type === 'railgun').length;
  }
  assert.equal(beams, 1);
  assert.ok(s.tanks[1].hp <= maxHp1 * 0.5 + 1 && s.tanks[1].hp > 0,
    `one shot should leave about half HP, got ${s.tanks[1].hp}/${maxHp1}`);
  let shots = 1;
  let cooldown = 0;
  for (let i = 0; i < 60 * 180 && s.matchWinner < 0; i++) {
    const t0 = s.tanks[0], t1 = s.tanks[1];
    if (s.phase === 'playing') { t0.z = 13; t1.z = 13; }
    const aim = Math.atan2(t1.x - t0.x, t1.z - t0.z);
    let fire = false;
    if (s.phase === 'playing' && cooldown <= 0 && t0.gunState === 'ready') {
      fire = true; // one-tick tap: starts warmup, beam follows ~0.6s later
      cooldown = 380;
    }
    if (cooldown > 0) cooldown--;
    stepMatch(s, [{ ...emptyInput(), aim, fire }, emptyInput()], DT);
    shots += s.events.filter(e => e.type === 'railgun').length;
  }
  assert.ok(shots > 1, 'should keep firing single shots');
  assert.equal(s.matchWinner, 0, 'player 0 should win the match');
  run(s, 240, () => [emptyInput(), emptyInput()]);
  assert.equal(s.phase, 'matchEnd');
  assert.equal(s.scores[0], WIN_SCORE);
}

// 5. Bots can duel without crashing or leaving arena bounds
{
  const s = createMatch({ seed: 99 });
  const m0 = {}, m1 = {};
  for (let i = 0; i < 60 * 80; i++) {
    const i0 = computeBotInput(s, 0, 'officer', m0);
    const i1 = computeBotInput(s, 1, 'ace', m1);
    stepMatch(s, [i0, i1], DT);
    for (const t of s.tanks) {
      assert.ok(Math.abs(t.x) <= ARENA.halfW && Math.abs(t.z) <= ARENA.halfD, 'tank inside arena');
      assert.ok(t.hp >= 0 && t.hp <= t.maxHp);
      assert.ok(t.wp >= 0 && t.wp <= t.maxWp);
    }
  }
  assert.ok(s.scores[0] + s.scores[1] > 0, 'bots should score at least one frag');
}

// 6. No aim angle means manual turret rotation (local P2 controls) works
{
  const s = createMatch({ seed: 5 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const before0 = s.tanks[0].turretAngle;
  const before1 = s.tanks[1].turretAngle;
  const manual = { ...emptyInput(), turretDelta: 1 };
  run(s, 60, () => [emptyInput(), manual]);
  assert.ok(Math.abs(wrapDiff(s.tanks[0].turretAngle - before0)) < 1e-6, 'idle turret should not rotate (rigid-body jitter only)');
  assert.ok(Math.abs(wrapDiff(s.tanks[1].turretAngle - before1)) > 1.5, 'manual turret should rotate');
}

// 7. Turning the hull carries the turret (relative angle preserved)
{
  const s = createMatch({ seed: 3 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const relBefore = wrapDiff(s.tanks[0].turretAngle - s.tanks[0].hullAngle);
  const turn = { ...emptyInput(), turn: 1 };
  run(s, 30, () => [turn, emptyInput()]);
  const relAfter = wrapDiff(s.tanks[0].turretAngle - s.tanks[0].hullAngle);
  assert.ok(Math.abs(wrapDiff(relAfter - relBefore)) < 1e-9, 'turret should rotate with the hull');
}

// 8. Railgun beam is blocked by concrete but damages a tank in a clear lane (piercing past it)
{
  const s = createMatch({ seed: 13 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const press = { ...emptyInput(), fire: true, aim: Math.PI / 2 };
  stepMatch(s, [press, emptyInput()], DT); // warmup toward the obstacle at (-9,0)
  let beams = 0;
  for (let i = 0; i < 90; i++) {
    stepMatch(s, [emptyInput(), emptyInput()], DT);
    beams += s.events.filter(e => e.type === 'railgun').length;
  }
  assert.equal(beams, 1);
  assert.equal(s.tanks[1].hp, s.tanks[1].maxHp, 'beam should be blocked by the obstacle');
  run(s, 320, () => [emptyInput(), emptyInput()]); // let the reload finish
  assert.equal(s.tanks[0].gunState, 'ready');
  s.tanks[0].z = 13; s.tanks[1].z = 13; // clear northern lane
  stepMatch(s, [press, emptyInput()], DT);
  for (let i = 0; i < 90; i++) stepMatch(s, [emptyInput(), emptyInput()], DT);
  assert.ok(s.tanks[1].hp <= s.tanks[1].maxHp * 0.5 + 1, 'beam should damage the enemy in a clear lane');
}

function wrapDiff(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// 10. Jump (J): hop rises then lands; a jumping tank flies over the beam
{
  const s = createMatch({ seed: 31 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  stepMatch(s, [{ ...emptyInput(), jump: true }, emptyInput()], DT);
  run(s, 18, () => [emptyInput(), emptyInput()]);
  assert.equal(s.tanks[0].y, 0, 'jump without the cheat should do nothing');
  s.cheats = { jump: true };
  stepMatch(s, [{ ...emptyInput(), jump: true }, emptyInput()], DT);
  run(s, 18, () => [emptyInput(), emptyInput()]);
  assert.ok(s.tanks[0].y > 0.4, 'tank should be airborne mid-jump, y=' + s.tanks[0].y);
  // Air spam: pressing J again mid-air resets vy — still airborne later
  stepMatch(s, [{ ...emptyInput(), jump: true }, emptyInput()], DT);
  run(s, 18, () => [emptyInput(), emptyInput()]);
  assert.ok(s.tanks[0].y > 0.4, 'air-spammed jump should keep the tank up, y=' + s.tanks[0].y);
  run(s, 60, () => [emptyInput(), emptyInput()]);
  assert.equal(s.tanks[0].y, 0, 'tank should land back on the ground');
}
// 11. Cheat-jump landing: tanks can land and stand on boxes and on the foe
{
  const s = createMatch({ seed: 41 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const t = s.tanks[0];
  const crate = { x: 0, z: 9.5, w: 5.2, d: 2.6, h: 1.8 };
  t.x = crate.x; t.z = crate.z; t.y = 3; t.vy = -1;
  run(s, 60, () => [emptyInput(), emptyInput()]);
  assert.equal(t.y, crate.h, 'tank should land and stand on the crate, y=' + t.y);
  // Drive off the edge and fall back to the ground
  t.hullAngle = Math.PI / 2; // toward +x, off the crate's east edge
  run(s, 120, () => [{ ...emptyInput(), move: 1 }, emptyInput()]);
  assert.equal(t.y, 0, 'tank should fall off the crate to the ground, y=' + t.y);

  const s2 = createMatch({ seed: 42 });
  run(s2, 180, () => [emptyInput(), emptyInput()]);
  const a = s2.tanks[0], b = s2.tanks[1];
  a.x = 0.4; a.z = 0; a.y = 3; a.vy = -2;
  b.x = 0; b.z = 0; b.y = 0; b.vy = 0;
  run(s2, 60, () => [emptyInput(), emptyInput()]);
  assert.ok(a.y >= 1.5, 'tank should land on top of the foe, y=' + a.y);
}
// 12. Half-off a crate edge: the tank TIPS over gradually, no teleport drop
{
  const s = createMatch({ seed: 43 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const t = s.tanks[0];
  t.x = 3.2; t.z = 9.5; t.y = 1.8; t.vy = 0; t.hullAngle = Math.PI / 2; t.turretAngle = Math.PI / 2;
  run(s, 30, () => [emptyInput(), emptyInput()]);
  assert.ok(t.y < 1.8 && t.y > 0.9, 'tank should be sinking gradually off the edge, y=' + t.y);
  assert.ok(Math.abs(t.pitch) > 0.15, 'tank should be tipping over the edge, pitch=' + t.pitch);
  run(s, 240, () => [emptyInput(), emptyInput()]);
  // Rigid body: parked half-off, the hull bridges between the crate edge
  // and the ground at a pitch (it does not flatten until it drives off).
  assert.ok(Math.abs(t.pitch) > 0.4, 'parked half-off hull should rest pitched on the edge, pitch=' + t.pitch);
  assert.ok(t.y > 0.5, 'bridged hull stays up on the edge contact, y=' + t.y);
  // Driving forward off the edge: the hull slides clear and flattens on
  // the ground.
  t.hullAngle = Math.PI / 2; t.turretAngle = Math.PI / 2; // face +x (already is)
  run(s, 180, () => [{ ...emptyInput(), move: 1 }, emptyInput()]);
  assert.equal(t.y, 0, 'tank should end flat on the ground after driving off, y=' + t.y);
  assert.ok(Math.abs(t.pitch) < 0.05, 'pitch should settle on the ground, pitch=' + t.pitch);
}
// 13. cannon-es rigid-body physics: quaternion in snapshots, pivot in
// place from counter-rotating tracks, top speed, recoil by mass
{
  const wrap = (a) => { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; };
  // Pivot in place: counter-rotating tracks yaw the hull, ~no translation
  const s = createMatch({ seed: 77 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const t = s.tanks[0];
  const x0 = t.x, z0 = t.z;
  let prev = t.hullAngle, total = 0;
  for (let i = 0; i < 120; i++) {
    stepMatch(s, [{ ...emptyInput(), turn: 1 }, emptyInput()], DT);
    total += wrap(t.hullAngle - prev); prev = t.hullAngle;
  }
  assert.ok(total > 2.2, 'pivot should rotate ~146deg in 2s, got ' + (total * 180 / Math.PI).toFixed(0));
  assert.ok(Math.hypot(t.x - x0, t.z - z0) < 0.5, 'pivot should stay in place');

  // Top speed in a clear lane (2013 number preserved through the servo)
  const s2 = createMatch({ seed: 78 });
  run(s2, 180, () => [emptyInput(), emptyInput()]);
  const t2 = s2.tanks[0];
  t2.x = -10; t2.z = 13; t2.hullAngle = Math.PI / 2; t2.turretAngle = Math.PI / 2;
  run(s2, 120, () => [{ ...emptyInput(), move: 1 }, emptyInput()]);
  assert.ok(t2.speedCur > 9, 'wasp should reach ~10 m/s, got ' + t2.speedCur);
  const snap = snapshot(s2);
  const q = snap.tanks[0].q;
  assert.ok(Array.isArray(q) && q.length === 4, 'snapshot should carry a quaternion');
  const qn = Math.hypot(q[0], q[1], q[2], q[3]);
  assert.ok(Math.abs(qn - 1) < 0.01, 'quaternion should be normalized, |q|=' + qn);
  assert.ok(snap.tanks[0].vel.every(Number.isFinite), 'snapshot velocity should be finite');

  // Recoil: the same impulse kicks the light Wasp back harder than the Hornet
  const recoilSpeed = (hullId) => {
    const sm = createMatch({ seed: 79, loadouts: [{ hull: hullId, turret: 'railgun' }, { hull: 'wasp', turret: 'railgun' }] });
    run(sm, 180, () => [emptyInput(), emptyInput()]);
    const a = sm.tanks[0], b = sm.tanks[1];
    a.x = -10; a.z = 13; a.hullAngle = Math.PI / 2; a.turretAngle = Math.PI / 2;
    b.x = 15; b.z = 13;
    stepMatch(sm, [{ ...emptyInput(), fire: true }, emptyInput()], DT);
    for (let i = 0; i < 120; i++) {
      stepMatch(sm, [emptyInput(), emptyInput()], DT);
      if (sm.events.some(e => e.type === 'railgun')) break;
    }
    run(sm, 3, () => [emptyInput(), emptyInput()]);
    return a.speedCur;
  };
  const kickWasp = recoilSpeed('wasp');
  const kickHornet = recoilSpeed('hornet');
  assert.ok(kickWasp < -1.0, 'wasp should recoil backwards, got ' + kickWasp);
  assert.ok(kickWasp < kickHornet - 0.4,
    `light hull should recoil harder than heavy (wasp ${kickWasp.toFixed(2)} vs hornet ${kickHornet.toFixed(2)})`);
}
console.log('All simulation tests passed.');

// 9. Railgun recoil kicks the hull backwards; nitro boosts top speed x1.3
{
  const s = createMatch({ seed: 21 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  stepMatch(s, [{ ...emptyInput(), fire: true }, emptyInput()], DT); // start warmup
  let kicked = false;
  for (let i = 0; i < 90 && !kicked; i++) {
    stepMatch(s, [emptyInput(), emptyInput()], DT);
    if (s.events.some(e => e.type === 'railgun')) {
      assert.ok(s.tanks[0].speedCur < -0.5, 'recoil should push the shooter back, got ' + s.tanks[0].speedCur);
      kicked = true;
    }
  }
  assert.ok(kicked, 'railgun shot should have fired');

  const s2 = createMatch({ seed: 22 });
  run(s2, 180, () => [emptyInput(), emptyInput()]);
  // Clear north lane so the run is not cut short by the centre obstacle
  s2.tanks[0].x = -18; s2.tanks[0].z = 12; s2.tanks[0].hullAngle = Math.PI / 2;
  s2.tanks[0].nitro = 6;
  const fwd = { ...emptyInput(), move: 1 };
  run(s2, 60, () => [fwd, emptyInput()]);
  assert.ok(s2.tanks[0].speedCur > 12, 'nitro top speed should exceed 12 m/s, got ' + s2.tanks[0].speedCur);
}
console.log('All simulation tests passed.');
