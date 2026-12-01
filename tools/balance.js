/* Headless balance check: bots play the real simulation and report how far they get.

   Two play styles, to bracket what a human does:
     line  never mazes: guns go next to the route, the route stays (nearly) straight
     maze  builds a serpentine of full-height wall columns from the gate side, guns set into the walls

   Usage: node tools/balance.js [runs] [v|-] [line|maze|both] [board]
   board is e.g. 34x17 for a wide screen or 14x23v for an upright phone (default 28x20).              */
'use strict';
globalThis.WL = {};
require('../js/data.js');
require('../js/sim.js');
const W = globalThis.WL;
const TILE = W.TILE;

// rough "how many targets does one shot really hit" factors used by the bots' value estimate
const MULT = { rattler: 1, boomer: 2.3, tar: 0, venom: 2.2, longshot: 1.15, scorcher: 2.6, lobber: 4, arc: 0.75 };
const GUNS = W.TOWER_ORDER.filter((t) => t !== 'wall' && t !== 'tar');
const ZERO = [0, 0, 0, 0, 0];

function est(type, lv) {
  const d = W.TOWERS[type];
  const st = W.calcStats({ type, lv });
  let v = st.dmg * st.rate * MULT[type];
  if (type === 'venom') v = st.dmg * Math.min(1, st.rate * 5 * 0.5) * MULT.venom;
  if (d.splash) v *= Math.pow(st.splash / d.splash, 1.2);
  if (d.cone) v *= st.cone / d.cone;
  if (d.chains) v *= (1 - Math.pow(0.8, st.chains + 1)) / 0.2;
  return v * Math.pow(st.range / d.range, 0.8);
}
function samples(s) {
  const r = s.nav.route, out = [], P = {};
  for (let d = 30; d < r.len - 20; d += 20) { W.pathPos(r, d, P); out.push({ x: P.x, y: P.y }); }
  return out;
}
function coverage(smp, cx, cy, type) {
  const d = W.TOWERS[type], x = (cx + 0.5) * TILE, y = (cy + 0.5) * TILE, r2 = d.range * d.range, m2 = (d.minRange || 0) ** 2;
  let n = 0;
  for (const p of smp) { const d2 = (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y); if (d2 <= r2 && d2 >= m2) n++; }
  return n;
}
function nearest(smp, cx, cy) {
  const x = (cx + 0.5) * TILE, y = (cy + 0.5) * TILE;
  let b = Infinity;
  for (const p of smp) { const d2 = (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y); if (d2 < b) b = d2; }
  return Math.sqrt(b);
}

