/* ISO FOOTBALL — CPU teammates and opponents for team matches (Game.create({ team })).
   Produces the same input object a human does, one per outfield player; keepers are run by the sim.
   Offline only. Uses G.rand, so a CPU-vs-CPU match is a pure function of its seed. */
(function () {
  'use strict';
  const ISO = (globalThis.ISO = globalThis.ISO || {});
  const C = ISO.C, { FH, GY0, GY1, BOXD } = C;
  const GCY = (GY0 + GY1) / 2;
  const { clamp, hyp, q } = ISO.util;

  // think: seconds between decisions (decisions are rates per second, so thinking faster reacts sooner without rolling the dice more often);
  // tackleP / slideP / skillP / foolP: as in js/ai.js (the 1v1 brain's tuned rates); foolP: how often a stop-and-go makes it overrun
  // passIQ: how well it picks a pass; range: shooting range
  const DIFFS = {
    easy: { minQ: 0.16, think: 0.36, speed: 0.84, tackleP: 0.12, slideP: 0.02, skillP: 0.05, foolP: 0.9, passIQ: 0.3, sprintP: 0.45 },
    normal: { minQ: 0.1, think: 0.22, speed: 0.93, tackleP: 0.16, slideP: 0.02, skillP: 0.05, foolP: 0.55, passIQ: 0.65, sprintP: 0.75 },
    hard: { minQ: 0.05, think: 0.1, speed: 1, tackleP: 0.2, slideP: 0.02, skillP: 0.05, foolP: 0.25, passIQ: 0.9, sprintP: 1 },
  };
  const per = (rate, dt) => 1 - Math.exp(-rate * dt);      // a rate per second -> a chance in a decision interval
  const blank = () => ({ mx: 0, my: 0, sprint: false, jockey: false, shoot: false, finesse: false, chip: false, lob: false, skill: false, j: false, k: false, l: false, pass: false, tackle: false, slide: false, shoulder: false, focus: false });

  function create(diff) { return { D: DIFFS[diff] || DIFFS.normal, t: 0, hold: null, tcd: 0, pcd: 0, plan: null, wasPass: false, wasTackle: false, setT: 0 }; }

  const slotOf = (G, p) => { let i = 0; for (const o of G.players) { if (o === p) return i; if (o.team === p.team) i++; } return 0; };
  // the outfield spot of p in its team's shape, slid up the pitch with the ball (attacking: further up and wider)
  function home(G, p, atk) {
    const T = ISO.Game.TM, L = G.tm.L, f = T.FORM[slotOf(G, p) % T.FORM.length], own = p.team ? L : 0, sg = p.team ? -1 : 1, b = G.ball;
    const adv = clamp((sg * (b.x - own)) / L, 0, 1);
    const fx = f[0] * 0.5 + adv * (atk ? 0.45 : 0.3) - (atk ? 0 : 0.06);
    const wide = atk ? 1.18 : 0.92;      // spread out with the ball, tuck in without it
    return { x: own + sg * clamp(fx, 0.06, 0.93) * L, y: clamp(GCY + (f[1] * FH - GCY) * wide + (b.y - GCY) * 0.25, 40, FH - 40) };
  }
  // the player of team t who gets to the point (x, y) first, roughly (distance over top speed, a player on the floor counts as slower)
  function first(G, t, x, y, skip) {
    let best = null, bt = 1e9;
    for (const p of G.players) {
      if (p.team !== t || p === skip || p.state === 'away') continue;
      const tt = hyp(p.x - x, p.y - y) / p.top + (p.state === 'free' ? 0 : 0.5);
      if (tt < bt) { bt = tt; best = p; }
    }
    return best;
  }
  const nearestOpp = (G, p) => { let best = null, bd = 1e9; for (const o of G.players) { if (o.team === p.team || o.state === 'away') continue; const d = hyp(o.x - p.x, o.y - p.y); if (d < bd) { bd = d; best = o; } } return { o: best, d: bd }; };
  // is the lane from (ax, ay) to (bx, by) free of opponents of team t?
  function laneClear(G, t, ax, ay, bx, by, r) {
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
    for (const o of G.players) {
      if (o.team === t || o.state === 'away') continue;
      const u = clamp(((o.x - ax) * dx + (o.y - ay) * dy) / l2, 0, 1);
      if (u > 0.05 && u < 0.97 && hyp(o.x - ax - dx * u, o.y - ay - dy * u) < r) return false;
    }
    return true;
  }
  // the best teammate to pass to (or null): open, the lane clear, preferring players further up the pitch
  function passChoice(G, p, iq) {
    const sg = p.dir;
    let best = null, bs = -1e9;
    for (const t of G.players) {
      if (t === p || t.team !== p.team || t.state !== 'free') continue;
      const d = hyp(t.x - p.x, t.y - p.y);
      if (d < 70 || d > 560) continue;
      const room = nearestOpp(G, t).d;
      if (!laneClear(G, p.team, p.x, p.y, t.x, t.y, 24)) continue;
      const s = sg * (t.x - p.x) * 0.9 + Math.min(room, 160) * 1.4 - d * 0.15 + (G.rand() - 0.5) * 120 * (1 - iq);
      if (s > bs) { bs = s; best = t; }
    }
    return best ? { t: best, s: bs } : null;
  }
  // Shot quality 0..1 from where p stands: the goal mouth's open angle, the distance (shooting ability stretches it) and outfield players in the way.
  function shotQ(G, p, N) {
    const dx = N.x - p.x, gd = Math.abs(dx);
    if (dx * N.s <= 0) return 0;
    const open = Math.abs(Math.atan2(GY1 - p.y, gd) - Math.atan2(GY0 - p.y, gd));
    let qv = clamp(open / 0.55, 0, 1) * clamp(1.25 - gd / (330 + 140 * q(p.a.sho) + 60 * q(p.a.lng)), 0, 1);
    for (const o of G.players) {
      if (o.team === p.team || o.state === 'away') continue;
      const u = clamp(((o.x - p.x) * dx + (o.y - p.y) * (GCY - p.y)) / (dx * dx + (GCY - p.y) * (GCY - p.y)), 0, 1);
      if (u > 0.03 && hyp(o.x - p.x - dx * u, o.y - p.y - (GCY - p.y) * u) < 24) qv *= 0.45;
    }
    return qv;
  }
  function steer(out, p, tx, ty, stop) {
    const dx = tx - p.x, dy = ty - p.y, d = hyp(dx, dy);
    if (d > (stop || 8)) { out.mx = dx / d; out.my = dy / d; }
    return d;
  }

  // tap keys (pass, tackle, slide) are edges in the sim: never held two steps running, so a press always registers
  const TAPS = ['pass', 'tackle', 'slide', 'j', 'k', 'l'];
  function update(G, p, br, dt) {
    const out = decide(G, p, br, dt), last = br.last || (br.last = {}), D = br.D;
    for (const k of TAPS) { if (out[k] && last[k]) out[k] = false; last[k] = out[k]; }
    // legs: a weaker CPU decides to sprint less often (the decision sticks for a while) and jogs slower when it does not
    if ((br.sprT -= dt) <= 0 || br.sprT === undefined) { br.sprT = 0.6; br.spr = G.rand() < D.sprintP; }
    if (!br.spr && !br.hold) out.sprint = false;
    if (!out.sprint && D.speed < 1) { out.mx *= D.speed; out.my *= D.speed; }
    return out;
  }
  function decide(G, p, br, dt) {
    const out = blank(), b = G.ball, D = br.D, N = ISO.Game.net(G, p.team), own = ISO.Game.net(G, 1 - p.team);
    br.t -= dt; br.tcd = Math.max(0, br.tcd - dt); br.pcd = Math.max(0, br.pcd - dt);
    if (G.phase !== 'play' || p.state !== 'free') { br.hold = null; return out; }
    // a shot already wound up: keep holding the key toward the goal until the planned power, then let go
    if (br.hold) {
      if (b.owner !== p) br.hold = null;
      else {
        br.hold.t += dt;
        out.mx = N.s; out.my = br.hold.my;
        if (br.hold.t < br.hold.dur) { out[br.hold.key] = true; return out; }
        br.hold = null; return out;
      }
    }
    const press = (key) => { out[key] = true; };
    const mine = b.owner && b.owner.team === p.team, theirs = b.owner && b.owner.team !== p.team;
    const set = G.tm.set;

    if (b.owner === p) {
      const gd = hyp(N.x - p.x, GCY - p.y), no = nearestOpp(G, p);
      if (set && set.p === p) {      // a set piece: look up, then play it
        br.setT += dt;
        if (br.setT > 0.5 + (1 - D.passIQ) * 0.8) {
          const c = passChoice(G, p, D.passIQ);
          const tx = c ? c.t.x : p.x + p.dir * 200, ty = c ? c.t.y : GCY;
          steer(out, p, tx, ty, 0); press('pass'); br.setT = 0;
        }
        return out;
      }
      br.setT = 0;
      const sq = shotQ(G, p, N), need = D.minQ * (no.d < 40 ? 0.7 : 1);
      if (sq > need && Math.cos(p.face) * N.s > 0.2) {      // a chance good enough for this CPU: wind it up
        const far = (GCY - p.y) * 0.6 > 0 ? 1 : -1;
        br.hold = { key: gd > 260 && q(p.a.sho) > 0.6 && G.rand() < 0.3 ? 'chip' : G.rand() < 0.35 ? 'finesse' : 'shoot', t: 0, dur: clamp(0.16 + gd / 1400 + (G.rand() - 0.5) * 0.08, 0.14, 0.4), my: far * 0.5 };
        out.mx = N.s; out[br.hold.key] = true; return out;
      }
      if (br.t <= 0) {
        br.t = D.think;
        const c = br.pcd <= 0 ? passChoice(G, p, D.passIQ) : null;
        const fwd = c && p.dir * (c.t.x - p.x) > 60;
        if (c && ((no.d < 60 && G.rand() < per(1.5 + 3 * D.passIQ, D.think)) || (fwd && c.s > 150 && G.rand() < per(0.6 + 1.6 * D.passIQ, D.think)) || (gd > 500 && G.rand() < per(0.5, D.think)))) {
          br.plan = { pass: c.t }; br.pcd = 0.6;
        } else br.plan = { dribble: true, side: no.o && Math.abs(no.o.y - p.y) < 40 ? (p.y > GCY ? -1 : 1) * (G.rand() < 0.7 ? 1 : -1) : 0 };
      }
      if (br.plan && br.plan.pass) {
        const t = br.plan.pass; steer(out, p, t.x + t.vx * 0.3, t.y + t.vy * 0.3, 0); press('pass'); br.plan = null; return out;
      }
      // a defender squared up in front: try to beat them with a move
      if (no.o && no.d < 75 && p.dir * (no.o.x - p.x) > 0 && p.skillCd <= 0 && G.rand() < D.skillP * dt * 4) {
        const k = ['j', 'k', 'l'][(G.rand() * 3) | 0]; press(k);
        out.mx = p.dir * 0.4; out.my = (no.o.y > p.y ? -1 : 1) * 0.8;
        return out;
      }
      // dribble: at the goal, round the nearest defender
      let tx = N.x, ty = GCY;
      if (no.o && no.d < 120 && p.dir * (no.o.x - p.x) > 0) ty = p.y + (br.plan && br.plan.side ? br.plan.side : (p.y > no.o.y ? 1 : -1)) * 120;
      steer(out, p, tx, clamp(ty, 60, FH - 60), 0);
      out.sprint = no.d > 70;
      return out;
    }

    if (mine || (b.holder && b.holder.team === p.team)) {      // a teammate has it: get into space
      const h = home(G, p, true);
      const car = b.owner || b.holder;
      if (slotOf(G, p) === 3 || (car && hyp(car.x - p.x, car.y - p.y) < 80)) {      // the striker makes runs in behind; anyone crowding the carrier moves away
        h.x = clamp(car.x + p.dir * 220, 40, G.tm.L - 40); if (Math.abs(N.x - h.x) < BOXD * 0.6) h.x = N.x - N.s * BOXD * 0.6;
      }
      const d = steer(out, p, h.x, h.y, 14);
      out.sprint = d > 160;
      return out;
    }

    // defending, or a loose ball
    const lx = b.owner ? b.owner.x : b.x + b.vx * 0.25, ly = b.owner ? b.owner.y : b.y + b.vy * 0.25;
    const chaser = first(G, p.team, lx, ly);
    if (p === chaser && !b.holder) {
      if (theirs) {      // press the carrier from the goal side and tackle when in reach
        const o = b.owner, gdx = own.x - b.x, gdy = GCY - b.y, gd = hyp(gdx, gdy) || 1, dB = hyp(b.x - p.x, b.y - p.y);
        if (br.fool) { br.fool.t -= dt; out.mx = br.fool.x; out.my = br.fool.y; if (br.fool.t <= 0) br.fool = null; return out; }      // sold by a stop: running past
        if (o.stopT > 0 && dB < 125 && !br.fooled) { br.fooled = true; if (G.rand() < D.foolP * 0.6) { const l = hyp(o.x - p.x, o.y - p.y) || 1; br.fool = { t: 0.2, x: (o.x - p.x) / l, y: (o.y - p.y) / l }; } }
        if (o.stopT <= 0) br.fooled = false;
        const goalSide = (p.x - b.x) * -own.s > -6;      // between the ball and our goal
        const gap = goalSide ? (dB < 150 ? 22 : 50) : 95;
        const d = steer(out, p, b.x + (gdx / gd) * gap + b.vx * 0.12, b.y + (gdy / gd) * gap + b.vy * 0.12, 0);
        out.sprint = p.stam > 15 && (d > 80 || !goalSide);
        if (goalSide && dB < 95 && dB > 30 && d < 40) { out.jockey = true; out.sprint = false; }
        if (br.tcd <= 0 && o.state !== 'skill') {
          if (dB < 33 && G.rand() < Math.min(0.9, D.tackleP) * dt * 8) { br.tcd = 0.7 + G.rand() * 0.5; out.jockey = out.sprint = false; steer(out, p, b.x, b.y, 0); press('tackle'); }
          else if (!goalSide && dB < 78 && dB > 36 && hyp(p.vx, p.vy) > p.jog && p.stam > 20 && G.rand() < Math.min(0.25, D.slideP) * dt * 5) { br.tcd = 1.6; out.sprint = true; steer(out, p, b.x + b.vx * 0.2, b.y + b.vy * 0.2, 0); press('slide'); }
        }
        return out;
      }
      steer(out, p, lx, ly, 0); out.sprint = hyp(lx - p.x, ly - p.y) > 50;      // a loose ball: go and get it
      return out;
    }
    // second man covers between the ball and the goal, the rest hold the shape and mark the nearest danger
    const cover = first(G, p.team, lx, ly, chaser) === p;
    let h = home(G, p, false);
    if (cover) { const gx = own.x - lx, gy = GCY - ly, gl = hyp(gx, gy) || 1; h = { x: lx + (gx / gl) * 130, y: ly + (gy / gl) * 130 }; }
    else {
      let mk = null, md = 150;
      for (const o of G.players) if (o.team !== p.team && o !== b.owner) { const d = hyp(o.x - h.x, o.y - h.y); if (d < md) { md = d; mk = o; } }
      if (mk) { const gx = own.x - mk.x, gy = GCY - mk.y, gl = hyp(gx, gy) || 1; h = { x: mk.x + (gx / gl) * 30, y: mk.y + (gy / gl) * 30 }; }
    }
    const d = steer(out, p, h.x, h.y, 10);
    out.sprint = d > 140;
    return out;
  }

  ISO.TeamAI = { DIFFS, create, update, home };
})();
