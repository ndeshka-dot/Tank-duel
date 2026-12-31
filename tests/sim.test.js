import assert from 'node:assert/strict';
import {
  createMatch, stepMatch, emptyInput, computeBotInput, DT,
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

// 2. Balloon railgun: exactly ONE shot per press; holding must not stream; empty -> reload
{
  const s = createMatch({ seed: 7 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const hold = { ...emptyInput(), fire: true, aim: Math.PI / 2 };
  const countBeams = inp => {
    stepMatch(s, [inp, emptyInput()], DT);
    return s.events.filter(e => e.type === 'railgun').length;
  };
  let beams = 0;
  for (let i = 0; i < 30; i++) beams += countBeams(hold);
  assert.equal(beams, 1, 'holding fire must produce exactly one shot');
  assert.equal(s.tanks[0].wp, 100 - TURRETS.railgun.drainPerShot);
  assert.equal(s.tanks[0].gunState, 'ready');
  for (let i = 0; i < 30; i++) beams += countBeams(hold); // still held: no new shots
  assert.equal(beams, 1, 'held fire must not stream extra beams');
  countBeams(emptyInput()); // release
  beams += countBeams(hold); // second distinct press
  assert.equal(beams, 2);
  assert.equal(s.tanks[0].wp, 0);
  assert.equal(s.tanks[0].gunState, 'reload', 'empty balloon must switch to reload');
  // During reload: no shots even on fresh presses; balloon refills over 4 s
  let beamsInReload = 0;
  for (let i = 0; i < 120; i++) {
    beamsInReload += countBeams(i % 10 === 0 ? hold : emptyInput());
    assert.equal(s.tanks[0].gunState, 'reload');
  }
  assert.equal(beamsInReload, 0, 'no shots during reload');
  assert.ok(s.tanks[0].wp > 40 && s.tanks[0].wp < 60, 'balloon refills smoothly during reload');
  run(s, 150, () => [emptyInput(), emptyInput()]);
  assert.equal(s.tanks[0].wp, 100);
  assert.equal(s.tanks[0].gunState, 'ready');
}

// 3. A powered shot needs a full balloon, spends it all and hits harder
{
  const s = createMatch({ seed: 9 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const pw = { ...emptyInput(), fire: true, power: true, aim: Math.PI / 2 };
  let beams = 0, powerBeams = 0;
  for (let i = 0; i < 30; i++) {
    stepMatch(s, [pw, emptyInput()], DT);
    for (const e of s.events) if (e.type === 'railgun') { beams++; if (e.power) powerBeams++; }
  }
  assert.equal(beams, 1, 'one powered shot per press');
  assert.equal(powerBeams, 1);
  assert.equal(s.tanks[0].gunState, 'reload');
  assert.ok(s.tanks[0].wp < 25, 'balloon spent, refill just started');
}

// 4. One press = one shot worth half the target's HP; enough shots win rounds & the match
{
  const s = createMatch({ seed: 11 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  // Verify the half-HP rule on the first clean hit
  s.tanks[0].z = 13; s.tanks[1].z = 13;
  const maxHp1 = s.tanks[1].maxHp;
  stepMatch(s, [{ ...emptyInput(), aim: Math.PI / 2, fire: true }, emptyInput()], DT);
  assert.ok(s.tanks[1].hp <= maxHp1 * 0.5 + 1 && s.tanks[1].hp > 0,
    `one shot should leave about half HP, got ${s.tanks[1].hp}/${maxHp1}`);
  let shots = 1;
  let cooldown = 150;
  for (let i = 0; i < 60 * 120 && s.matchWinner < 0; i++) {
    const t0 = s.tanks[0], t1 = s.tanks[1];
    if (s.phase === 'playing') { t0.z = 13; t1.z = 13; }
    const aim = Math.atan2(t1.x - t0.x, t1.z - t0.z);
    let fire = false;
    if (s.phase === 'playing' && cooldown <= 0 && t0.gunState === 'ready' && t0.wp >= TURRETS.railgun.drainPerShot) {
      fire = true;
      cooldown = 150;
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
  assert.ok(Math.abs(s.tanks[0].turretAngle - before0) < 1e-9, 'idle turret should not rotate');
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

// 8. Railgun beam is blocked by concrete but damages a tank in a clear lane
{
  const s = createMatch({ seed: 13 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const hold = { ...emptyInput(), fire: true, aim: Math.PI / 2 };
  let beams = 0;
  for (let i = 0; i < 30; i++) {
    stepMatch(s, [hold, emptyInput()], DT);
    beams += s.events.filter(e => e.type === 'railgun').length;
  }
  assert.equal(beams, 1);
  assert.equal(s.tanks[1].hp, s.tanks[1].maxHp, 'beam should be blocked by the obstacle');
  s.tanks[0].z = 13; s.tanks[1].z = 13; // clear northern lane
  stepMatch(s, [emptyInput(), emptyInput()], DT); // release, then a fresh press
  stepMatch(s, [hold, emptyInput()], DT);
  assert.ok(s.tanks[1].hp <= s.tanks[1].maxHp * 0.5 + 1, 'beam should damage the enemy in a clear lane');
}

function wrapDiff(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

console.log('All simulation tests passed.');