function run(seed, style, verbose) {
  const s = W.newGame(seed, BOARD);
  s.noFx = true;
  let smp = samples(s), leakedLast = false;

  // ---- maze plan: wall columns every third tile, gaps alternating top / bottom
  const plan = [];
  if (style === 'maze') {
    // walls run across the direction of travel: columns on a normal board, rows on an upright one
    const vert = s.map.vert, across = vert ? W.COLS : W.ROWS, end = (vert ? s.map.depot.cy : s.map.depot.cx) - 5;
    for (let k = 0, at = 4; at <= end; k++, at += 3) {
      const cells = [];
      for (let t = 0; t < across; t++) if (k % 2 === 0 ? t >= 2 : t < across - 2) cells.push(vert ? { cx: t, cy: at, dead: false } : { cx: at, cy: t, dead: false });
      plan.push(cells);
    }
  }
  const openCells = (col) => col.filter((c) => !c.dead && s.map.grid[c.cy * W.COLS + c.cx] === 0 && !W.towerAt(s, c.cx, c.cy));
  const activeCol = () => plan.find((col) => openCells(col).length > 0);

  // ---- where the next gun of a given type would go
  function spot(type) {
    let cand;
    const col = style === 'maze' ? activeCol() : null;
    if (col) cand = openCells(col);
    else {
      cand = [];
      for (let cy = 0; cy < W.ROWS; cy++) for (let cx = 0; cx < W.COLS; cx++) {
        if (s.map.grid[cy * W.COLS + cx] !== 0 || W.towerAt(s, cx, cy)) continue;
        if (nearest(smp, cx, cy) < 30) continue; // never on the route itself: this style does not maze
        cand.push({ cx, cy });
      }
    }
    let best = null, bv = -1;
    for (const c of cand) {
      const v = coverage(smp, c.cx, c.cy, type) + Math.random() * 0.3;
      if (v > bv && W.canPlace(s, c.cx, c.cy)) { bv = v; best = c; }
    }
    return best && { cx: best.cx, cy: best.cy, v: bv };
  }
  function buildWalls(budget) {
    let spent = 0;
    for (let guard = 0; guard < 400; guard++) {
      const col = activeCol();
      if (!col) return;
      const cost = W.towerCost(s, 'wall');
      if (cost > budget - spent || cost > s.money) return;
      // block wherever the raiders currently squeeze past this column
      const open = openCells(col).sort((a, b) => nearest(smp, a.cx, a.cy) - nearest(smp, b.cx, b.cy));
      let done = false;
      for (const c of open) {
        if (W.buyTower(s, 'wall', c.cx, c.cy)) { spent += cost; smp = samples(s); done = true; break; }
        c.dead = true; // would seal the field (or a rock makes it pointless): leave it open
      }
      if (!done) continue;
    }
  }

  function spend() {
    for (const tw of s.towers) if (tw.kos > (tw.seen || 0) && W.upgrade(s, tw, 3)) tw.seen = tw.kos;
    const gunCount = () => s.towers.filter((t) => t.type !== 'wall').length;
    if (style === 'maze' && gunCount() >= 4) buildWalls(s.money * 0.25); // guns first: a maze with nothing shooting into it is just a longer walk
    for (let guard = 0; guard < 600; guard++) {
      const guns = s.towers.filter((t) => t.type !== 'wall');
      const tars = guns.filter((t) => t.type === 'tar').length;
      if (guns.length >= 4 && tars < Math.floor(guns.length / 6)) {
        const sp = spot('tar');
        if (sp && W.buyTower(s, 'tar', sp.cx, sp.cy)) { smp = samples(s); continue; }
      }
      let best = null;
      const consider = (gain, cost, act) => {
        if (cost > s.money * (leakedLast ? 1 : 1.5)) return;
        const v = gain / cost;
        if (!best || v > best.v) best = { v, cost, act };
      };
      for (const type of GUNS) {
        const cost = W.towerCost(s, type);
        if (cost > s.money * 1.5) continue;
        const sp = spot(type);
        if (!sp) continue;
        consider(est(type, ZERO) * Math.min(3, sp.v / 13), cost, () => {
          const t = W.buyTower(s, type, sp.cx, sp.cy);
          if (t && type === 'longshot') t.mode = 2;
          smp = samples(s);
        });
      }
      for (const tw of guns) {
        if (tw.type === 'tar') continue;
        const base = est(tw.type, tw.lv), cov = Math.min(3, coverage(smp, tw.cx, tw.cy, tw.type) / 13);
        for (const tr of [0, 1, 2, 4]) {
          if (!W.hasTrack(tw.type, tr)) continue;
          const lv = tw.lv.slice(); lv[tr]++;
          consider((est(tw.type, lv) - base) * cov, W.upCost(tw, tr), () => W.upgrade(s, tw, tr));
        }
      }
      if (!best || best.cost > s.money) break; // nothing worth it, or saving up for the best option
      best.act();
    }
    if (style === 'maze' && gunCount() >= 3) buildWalls(s.money * 0.6);
  }

  const log = [], leaks = {};
  while (s.phase !== 'over' && s.wave <= 400) {
    smp = samples(s);
    spend();
    const b0 = s.barrels, w = s.wave;
    W.startWave(s);
    let guard = 0;
    while (s.phase === 'wave' && guard++ < 30 * 1800) W.step(s, 1 / 30);
    if (s.phase === 'wave') { console.log('  !! wave', w, 'did not finish: enemies', s.enemies.length, 'drops', s.drops.length); break; }
    leakedLast = s.barrels < b0;
    for (const e of s.ev) if (e.k === 'steal') leaks[e.type] = (leaks[e.type] || 0) + 1;
    s.ev.length = 0;
    if (verbose && (w % 5 === 0 || s.phase === 'over')) {
      const guns = s.towers.filter((t) => t.type !== 'wall');
      const lv = guns.reduce((a, t) => a + t.lv.reduce((x, y) => x + y, 0), 0);
      log.push(`  wave ${String(w).padStart(3)}  fuel ${String(s.barrels).padStart(2)}  guns ${String(guns.length).padStart(3)}  walls ${String(s.towers.length - guns.length).padStart(3)}  lvls ${String(lv).padStart(4)}  route ${W.routeTiles(s).toFixed(0).padStart(3)}  t ${(s.time / 60).toFixed(1)}min`);
    }
  }
  if (verbose) {
    const mix = {};
    for (const t of s.towers) mix[t.type] = (mix[t.type] || 0) + 1;
    console.log(log.join('\n'));
    console.log('  mix', JSON.stringify(mix), 'leaks', JSON.stringify(leaks), 'KOs', s.towers.reduce((a, t) => a + t.kos, 0), 'earned', Math.round(s.stats.earned));
  }
  return { wave: s.wave, min: s.time / 60, route: W.routeTiles(s) };
}

const runs = Number(process.argv[2]) || 4;
const verbose = process.argv[3] === 'v';
const which = process.argv[4] || 'both';
const bm = /^(\d+)x(\d+)(v?)$/.exec(process.argv[5] || '');
const BOARD = bm ? { cols: +bm[1], rows: +bm[2], vert: bm[3] === 'v' } : {};
for (const style of ['line', 'maze']) {
  if (which !== 'both' && which !== style) continue;
  const res = [];
  for (let i = 0; i < runs; i++) {
    const seed = 1000 + i * 7919;
    const r = run(seed, style, verbose);
    res.push(r);
    console.log(`${style} seed ${seed}: lost on wave ${r.wave} after ${r.min.toFixed(1)} game-minutes, route ${r.route.toFixed(0)} tiles`);
  }
  console.log(`${style}: avg wave ${(res.reduce((a, r) => a + r.wave, 0) / res.length).toFixed(1)}, avg ${(res.reduce((a, r) => a + r.min, 0) / res.length).toFixed(0)} game-minutes`);
}
