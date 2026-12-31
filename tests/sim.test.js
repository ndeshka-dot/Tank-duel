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

// 2. Railgun: hold to charge, release to fire; costs WP; WP regenerates
{
  const s = createMatch({ seed: 7 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const hold = { ...emptyInput(), fire: true, aim: Math.PI / 2 };
  run(s, 60, () => [hold, emptyInput()]);
  assert.ok(s.tanks[0].charging, 'should be charging while fire is held');
  assert.ok(s.tanks[0].charge >= 1, 'charge should reach full');
  stepMatch(s, [emptyInput(), emptyInput()], DT); // release
  const ev = s.events.find(e => e.type === 'railgun');
  assert.ok(ev, 'release should fire the railgun beam');
  assert.equal(s.tanks[0].charging, false);
  assert.ok(s.tanks[0].wp < 100 - TURRETS.railgun.wpCost + 1);
  const wpAfter = s.tanks[0].wp;
  run(s, 60, () => [emptyInput(), emptyInput()]);
  assert.ok(s.tanks[0].wp > wpAfter);
}

// 3. Power shot costs more WP
{
  const s = createMatch({ seed: 9 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  const pw = { ...emptyInput(), fire: true, power: true, aim: Math.PI / 2 };
  run(s, 60, () => [pw, emptyInput()]);
  stepMatch(s, [emptyInput(), emptyInput()], DT); // release
  assert.ok(s.tanks[0].wp <= 100 - TURRETS.railgun.powerCost + 1);
  const ev = s.events.find(e => e.type === 'railgun');
  assert.ok(ev && ev.power === true, 'released power beam expected');
}

// 4. Direct hit lowers HP; enough hits win a round & match
{
  const s = createMatch({ seed: 11 });
  run(s, 180, () => [emptyInput(), emptyInput()]);
  let held = false;
  let shots = 0;
  for (let i = 0; i < 60 * 90 && s.matchWinner < 0; i++) {
    const t0 = s.tanks[0], t1 = s.tanks[1];
    // Keep both tanks in the clear northern lane (z = 13) for a clean line of fire
    if (s.phase === 'playing') { t0.z = 13; t1.z = 13; }
    const aim = Math.atan2(t1.x - t0.x, t1.z - t0.z);
    let fire = false;
    if (held) {
      if (t0.charge >= 1) { fire = false; held = false; shots++; }
      else fire = true;
    } else if (s.phase === 'playing' && t0.fireCd <= 0 && t0.wp >= TURRETS.railgun.wpCost) {
      fire = true;
      held = true;
    }
    const inp = { ...emptyInput(), aim, fire };
    stepMatch(s, [inp, emptyInput()], DT);
  }
  const fired = shots;
  assert.ok(fired > 0, 'should fire');
  assert.equal(s.matchWinner, 0, 'player 0 should win the match');
  run(s, 240, () => [emptyInput(), emptyInput()]);
  assert.equal(s.phase, 'matchEnd');
  assert.equal(s.scores[0], WIN_SCORE);
  assert.equal(s.phase, 'matchEnd');
}

// 5. Bots can duel without crashing or leaving arena bounds
{
  const s = createMatch({ seed: 99 });
  const m0 = {}, m1 = {};
  for (let i = 0; i < 60 * 40; i++) {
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
  run(s, 30, () => [emptyInput(), manual]);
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
  run(s, 60, () => [hold, emptyInput()]);
  stepMatch(s, [emptyInput(), emptyInput()], DT); // release toward obstacle at (-9,0)
  assert.equal(s.tanks[1].hp, s.tanks[1].maxHp, 'beam should be blocked by the obstacle');
  s.tanks[0].z = 13; s.tanks[1].z = 13; // clear northern lane
  run(s, 120, () => [hold, emptyInput()]);
  stepMatch(s, [emptyInput(), emptyInput()], DT); // release
  assert.ok(s.tanks[1].hp < s.tanks[1].maxHp, 'beam should damage the enemy in a clear lane');
}

function wrapDiff(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

console.log('All simulation tests passed.');
