// Team match (Game.create({ team })): CPU-vs-CPU soak, rule invariants and determinism.
// node tools/team-test.js [matches] [difficulty] [--size=5] [--half=40] [-v]
require('../js/data.js'); require('../js/game.js'); require('../js/team-ai.js');
const ISO = globalThis.ISO, A = process.argv.slice(2), FL = A.filter((a) => a.startsWith('-')), POS = A.filter((a) => !a.startsWith('-'));
const N = +POS[0] || 12, diff = POS[1] || 'normal', SIZE = +((FL.find((a) => a.startsWith('--size=')) || '').slice(7)) || 5, HALF = +((FL.find((a) => a.startsWith('--half=')) || '').slice(7)) || 40, V = FL.includes('-v');
const { C } = ISO, L = ISO.Game.TM.L, STEP = C.STEP;
let fail = 0;
const bad = (m, ...x) => { fail++; if (fail < 30) console.log('FAIL', m, ...x); };

function squad(m, side) { const P = ISO.PLAYERS, out = []; for (let i = 0; i < SIZE - 1; i++) out.push(P[(m * 11 + side * 5 + i * 7) % P.length]); return out; }
function play(m, seed, diffs) {
  const G = ISO.Game.create({ team: { home: squad(m, 0), away: squad(m, 1), half: HALF }, seed, kickoff: m % 2 });
  const brains = G.players.map((p) => ISO.TeamAI.create(diffs[p.team]));
  const tally = { ev: {}, maxStep: 0, still: 0, stuck: 0, setLong: 0, steps: 0 };
  let setT = 0;
  while (G.phase !== 'end' && G.t < HALF * 2 * 3 + 300) {
    const inp = G.players.map((p, i) => ISO.TeamAI.update(G, p, brains[i], STEP));
    const t0 = process.hrtime.bigint();
    ISO.Game.step(G, inp);
    const us = Number(process.hrtime.bigint() - t0) / 1000;
    if (tally.steps++ > 200) tally.maxStep = Math.max(tally.maxStep, us);
    for (const e of G.events) tally.ev[e.type] = (tally.ev[e.type] || 0) + 1;
    G.events.length = 0;
    const b = G.ball;
    for (const o of [b, ...G.players, ...G.keepers]) if (!(Number.isFinite(o.x) && Number.isFinite(o.y) && Number.isFinite(o.vx) && Number.isFinite(o.vy))) { bad('NaN', m); return null; }
    if (G.phase === 'play') {
      if (b.x < -60 || b.x > L + 60 || b.y < -40 || b.y > C.FH + 40) bad('ball off the world', m, b.x, b.y);
      for (const p of G.players) if (p.x < -20 || p.x > L + 20 || p.y < -20 || p.y > C.FH + 20) bad('player off the world', m, p.idx, p.x, p.y);
      for (const k of G.keepers) if (k.team === 0 ? k.x > C.BOXD : k.x < L - C.BOXD) bad('keeper out of the box', m, k.team, k.x);
      if (!b.owner && !b.holder && Math.hypot(b.vx, b.vy) < 1) { if (++tally.still > 120 * 6) { tally.stuck++; tally.still = 0; } } else tally.still = 0;
      if (G.tm.set) { if ((setT += STEP) > ISO.Game.TM.SET_MAX + 1) { tally.setLong++; setT = 0; } } else setT = 0;
    }
  }
  return { G, tally };
}

const tot = { goals: [0, 0], wins: [0, 0], shots: 0, onT: 0, saves: 0, tackles: 0, passes: 0, outs: {}, own: 0, maxStep: 0, unfinished: 0 };
for (let m = 0; m < N; m++) {
  const r = play(m, 5000 + m, [diff, diff]);
  if (!r) continue;
  const { G, tally } = r;
  if (G.phase !== 'end') { tot.unfinished++; bad('unfinished', m, G.score, G.time.toFixed(1)); continue; }
  if (tally.stuck) bad('ball stuck', m, tally.stuck);
  if (tally.setLong) bad('set piece never taken', m, tally.setLong);
  if (G.time < HALF * 2 - 1e-6) bad('ended before full time', m, G.time);
  if (G.score[0] === G.score[1]) bad('ended level', m, G.score);
  if (G.tm.half !== 2) bad('no second half', m);
  tot.goals[0] += G.score[0]; tot.goals[1] += G.score[1]; tot.wins[G.winner]++; tot.own += G.goals.filter((g) => g.own).length;
  for (const k of ['shots', 'saves', 'tackles']) tot[k] += G.stats[k][0] + G.stats[k][1];
  tot.onT += G.stats.onTarget[0] + G.stats.onTarget[1]; tot.passes += tally.ev.kick || 0;
  for (const k in G.tm.outs) tot.outs[k] = (tot.outs[k] || 0) + G.tm.outs[k];
  tot.maxStep = Math.max(tot.maxStep, tally.maxStep);
  if (V || m < 4) console.log('match', m, G.score.join('-'), 'sudden', !!G.sudden, 'outs', JSON.stringify(G.tm.outs), 'poss', G.stats.poss.map((x) => x.toFixed(0)).join('/'), 'shots', G.stats.shots.join('/'), 'max step', tally.maxStep.toFixed(0) + 'us');
}
console.log(JSON.stringify(tot));
// the game must look like football: goals at both ends, every restart kind used, a sane number of shots
if (tot.goals[0] === 0 || tot.goals[1] === 0) bad('one side never scored', tot.goals);
for (const k of ['throw', 'corner', 'goalkick']) if (!tot.outs[k]) bad('no ' + k + ' in the soak');
if (tot.shots < N * 4) bad('too few shots', tot.shots);

// determinism: the same seed plays the same match
{
  const a = play(1, 777, ['normal', 'hard']), b = play(1, 777, ['normal', 'hard']);
  const sig = (r) => JSON.stringify([r.G.score, r.G.goals, r.G.stats, r.G.t, r.G.ball.x, r.G.ball.y]);
  if (!a || !b || sig(a) !== sig(b)) bad('not deterministic');
}
// a harder CPU should beat an easier one more often than not
{
  let hw = 0; const M = Math.max(6, N);
  for (let m = 0; m < M; m++) { const r = play(m, 9000 + m, m % 2 ? ['hard', 'easy'] : ['easy', 'hard']); if (r && r.G.winner === (m % 2 ? 0 : 1)) hw++; }
  console.log('hard beat easy', hw + '/' + M);
  if (hw < M / 2) bad('difficulty has no effect', hw, M);
}
// the default game is untouched by the team code: no G.tm, one keeper
{
  const G = ISO.Game.create({ home: ISO.PLAYERS[0], away: ISO.PLAYERS[1], seed: 1 });
  if (G.tm || G.keepers.length !== 1) bad('default game has team state');
}
if (fail) { console.log('team-test FAIL', fail); process.exitCode = 1; } else console.log('team-test OK');
