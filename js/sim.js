/* Last Barrel — simulation core. No DOM in here, so it also runs headless (see tools/balance.js).

   There is no road. Raiders walk the shortest open route from their gate to the depot door, and everything
   the player bolts down (towers, walls) is an obstacle they have to walk around. The route is recomputed
   whenever the layout changes; a placement that would seal the depot off is refused.                      */
(function () {
  'use strict';
  const W = globalThis.WL;
  const { TILE, TOWERS, ENEMIES, TOWER_ORDER, ENEMY_ORDER, TRACKS } = W;
  // The board is cut to the player's window when a run starts (see boardFor), so its size is a variable.
  // Only one run is live at a time; everything below reads these three.
  const DEF_COLS = W.COLS, DEF_ROWS = W.ROWS;
  let COLS = DEF_COLS, ROWS = DEF_ROWS, N = COLS * ROWS;
  W.setBoard = function (cols, rows) {
    W.COLS = COLS = cols; W.ROWS = ROWS = rows; N = cols * rows;
    W.WORLD_W = cols * TILE; W.WORLD_H = rows * TILE;
  };
  const FAT = 12; // half-width of the lane a raider needs to walk a straight line without clipping a corner

  function mulberry32(a) {
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  W.rng = mulberry32;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  /* ------------------------------------------------------------ scaling */
  // Enemy toughness: gentle polynomial early, compounding from wave 25 on, so every run ends eventually.
  // Tuned on the 28 x 20 field so that a defence along the straight opening route runs out around wave 35:
  // going further takes a maze.
  W.hpMul = (n) => (1 + 0.12 * (n - 1) + 0.018 * (n - 1) * (n - 1)) * Math.pow(1.025, Math.max(0, n - 25));
  W.bountyMul = (n) => 1 + 0.06 * (n - 1);
  W.shotMul = (n) => 1 + 0.1 * (n - 1) + 0.004 * (n - 1) * (n - 1); // damage of enemy projectiles
  W.speedMul = (n) => 1 + Math.min(0.3, 0.005 * (n - 1));
  W.waveBudget = (n) => Math.min(150, 9 + 3.2 * n + 0.06 * n * n);

  /* ---------------------------------------------------------------- map */
  const centerX = (i) => ((i % COLS) + 0.5) * TILE;
  const centerY = (i) => (((i / COLS) | 0) + 0.5) * TILE;
  const cellAt = (x, y) => clamp(Math.floor(y / TILE), 0, ROWS - 1) * COLS + clamp(Math.floor(x / TILE), 0, COLS - 1);
  W.cellAt = cellAt;
  const inside = (e) => e.x >= 0 && e.y >= 0; // false while a raider is still out beyond the gate

  // 4-way flood fill. (Diagonal steps never squeeze between two blocked corners, so 4-way reachability is exact.)
  function flood(block, start, cols, n) {
    cols = cols || COLS; n = n || N;
    const seen = new Uint8Array(n), q = [start];
    seen[start] = 1;
    for (let h = 0; h < q.length; h++) {
      const c = q[h], cx = c % cols;
      if (cx > 0 && !seen[c - 1] && !block[c - 1]) { seen[c - 1] = 1; q.push(c - 1); }
      if (cx < cols - 1 && !seen[c + 1] && !block[c + 1]) { seen[c + 1] = 1; q.push(c + 1); }
      if (c >= cols && !seen[c - cols] && !block[c - cols]) { seen[c - cols] = 1; q.push(c - cols); }
      if (c < n - cols && !seen[c + cols] && !block[c + cols]) { seen[c + cols] = 1; q.push(c + cols); }
    }
    return seen;
  }

  // Board to suit a play area of w x h CSS pixels: the same shape as the area, so it fills it, with tiles
  // of roughly 30px or more. Tall areas (phones held upright) get a vertical board: gate on top, depot below.
  W.boardFor = function (w, h) {
    w = Math.max(200, w || 1120); h = Math.max(200, h || 800);
    const vert = h > w * 1.15, ar = clamp(w / h, 0.4, 2.6);
    const cells = clamp((w * h) / 900, 320, 560);
    const minC = vert ? 12 : 18, minR = vert ? 18 : 12, r0 = Math.sqrt(cells / ar);
    let best = null; // of the grids near the target size, take the one that leaves the least of the area unused
    for (let rows = Math.floor(r0) - 1; rows <= Math.ceil(r0) + 1; rows++) {
      for (const cols of [Math.floor(rows * ar), Math.ceil(rows * ar)]) {
        if (cols < minC || rows < minR || cols > 44 || rows > 44) continue;
        const t = Math.min(w / cols, h / rows);
        const waste = 1 - (cols * rows * t * t) / (w * h) + (Math.abs(cols * rows - cells) / cells) * 0.15;
        if (!best || waste < best.waste) best = { cols, rows, waste };
      }
    }
    if (!best) best = { cols: clamp(Math.round(r0 * ar), minC, 44), rows: clamp(Math.round(r0), minR, 44) };
    return { cols: best.cols, rows: best.rows, vert };
  };

  // Maps are generated in a canonical frame: gate on the left edge, depot near the right edge, LC tiles
  // long and SC tiles across. A vertical board is the same thing transposed (gate on top, depot at the bottom).
  W.genMap = function (seed, vert) {
    const LC = vert ? ROWS : COLS, SC = vert ? COLS : ROWS, M = LC * SC;
    const r = mulberry32(Math.imul(seed | 0, 0x9e3779b1) ^ 0x5bd1e995);
    const ri = (n) => Math.floor(r() * n);
    const grid = new Uint8Array(M); // 0 open sand, 2 natural obstacle, 3 depot / gate posts, 4 kept clear (gate, depot doorstep)
    const gy = 5 + ri(SC - 10);
    const dx = LC - 4, dy = 4 + ri(SC - 8);
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) grid[(dy + j) * LC + dx + i] = 3;
    const gate = gy * LC, goal = dy * LC + dx - 2;
    grid[gate] = 4; grid[goal] = 4;
    grid[gate - LC] = 3; grid[gate + LC] = 3; // the gate posts

    // Starter walls (newGame() places them as ordinary walls the player owns): a screen in front of the
    // depot door, capped on one side and with an outer wall on the other, so raiders have to walk a corridor
    // round the depot to reach the door. It shows what walls are for before the first wave.
    const side = dy < SC / 2 ? 1 : -1; // wrap round whichever side has more room
    let starter = [];
    for (let j = -2; j <= 2; j++) starter.push([dx - 3, dy + j]);
    starter.push([dx - 2, dy - 2 * side]);
    for (let i = -3; i <= 1; i++) starter.push([dx + i, dy + 3 * side]);

    const reserved = (cx, cy) => (cx <= 3 && Math.abs(cy - gy) <= 2) || (cx >= dx - 4 && Math.abs(cy - dy) <= 4);
    const open = () => { // can raiders still get from the gate to the depot door, starter walls included?
      const b = new Uint8Array(M);
      for (let i = 0; i < M; i++) if (grid[i] === 2 || grid[i] === 3) b[i] = 1;
      for (const [cx, cy] of starter) b[cy * LC + cx] = 1;
      return flood(b, goal, LC, M)[gate] === 1;
    };

    // Big landmarks: a rusting ship, cliffs, wrecked trucks, boulder piles. They block raiders and building
    // alike, so they are free walls for whoever plans a maze around them. Kept apart from each other so there
    // is always a gap to walk (or plug) between two of them.
    const features = [], big = new Uint8Array(M);
    const fits = (cells) => {
      for (const [cx, cy] of cells) {
        if (cx < 0 || cy < 0 || cx >= LC || cy >= SC || grid[cy * LC + cx] !== 0 || reserved(cx, cy)) return false;
        for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
          const nx = cx + i, ny = cy + j;
          if (nx >= 0 && ny >= 0 && nx < LC && ny < SC && big[ny * LC + nx]) return false;
        }
      }
      return cells.length > 0;
    };
    const place = (k, make) => {
      for (let a = 0; a < 40; a++) {
        const f = make();
        if (!fits(f.cells)) continue;
        for (const [cx, cy] of f.cells) grid[cy * LC + cx] = 2;
        if (!open()) { for (const [cx, cy] of f.cells) grid[cy * LC + cx] = 0; continue; }
        for (const [cx, cy] of f.cells) big[cy * LC + cx] = 1;
        f.k = k; f.s = r();
        features.push(f);
        return;
      }
    };
    const box = (x0, y0, w, h) => { const c = []; for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) c.push([x0 + i, y0 + j]); return c; };
    const STEP = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    const scale = M / (DEF_COLS * DEF_ROWS), count = (n) => Math.max(1, Math.round(n * scale)); // fewer landmarks on a small board
    place('ship', () => {
      const horiz = r() < 0.55, len = 5 + ri(2), w = horiz ? len : 2, h = horiz ? 2 : len;
      return { cells: box(ri(LC - w + 1), ri(SC - h + 1), w, h), horiz, flip: r() < 0.5 };
    });
    for (let n = count(2); n > 0; n--) place('cliff', () => { // a ridge: a wandering line of 5-8 tiles, thicker in places
      const len = 5 + ri(4), cells = [], seen = new Set();
      const add = (cx, cy) => { const key = cx + ',' + cy; if (!seen.has(key)) { seen.add(key); cells.push([cx, cy]); } };
      let x = ri(LC), y = ri(SC), d = ri(4);
      for (let i = 0; i < len; i++) {
        add(x, y);
        if (r() < 0.3) { const s2 = STEP[(d + 1) % 4]; add(x + s2[0], y + s2[1]); }
        if (r() < 0.25) d = (d + (r() < 0.5 ? 1 : 3)) % 4;
        x += STEP[d][0]; y += STEP[d][1];
      }
      return { cells };
    });
    for (let n = count(2); n > 0; n--) place('truck', () => {
      const horiz = r() < 0.5;
      return { cells: horiz ? box(ri(LC - 2), ri(SC), 3, 1) : box(ri(LC), ri(SC - 2), 1, 3), horiz, flip: r() < 0.5 };
    });
    for (let n = count(3); n > 0; n--) place('boulders', () => {
      const cells = box(ri(LC - 1), ri(SC - 1), 2, 2);
      if (r() < 0.5) cells.splice(ri(4), 1); // an L of three instead of a square of four
      return { cells };
    });

    // Small stuff: single rocks, cacti, tyres, bones (they block one tile each) and harmless dry shrubs.
    const decor = [];
    const kinds = ['rock', 'rock', 'cactus', 'wreck', 'tires', 'bones', 'rock', 'cactus'];
    for (let i = 0; i < M; i++) {
      if (grid[i]) continue;
      const cx = i % LC, cy = (i / LC) | 0;
      const v = r(), k = kinds[(r() * kinds.length) | 0], sd = r(), ox = r(), oy = r();
      if (v < 0.03 && !reserved(cx, cy)) {
        grid[i] = 2;
        if (open()) { decor.push({ k, cx, cy, s: sd }); continue; }
        grid[i] = 0; // would have sealed the field: leave that tile open
      }
      if (v < 0.19) decor.push({ k: 'shrub', cx, cy, s: sd, ox, oy });
    }

    // canonical frame -> the real board
    const T = (cx, cy) => (vert ? [cy, cx] : [cx, cy]);
    const idx = (cx, cy) => { const t = T(cx, cy); return t[1] * COLS + t[0]; };
    const px = (x, y) => (vert ? { x: y, y: x } : { x, y });
    const out = new Uint8Array(N);
    for (let cy = 0; cy < SC; cy++) for (let cx = 0; cx < LC; cx++) out[idx(cx, cy)] = grid[cy * LC + cx];
    for (const d of decor) {
      const t = T(d.cx, d.cy); d.cx = t[0]; d.cy = t[1];
      if (vert && d.ox !== undefined) { const o = d.ox; d.ox = d.oy; d.oy = o; }
    }
    for (const f of features) {
      f.cells = f.cells.map((c) => T(c[0], c[1]));
      if (vert && f.horiz !== undefined) f.horiz = !f.horiz;
    }
    starter = starter.map((c) => T(c[0], c[1]));
    const dc = T(dx, dy), depot = px((dx + 0.5) * TILE, (dy + 0.5) * TILE);
    return {
      seed, vert: !!vert, grid: out, decor, features, starter, gateIdx: idx(0, gy), goalIdx: idx(dx - 2, dy),
      spawn: px(-24, (gy + 0.5) * TILE),               // where raiders appear, just off the board
      out: px(-1, 0),                                   // unit vector pointing out through the gate
      door: px((dx + 0.5) * TILE - 46, (dy + 0.5) * TILE), // just inside the depot door
      depot: { x: depot.x, y: depot.y, cx: dc[0], cy: dc[1] },
    };
  };

  // Position + unit tangent at distance d along a polyline {pts, cum}.
  W.pathPos = function (route, d, out) {
    const cum = route.cum, pts = route.pts;
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (cum[m] <= d) lo = m; else hi = m;
    }
    const a = pts[lo], b = pts[lo + 1], L = cum[lo + 1] - cum[lo], t = (d - cum[lo]) / L;
    out.x = a.x + (b.x - a.x) * t;
    out.y = a.y + (b.y - a.y) * t;
    out.ax = (b.x - a.x) / L;
    out.ay = (b.y - a.y) / L;
    return out;
  };

  /* --------------------------------------------------------- navigation */
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

  // 1 = cannot be walked through: rocks, the depot itself, anything the player built, wreckage of a sold piece.
  function blockMap(s, extra) {
    const b = new Uint8Array(N), g = s.map.grid;
    for (let i = 0; i < N; i++) if (g[i] === 2 || g[i] === 3) b[i] = 1;
    for (const t of s.towers) b[t.cy * COLS + t.cx] = 1;
    for (const i of s.rubble) b[i] = 1;
    if (extra >= 0) b[extra] = 1;
    return b;
  }
  // Walking distance (in tiles) from every open cell to `goal`; diagonal steps cost sqrt(2) and may not cut corners.
  function distField(block, goal) {
    const dist = new Float64Array(N).fill(Infinity), inQ = new Uint8Array(N), q = [goal];
    dist[goal] = 0;
    for (let h = 0; h < q.length; h++) {
      const c = q[h], cx = c % COLS, cy = (c / COLS) | 0, d0 = dist[c];
      inQ[c] = 0;
      for (let k = 0; k < 8; k++) {
        const nx = cx + DIRS[k][0], ny = cy + DIRS[k][1];
        if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
        const ni = ny * COLS + nx;
        if (block[ni]) continue;
        if (k > 3 && (block[cy * COLS + nx] || block[ny * COLS + cx])) continue;
        const nd = d0 + (k > 3 ? Math.SQRT2 : 1);
        if (nd < dist[ni] - 1e-9) { dist[ni] = nd; if (!inQ[ni]) { inQ[ni] = 1; q.push(ni); } }
      }
    }
    return dist;
  }
  // The neighbouring cell that lies on a shortest way to the goal, or -1.
  function nextCell(block, field, c) {
    const cx = c % COLS, cy = (c / COLS) | 0, here = field[c];
    let best = -1, bv = Infinity, bf = Infinity;
    for (let k = 0; k < 8; k++) {
      const nx = cx + DIRS[k][0], ny = cy + DIRS[k][1];
      if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
      const ni = ny * COLS + nx, f = field[ni];
      if (block[ni] || !(f < here)) continue;
      if (here !== Infinity && k > 3 && (block[cy * COLS + nx] || block[ny * COLS + cx])) continue;
      const v = f + (k > 3 ? Math.SQRT2 : 1);
      if (v < bv - 1e-9 || (v < bv + 1e-9 && f < bf)) { best = ni; bv = v; bf = f; }
    }
    return best;
  }
  function open(block, x, y) {
    const cx = Math.floor(x / TILE), cy = Math.floor(y / TILE);
    return cx >= 0 && cy >= 0 && cx < COLS && cy < ROWS && !block[cy * COLS + cx];
  }
  // Can something FAT pixels wide walk the straight line from (x0,y0) to (x1,y1)?
  function los(block, x0, y0, x1, y1) {
    const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy);
    if (L < 1) return true;
    const n = Math.ceil(L / 9), px = (-dy / L) * FAT, py = (dx / L) * FAT;
    for (let i = 0; i <= n; i++) {
      const x = x0 + (dx * i) / n, y = y0 + (dy * i) / n;
      if (!open(block, x, y) || !open(block, x + px, y + py) || !open(block, x - px, y - py)) return false;
    }
    return true;
  }
  // Choose where `e` walks next: the furthest cell along its shortest route that it can reach in a straight line.
  // That turns the grid route into natural any-angle movement (dead straight across open sand).
  function pick(nav, map, e) {
    e.tv = nav.v;
    if (e.exit) { e.wc = -1; e.wx = map.spawn.x + map.out.x * 12; e.wy = map.spawn.y + map.out.y * 12; return; }
    if (!inside(e)) { // still outside the gate
      if (e.back) { e.exit = true; pick(nav, map, e); return; }
      e.wc = map.gateIdx; e.wx = centerX(e.wc); e.wy = centerY(e.wc);
      return;
    }
    const field = e.back ? nav.gate : nav.depot, block = nav.block, c = cellAt(e.x, e.y);
    if (field[c] === 0) { e.wc = c; e.wx = centerX(c); e.wy = centerY(c); return; }
    let cur = nextCell(block, field, c);
    if (cur < 0) { e.wc = c; e.wx = e.x; e.wy = e.y; return; } // boxed in: cannot happen through normal play
    let best = cur;
    for (let i = 0; i < 120 && field[cur] > 0; i++) {
      const nx = nextCell(block, field, cur);
      if (nx < 0) break;
      const j = field[nx] === 0 ? 0 : 1; // the last cell is hit dead centre, the others with a little personal drift
      if (!los(block, e.x, e.y, centerX(nx) + e.jx * j, centerY(nx) + e.jy * j)) break;
      best = cur = nx;
    }
    const j = field[best] === 0 ? 0 : 1;
    e.wc = best; e.wx = centerX(best) + e.jx * j; e.wy = centerY(best) + e.jy * j;
  }
  // The highlighted route: what a raider stepping through the gate right now would walk.
  function traceRoute(map, nav) {
    const g = { x: centerX(map.gateIdx), y: centerY(map.gateIdx), jx: 0, jy: 0, back: false, exit: false, tv: -1, wc: -1, wx: 0, wy: 0 };
    const pts = [{ x: map.spawn.x, y: map.spawn.y }, { x: g.x, y: g.y }];
    for (let i = 0; i < 800; i++) {
      pick(nav, map, g);
      if (g.wx === g.x && g.wy === g.y) break;
      g.x = g.wx; g.y = g.wy;
      pts.push({ x: g.x, y: g.y });
      if (nav.depot[g.wc] === 0) break;
    }
    pts.push({ x: map.door.x, y: map.door.y });
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    return { pts, cum, len: cum[cum.length - 1] };
  }
  function refreshNav(s) {
    const nav = s.nav, map = s.map;
    nav.block = blockMap(s, -1);
    nav.depot = distField(nav.block, map.goalIdx);
    nav.gate = distField(nav.block, map.gateIdx);
    nav.v++;
    nav.route = traceRoute(map, nav);
    nav.pv = null;
  }
  // Why a piece cannot go on (cx, cy), or null if it can: 'taken', 'raider' (someone is standing there)
  // or 'sealed' (it would cut the gate, or a raider already on the field, off from the depot).
  W.placeError = function (s, cx, cy) {
    if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS) return 'taken';
    const i = cy * COLS + cx;
    if (s.map.grid[i] !== 0 || s.occ.has(i) || s.rubble.has(i)) return 'taken';
    const en = s.enemies;
    for (let k = 0; k < en.length; k++) if (!en[k].dead && inside(en[k]) && cellAt(en[k].x, en[k].y) === i) return 'raider';
    const seen = flood(blockMap(s, i), s.map.goalIdx);
    if (!seen[s.map.gateIdx]) return 'sealed';
    for (let k = 0; k < en.length; k++) {
      const e = en[k];
      if (!e.dead && inside(e) && !seen[cellAt(e.x, e.y)]) return 'sealed';
    }
    return null;
  };
  W.canPlace = (s, cx, cy) => W.placeError(s, cx, cy) === null;
  // The route as it would be with a piece on (cx, cy). Only meaningful where placeError() is null.
  W.previewRoute = function (s, cx, cy) {
    const i = cy * COLS + cx, pv = s.nav.pv;
    if (pv && pv.i === i) return pv.route;
    const block = blockMap(s, i);
    const route = traceRoute(s.map, { v: -2, block, depot: distField(block, s.map.goalIdx), gate: null });
    s.nav.pv = { i, route };
    return route;
  };
  W.routeTiles = (s) => s.nav.route.len / TILE;

  /* -------------------------------------------------------------- waves */
  function countUnits(type) {
    const d = ENEMIES[type];
    let n = 1;
    if (d.spawn) for (const [t, c] of d.spawn) n += c * countUnits(t);
    return n;
  }
  W.countUnits = countUnits;

  // Deterministic from (seed, wave number): a save only needs to remember where in the list it was.
  W.genWave = function (seed, n) {
    const r = mulberry32((Math.imul((seed | 0) ^ 0x51ed270b, 0x85ebca6b) + n * 7919) | 0);
    const budget = W.waveBudget(n);
    const avail = ENEMY_ORDER.filter((k) => ENEMIES[k].unlock && ENEMIES[k].unlock <= n);
    const cyc = avail.slice(); // every unlocked type shows up at least once, in shuffled order
    for (let i = cyc.length - 1; i > 0; i--) {
      const j = (r() * (i + 1)) | 0;
      const tmp = cyc[i]; cyc[i] = cyc[j]; cyc[j] = tmp;
    }
    const dens = Math.max(0.55, 1 - n * 0.008); // later waves arrive tighter
    const list = [];
    let t = 0.5, left = budget, ci = 0, guard = 0;
    while (left >= 1 && guard++ < 80) {
      let type = ci < cyc.length ? cyc[ci++] : avail[(r() * avail.length) | 0];
      let def = ENEMIES[type];
      if (def.cost > left) { type = 'scav'; def = ENEMIES.scav; }
      const share = budget * (0.08 + r() * 0.14);
      const cnt = Math.max(1, Math.min(Math.floor(left / def.cost), Math.round(share / def.cost)));
      const gap = (def.vehicle ? 1.1 : def.speed > 80 ? 0.32 : 0.6) * dens;
      for (let i = 0; i < cnt; i++) {
        list.push({ t, type });
        t += gap * (0.7 + r() * 0.6);
      }
      left -= cnt * def.cost;
      t += (1.2 + r() * 2.4) * dens;
    }
    t += 2.5;
    if (n % 5 === 0) {
      const bosses = 1 + Math.floor(n / 40);
      for (let i = 0; i < bosses; i++) { list.push({ t, type: 'dread' }); t += 6; }
      if (n % 10 === 0) {
        const esc = 2 + Math.floor(n / 30);
        for (let i = 0; i < esc; i++) { list.push({ t, type: 'warlord' }); t += 1.5; }
      }
    } else {
      const lords = 1 + Math.floor(n / 25);
      for (let i = 0; i < lords; i++) { list.push({ t, type: 'warlord' }); t += 2; }
    }
    return list;
  };

  function setWave(s) {
    s.waveList = W.genWave(s.seed, s.wave);
    s.waveTotal = s.waveList.reduce((a, it) => a + countUnits(it.type), 0);
  }

  /* -------------------------------------------------------------- state */
  // opts: { cols, rows, vert } = the board (default 28 x 20, gate on the left);
  //       bare = skip the starter walls (a loaded save lists whichever of them are still standing).
  W.newGame = function (seed, opts) {
    opts = opts || {};
    seed = ((seed >>> 0) % 2147483647) || 1;
    W.setBoard(opts.cols || DEF_COLS, opts.rows || DEF_ROWS);
    const s = {
      seed, wave: 1, phase: 'build', money: W.START_MONEY, barrels: W.START_BARRELS, maxBarrels: W.START_BARRELS,
      time: 0, towers: [], enemies: [], shots: [], fx: [], ev: [], nextId: 1,
      waveT: 0, spawnIdx: 0, waveList: null, waveTotal: 0, waveDone: 0,
      stats: { kills: 0, leaked: 0, earned: 0, lost: 0 }, noFx: false, drops: [],
      rubble: new Set(), // cells of pieces sold mid-wave: they keep blocking until the wave is over
      map: W.genMap(seed, !!opts.vert), occ: new Map(),
      nav: { v: 0, block: null, depot: null, gate: null, route: null, pv: null },
    };
    if (!opts.bare) {
      for (const [cx, cy] of s.map.starter) { // free walls: nothing was spent on them, so selling one returns nothing
        if (s.map.grid[cy * COLS + cx] !== 0) continue;
        const tw = mkTower('wall', cx, cy);
        tw.id = s.nextId++;
        s.towers.push(tw); s.occ.set(cy * COLS + cx, tw);
      }
    }
    refreshNav(s);
    setWave(s);
    return s;
  };

  W.startWave = function (s) {
    if (s.phase !== 'build') return false;
    s.phase = 'wave'; s.waveT = 0; s.spawnIdx = 0; s.waveDone = 0;
    s.ev.push({ k: 'wavestart', n: s.wave });
    return true;
  };
  W.waveRemaining = (s) => (s.phase === 'wave' ? Math.max(0, s.waveTotal - s.waveDone) : s.waveTotal);
  // Barrels that have left the depot but are not lost yet: carried by raiders or lying on the sand.
  W.atRisk = function (s) {
    let n = 0;
    for (const e of s.enemies) if (!e.dead) n += e.carry;
    for (const d of s.drops) n += d.n;
    return n;
  };

  function fx(s, o) { if (!s.noFx && s.fx.length < 700) s.fx.push(o); }

  /* ------------------------------------------------------------ enemies */
  W.enemyMaxHp = function (type, w) {
    const def = ENEMIES[type];
    return def.hp * W.hpMul(w) * (def.boss ? 0.8 + w / 25 : 1);
  };
  function mkEnemy(s, type, w, x, y) {
    const def = ENEMIES[type];
    const hp = W.enemyMaxHp(type, w), j = Math.min(6, def.lane * 0.5);
    const e = {
      id: s.nextId++, type, w, x, y, hp, maxHp: hp, r: def.r,
      jx: (Math.random() * 2 - 1) * j, jy: (Math.random() * 2 - 1) * j, // personal drift around waypoints
      wx: x, wy: y, wc: -1, tv: -1, rem: 0,                              // current waypoint, nav version it was picked for
      back: false, carry: 0, exit: false,                                // heading home / barrels hauled / walking off the map
      slowT: 0, slowF: 0, poison: 0, poisonT: 0, pBy: null, burn: 0, burnT: 0, bBy: null,
      cd: 0.5 + Math.random(), aim: 0, hit: 0, ax: 1, ay: 0, dead: false,
      ammo: def.ranged ? def.ranged.ammo : 0,
    };
    s.enemies.push(e);
    return e;
  }
  W.enemySpeed = function (e) {
    return ENEMIES[e.type].speed * W.speedMul(e.w) * (e.slowT > 0 ? 1 - e.slowF : 1) * (e.back ? W.FLEE_SPEED : 1);
  };

  function leave(s, e) { // walked out through the gate: whatever it carries is gone for good
    e.dead = true; s.waveDone += countUnits(e.type);
    if (e.carry > 0) {
      const n = e.carry;
      e.carry = 0;
      s.stats.leaked++; s.stats.lost += n;
      fx(s, { k: 'steal', x: centerX(s.map.gateIdx) - s.map.out.x * 50, y: centerY(s.map.gateIdx) - s.map.out.y * 50, n });
      s.ev.push({ k: 'steal', n, type: e.type });
      if (s.barrels + W.atRisk(s) <= 0) { s.phase = 'over'; s.ev.push({ k: 'over' }); }
    }
  }
  function arrive(s, e) {
    if (e.exit) { leave(s, e); return; }
    if (e.wc < 0) return;
    if (e.back) { if (s.nav.gate[e.wc] === 0) e.exit = true; return; }
    if (s.nav.depot[e.wc] !== 0) return;
    e.back = true; // at the depot door: grab what it can carry and turn around
    const n = Math.min(s.barrels, ENEMIES[e.type].steal - e.carry);
    if (n > 0) {
      s.barrels -= n; e.carry += n;
      fx(s, { k: 'grab', x: s.map.depot.x, y: s.map.depot.y - 30, n });
      s.ev.push({ k: 'grab', n });
    }
  }
  function advance(s, e, dist) {
    for (let guard = 0; guard < 8 && dist > 1e-6; guard++) {
      if (e.tv !== s.nav.v) pick(s.nav, s.map, e);
      const dx = e.wx - e.x, dy = e.wy - e.y, d = Math.hypot(dx, dy);
      if (d > 1e-6) { e.ax = dx / d; e.ay = dy / d; }
      if (d > dist) { e.x += e.ax * dist; e.y += e.ay * dist; return; }
      e.x = e.wx; e.y = e.wy; dist -= d;
      arrive(s, e);
      if (e.dead) return;
      e.tv = -1;
    }
  }

  function hurt(s, e, amount, type, tw, quiet) {
    if (e.dead) return;
    const def = ENEMIES[e.type];
    let m = def.res && def.res[type] !== undefined ? def.res[type] : 1;
    if (type === 'fire' && e.slowT > 0) m *= 1.4; // tar burns
    const dmg = amount * m;
    e.hp -= dmg;
    if (!quiet) e.hit = 0.1;
    if (tw) tw.dealt += dmg;
    if (e.hp <= 0) kill(s, e, tw);
  }
  function kill(s, e, tw) {
    e.dead = true;
    const def = ENEMIES[e.type];
    const b = Math.round(def.bounty * W.bountyMul(e.w));
    s.money += b; s.stats.earned += b; s.stats.kills++; s.waveDone++;
    if (tw) tw.kills++;
    fx(s, { k: 'die', x: e.x, y: e.y, type: e.type, b });
    if (e.carry > 0) { // its loot stays on the sand, up for grabs until it rolls home
      s.drops.push({ x: Math.max(8, e.x), y: Math.max(8, e.y), n: e.carry, t: W.DROP_TIME, age: 0 });
      e.carry = 0;
    }
    if (def.spawn) {
      for (const [type, cnt] of def.spawn) for (let i = 0; i < cnt; i++) mkEnemy(s, type, e.w, e.x, e.y);
    }
  }
  function explode(s, x, y, r, dmg, type, tw) {
    const en = s.enemies;
    for (let i = 0, n = en.length; i < n; i++) {
      const e = en[i];
      if (e.dead) continue;
      const d = Math.hypot(e.x - x, e.y - y) - e.r * 0.6;
      if (d <= r) hurt(s, e, dmg * (1 - 0.5 * Math.max(0, d) / r), type, tw);
    }
  }

  /* ------------------------------------------------------------- towers */
  W.calcStats = function (tw) {
    const d = TOWERS[tw.type], lv = tw.lv;
    const st = tw.s || (tw.s = {});
    st.dmg = d.dmg * (1 + 0.3 * lv[0]);
    st.rate = d.rate * (1 + 0.15 * lv[1]);
    st.range = d.range * (1 + 0.06 * lv[2]);
    st.maxHp = d.hp * (1 + 0.4 * lv[3]);
    st.splash = d.splash ? d.splash * (1 + 0.08 * lv[4]) : 0;
    st.cone = d.cone ? Math.min(Math.PI, d.cone * (1 + 0.1 * lv[4])) : 0;
    st.chains = d.chains ? d.chains + lv[4] : 0;
    st.slow = d.slow ? d.slow + (0.8 - d.slow) * (1 - Math.pow(0.9, lv[0])) : 0;
    st.minRange = d.minRange || 0;
    return st;
  };
  function mkTower(type, cx, cy) {
    const tw = {
      id: 0, type, cx, cy, x: (cx + 0.5) * TILE, y: (cy + 0.5) * TILE, lv: [0, 0, 0, 0, 0],
      hp: 0, down: 0, cd: 0, angle: -Math.PI / 2, tgt: null, mode: 0, spent: 0, kills: 0, dealt: 0, kos: 0,
      sinceHit: 99, flash: 0, sold: false,
    };
    W.calcStats(tw);
    tw.hp = tw.s.maxHp;
    return tw;
  }
  W.towerAt = (s, cx, cy) => s.occ.get(cy * COLS + cx) || null;
  W.towerCost = function (s, type) {
    const d = TOWERS[type];
    let n = 0;
    for (const t of s.towers) if (t.type === type) n++;
    return Math.round(d.cost * Math.pow(d.infl || W.INFLATION, n));
  };
  W.buyTower = function (s, type, cx, cy) {
    if (s.phase === 'over' || !TOWERS[type] || !W.canPlace(s, cx, cy)) return null;
    const cost = W.towerCost(s, type);
    if (s.money < cost) return null;
    s.money -= cost;
    const tw = mkTower(type, cx, cy);
    tw.id = s.nextId++; tw.spent = cost;
    s.towers.push(tw); s.occ.set(cy * COLS + cx, tw);
    refreshNav(s);
    return tw;
  };
  W.upCost = function (tw, i) {
    return Math.round(TOWERS[tw.type].cost * TRACKS[i].k * Math.pow(TRACKS[i].g, tw.lv[i]));
  };
  W.upgrade = function (s, tw, i) {
    if (s.phase === 'over' || !W.hasTrack(tw.type, i)) return false;
    const cost = W.upCost(tw, i);
    if (s.money < cost) return false;
    s.money -= cost; tw.spent += cost;
    const ratio = tw.hp / tw.s.maxHp;
    tw.lv[i]++;
    W.calcStats(tw);
    if (i === 3) tw.hp = tw.s.maxHp * ratio + (tw.s.maxHp * (1 - ratio)) * 0.5; // fresh plating patches half the damage
    return true;
  };
  W.sellValue = (tw) => Math.floor(tw.spent * W.SELL_REFUND);
  // Selling while raiders are on the field leaves wreckage that keeps the tile blocked until the wave ends,
  // so the route cannot be flipped back and forth under their feet.
  W.sell = function (s, tw) {
    const i = s.towers.indexOf(tw);
    if (i < 0) return 0;
    const v = W.sellValue(tw), cell = tw.cy * COLS + tw.cx;
    s.towers.splice(i, 1); s.occ.delete(cell);
    tw.sold = true; s.money += v;
    if (s.phase === 'wave') s.rubble.add(cell);
    refreshNav(s);
    return v;
  };
  W.repairCost = function (tw) {
    const miss = 1 - tw.hp / tw.s.maxHp;
    return miss <= 0.001 && tw.down <= 0 ? 0 : Math.max(1, Math.ceil(tw.spent * 0.12 * miss));
  };
  W.repair = function (s, tw) {
    const c = W.repairCost(tw);
    if (!c || s.money < c) return false;
    s.money -= c; tw.hp = tw.s.maxHp; tw.down = 0;
    return true;
  };
  function hitTower(s, tw, dmg) {
    if (tw.sold || tw.down > 0) return;
    tw.hp -= dmg; tw.sinceHit = 0;
    fx(s, { k: 'thit', x: tw.x, y: tw.y });
    if (tw.hp <= 0) {
      tw.hp = 0; tw.down = W.KO_TIME; tw.kos++; tw.tgt = null;
      fx(s, { k: 'ko', x: tw.x, y: tw.y });
    }
  }

  // modes: 0 first, 1 last, 2 strongest, 3 weakest, 4 nearest
  function pickTarget(s, tw, st) {
    const en = s.enemies;
    const r2 = st.range * st.range, m2 = st.minRange * st.minRange;
    const kind = tw.type;
    let best = null, bv = -Infinity;
    for (let i = 0, n = en.length; i < n; i++) {
      const e = en[i];
      if (e.dead) continue;
      const dx = e.x - tw.x, dy = e.y - tw.y, d2 = dx * dx + dy * dy;
      if (d2 > r2 || d2 < m2) continue;
      let v;
      switch (tw.mode) {
        case 2: v = e.hp; break;
        case 3: v = -e.hp; break;
        case 4: v = -d2; break;
        default: {
          // "first" = least walking left; a raider hauling fuel home outranks anyone still heading in
          const prog = e.back && e.carry > 0 ? 1e5 - e.rem : -e.rem;
          v = tw.mode === 1 ? -prog : prog;
        }
      }
      if (e.back && e.carry === 0) v -= 5e6; // leaving empty-handed: only worth a shot if nothing else is around
      // status towers prefer targets that are not already affected
      if (kind === 'tar' && e.slowT > 0.6) v -= 1e7;
      else if (kind === 'venom' && (e.poisonT > 1.2 || ENEMIES[e.type].vehicle)) v -= 1e7;
      if (v > bv) { bv = v; best = e; }
    }
    return best;
  }

  function fire(s, tw, st, e) {
    const def = TOWERS[tw.type];
    tw.angle = Math.atan2(e.y - tw.y, e.x - tw.x);
    tw.flash = 0.07;
    switch (def.kind) {
      case 'bullet':
        fx(s, { k: 'tracer', x1: tw.x, y1: tw.y, x2: e.x, y2: e.y, a: tw.angle });
        hurt(s, e, st.dmg, 'bullet', tw);
        break;
      case 'rail':
        fx(s, { k: 'rail', x1: tw.x, y1: tw.y, x2: e.x, y2: e.y, a: tw.angle });
        hurt(s, e, st.dmg, 'pierce', tw);
        break;
      case 'shell':
        s.shots.push({ k: 'shell', x: tw.x, y: tw.y, tx: e.x, ty: e.y, tgt: e, sp: 460, dmg: st.dmg, r: st.splash, tw });
        fx(s, { k: 'thump', x: tw.x, y: tw.y });
        break;
      case 'lob': {
        const dist = Math.hypot(e.x - tw.x, e.y - tw.y);
        const T = 0.35 + dist / 380;
        const lead = Math.min(W.enemySpeed(e) * T, Math.hypot(e.wx - e.x, e.wy - e.y)); // lead the target up to its next turn
        s.shots.push({
          k: 'lob', pay: tw.type, sx: tw.x, sy: tw.y, tx: e.x + e.ax * lead, ty: e.y + e.ay * lead,
          t: 0, T, tw, dmg: st.dmg, r: st.splash, slow: st.slow,
        });
        tw.flash = 0.25;
        fx(s, { k: 'lobfire', x: tw.x, y: tw.y, pay: tw.type });
        break;
      }
      case 'flame': {
        const en = s.enemies, r2 = st.range * st.range;
        for (let i = 0, n = en.length; i < n; i++) {
          const o = en[i];
          if (o.dead) continue;
          const dx = o.x - tw.x, dy = o.y - tw.y;
          if (dx * dx + dy * dy > r2) continue;
          let da = Math.atan2(dy, dx) - tw.angle;
          while (da > Math.PI) da -= 2 * Math.PI;
          while (da < -Math.PI) da += 2 * Math.PI;
          if (Math.abs(da) > st.cone) continue;
          hurt(s, o, st.dmg, 'fire', tw, true);
          if (!o.dead) {
            const b = st.dmg * st.rate * 0.25;
            if (b > o.burn) o.burn = b;
            o.burnT = 2; o.bBy = tw;
          }
        }
        fx(s, { k: 'flame', x: tw.x, y: tw.y, a: tw.angle, r: st.range, c: st.cone });
        break;
      }
      case 'arc': {
        const pts = [tw.x, tw.y - 6, e.x, e.y];
        const seen = new Set([e.id]);
        let cur = e, dmg = st.dmg;
        hurt(s, e, dmg, 'shock', tw);
        for (let c = 0; c < st.chains; c++) {
          let nx = null, bd = 95 * 95;
          const en = s.enemies;
          for (let i = 0, n = en.length; i < n; i++) {
            const o = en[i];
            if (o.dead || seen.has(o.id)) continue;
            const d2 = (o.x - cur.x) * (o.x - cur.x) + (o.y - cur.y) * (o.y - cur.y);
            if (d2 < bd) { bd = d2; nx = o; }
          }
          if (!nx) break;
          dmg *= 0.8; seen.add(nx.id); pts.push(nx.x, nx.y);
          hurt(s, nx, dmg, 'shock', tw);
          cur = nx;
        }
        fx(s, { k: 'arc', pts });
        break;
      }
    }
  }

  function land(s, p) {
    const en = s.enemies;
    if (p.pay === 'lobber') {
      explode(s, p.tx, p.ty, p.r, p.dmg, 'blast', p.tw);
      fx(s, { k: 'boom', x: p.tx, y: p.ty, r: p.r, big: true });
    } else if (p.pay === 'venom') {
      for (let i = 0, n = en.length; i < n; i++) {
        const e = en[i];
        if (e.dead || Math.hypot(e.x - p.tx, e.y - p.ty) - e.r * 0.6 > p.r) continue;
        if (p.dmg >= e.poison) { e.poison = p.dmg; e.pBy = p.tw; }
        e.poisonT = TOWERS.venom.poisonT;
        hurt(s, e, p.dmg * 0.5, 'toxic', p.tw);
      }
      fx(s, { k: 'cloud', x: p.tx, y: p.ty, r: p.r });
    } else {
      for (let i = 0, n = en.length; i < n; i++) {
        const e = en[i];
        if (e.dead || Math.hypot(e.x - p.tx, e.y - p.ty) - e.r * 0.6 > p.r) continue;
        const sr = ENEMIES[e.type].slowRes;
        const f = p.slow * (sr === undefined ? 1 : sr);
        if (f > e.slowF) e.slowF = f;
        e.slowT = TOWERS.tar.slowT;
        hurt(s, e, p.dmg, 'blast', p.tw);
      }
      fx(s, { k: 'splat', x: p.tx, y: p.ty, r: p.r });
    }
  }

  /* --------------------------------------------------------------- step */
  W.step = function (s, dt) {
    if (s.phase === 'over') return;
    s.time += dt;
    const map = s.map, nav = s.nav;

    if (s.phase === 'wave') {
      s.waveT += dt;
      const L = s.waveList;
      while (s.spawnIdx < L.length && L[s.spawnIdx].t <= s.waveT) {
        const back = Math.random() * 14;
        mkEnemy(s, L[s.spawnIdx].type, s.wave, map.spawn.x + map.out.x * back, map.spawn.y + map.out.y * back);
        s.spawnIdx++;
      }
    }

    const en = s.enemies;
    for (let i = 0; i < en.length; i++) {
      const e = en[i];
      if (e.dead) continue;
      const def = ENEMIES[e.type];
      if (e.hit > 0) e.hit -= dt;
      if (e.poisonT > 0) {
        e.poisonT -= dt;
        hurt(s, e, e.poison * dt, 'toxic', e.pBy, true);
        if (e.dead) continue;
        if (e.poisonT <= 0) e.poison = 0;
      }
      if (e.burnT > 0) {
        e.burnT -= dt;
        hurt(s, e, e.burn * dt, 'fire', e.bBy, true);
        if (e.dead) continue;
        if (e.burnT <= 0) e.burn = 0;
      }
      if (e.slowT > 0) { e.slowT -= dt; if (e.slowT <= 0) e.slowF = 0; }

      advance(s, e, W.enemySpeed(e) * dt);
      if (s.phase === 'over') return;
      if (e.dead) continue;
      // tiles of walking left to wherever it is going (used by "first"/"last" targeting)
      e.rem = e.exit ? 0 : !inside(e) ? nav.depot[map.gateIdx] + 1 : (e.back ? nav.gate : nav.depot)[cellAt(e.x, e.y)];

      if (e.ammo > 0) {
        e.cd -= dt;
        if (e.cd <= 0) {
          const rg = def.ranged;
          let best = null, bd = rg.range * rg.range;
          for (const tw of s.towers) {
            if (tw.down > 0 || tw.type === 'wall') continue;
            const dx = tw.x - e.x, dy = tw.y - e.y, d2 = dx * dx + dy * dy;
            if (d2 < bd) { bd = d2; best = tw; }
          }
          if (best) {
            e.cd = 1 / rg.rate; e.ammo--;
            e.aim = Math.atan2(best.y - e.y, best.x - e.x);
            s.shots.push({ k: 'eshot', x: e.x, y: e.y, tw: best, dmg: rg.dmg * W.shotMul(e.w), sp: 320, big: !!def.boss });
            fx(s, { k: 'eshot', x: e.x, y: e.y });
          } else e.cd = 0.25;
        }
      }
    }

    // Dropped barrels: any raider with a free hand that walks over one takes it and heads for the gate;
    // a barrel left alone for DROP_TIME seconds rolls back to the depot.
    const dr = s.drops;
    for (let k = dr.length - 1; k >= 0; k--) {
      const o = dr[k];
      o.age += dt; o.t -= dt;
      if (o.age > 0.25) {
        for (let i = 0; i < en.length && o.n > 0; i++) {
          const e = en[i];
          if (e.dead) continue;
          const cap = ENEMIES[e.type].steal - e.carry;
          if (cap <= 0 || (e.x - o.x) * (e.x - o.x) + (e.y - o.y) * (e.y - o.y) > 22 * 22) continue;
          const n = Math.min(cap, o.n);
          e.carry += n; o.n -= n;
          if (!e.back) { e.back = true; e.tv = -1; }
          fx(s, { k: 'snatch', x: o.x, y: o.y });
        }
      }
      if (o.n <= 0) dr.splice(k, 1);
      else if (o.t <= 0) {
        s.barrels = Math.min(s.maxBarrels, s.barrels + o.n);
        fx(s, { k: 'recover', x: map.depot.x, y: map.depot.y - 30, n: o.n });
        s.ev.push({ k: 'recover', n: o.n });
        dr.splice(k, 1);
      }
    }

    for (const tw of s.towers) {
      if (tw.type === 'wall') continue;
      const st = tw.s;
      if (tw.flash > 0) tw.flash -= dt;
      if (tw.down > 0) {
        tw.down -= dt;
        if (tw.down <= 0) { tw.down = 0; tw.hp = st.maxHp * 0.4; tw.sinceHit = 0; }
        continue;
      }
      tw.sinceHit += dt;
      if (tw.hp < st.maxHp && tw.sinceHit > 4) tw.hp = Math.min(st.maxHp, tw.hp + st.maxHp * 0.04 * dt);
      if (tw.tgt && tw.tgt.dead) tw.tgt = null;
      if (tw.tgt) tw.angle = Math.atan2(tw.tgt.y - tw.y, tw.tgt.x - tw.x);
      tw.cd -= dt;
      let n = 0;
      while (tw.cd <= 0 && n++ < 4) {
        const e = pickTarget(s, tw, st);
        if (!e) { tw.cd = 0.08; tw.tgt = null; break; }
        tw.tgt = e;
        fire(s, tw, st, e);
        tw.cd += 1 / st.rate;
      }
    }

    const sh = s.shots;
    for (let i = sh.length - 1; i >= 0; i--) {
      const p = sh[i];
      let done = false;
      if (p.k === 'lob') {
        p.t += dt;
        if (p.t >= p.T) { land(s, p); done = true; }
      } else {
        let tx, ty;
        if (p.k === 'shell') {
          if (p.tgt && !p.tgt.dead) { p.tx = p.tgt.x; p.ty = p.tgt.y; }
          tx = p.tx; ty = p.ty;
        } else { tx = p.tw.x; ty = p.tw.y; }
        const dx = tx - p.x, dy = ty - p.y, d = Math.hypot(dx, dy), mv = p.sp * dt;
        if (d <= mv) {
          done = true;
          if (p.k === 'shell') {
            explode(s, tx, ty, p.r, p.dmg, 'blast', p.tw);
            fx(s, { k: 'boom', x: tx, y: ty, r: p.r });
          } else hitTower(s, p.tw, p.dmg);
        } else { p.x += (dx / d) * mv; p.y += (dy / d) * mv; }
      }
      if (done) { sh[i] = sh[sh.length - 1]; sh.pop(); }
    }

    let j = 0;
    for (let i = 0; i < en.length; i++) if (!en[i].dead) en[j++] = en[i];
    en.length = j;

    if (s.phase === 'wave' && s.spawnIdx >= s.waveList.length && j === 0 && dr.length === 0) {
      const n = s.wave, bonus = 20 + 6 * n;
      s.money += bonus; s.stats.earned += bonus;
      let barrel = 0;
      if (n % 5 === 0 && s.barrels < s.maxBarrels) { s.barrels++; barrel = 1; } // salvage from the boss rig
      s.wave++; s.phase = 'build'; s.shots.length = 0;
      if (s.rubble.size) { s.rubble.clear(); refreshNav(s); } // wreckage of sold pieces is hauled away
      setWave(s);
      s.ev.push({ k: 'clear', n, bonus, barrel });
    }
  };

  /* ------------------------------------------------- save / load / share
     pack() is a compact plain-JSON snapshot of the whole run, mid-wave included.
     encode() deflates it and base64url-encodes it so it fits in a URL fragment. */
  const SAVE_V = 4; // 4: landmarks + starter walls (3: 28 x 20 field, 2: 44 x 24 open field, 1: fixed road)
  W.SAVE_V = SAVE_V;
  const r1 = (v) => Math.round(v * 10) / 10;
  const r2 = (v) => Math.round(v * 100) / 100;
  W.pack = function (s) {
    const o = {
      v: SAVE_V, sd: s.seed, bd: [COLS, ROWS, s.map.vert ? 1 : 0], w: s.wave, ph: s.phase === 'wave' ? 1 : s.phase === 'over' ? 2 : 0,
      m: Math.floor(s.money), b: s.barrels, t: Math.round(s.time),
      st: [s.stats.kills, s.stats.leaked, Math.round(s.stats.earned), s.stats.lost],
      tw: s.towers.map((t) => [
        TOWER_ORDER.indexOf(t.type), t.cx, t.cy, t.lv[0], t.lv[1], t.lv[2], t.lv[3], t.lv[4],
        Math.round(t.hp), t.mode, Math.round(t.spent), t.kills, r1(Math.max(0, t.down)), Math.round(t.dealt), t.kos,
      ]),
    };
    if (s.phase === 'wave') {
      o.wt = r2(s.waveT); o.si = s.spawnIdx; o.wd = s.waveDone;
      o.en = s.enemies.filter((e) => !e.dead).map((e) => [
        ENEMY_ORDER.indexOf(e.type), e.w, r1(e.x), r1(e.y), Math.ceil(e.hp),
        r1(Math.max(0, e.slowT)), r2(e.slowF), r1(e.poison), r1(Math.max(0, e.poisonT)), r1(e.burn), r1(Math.max(0, e.burnT)),
        e.back ? 1 : 0, e.carry, e.ammo,
      ]);
      if (s.drops.length) o.dr = s.drops.map((d) => [r1(d.x), r1(d.y), d.n, r1(Math.max(0, d.t))]);
      if (s.rubble.size) o.rb = [...s.rubble];
    }
    return o;
  };

  // Everything in a save is untrusted input (it can come from a pasted URL): clamp and validate.
  W.unpack = function (o) {
    if (!o || typeof o !== 'object') throw new Error('That is not a session');
    if (o.v !== SAVE_V) throw new Error('That session is from an older version of the game');
    const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? clamp(v, lo, hi) : d; };
    const int = (v, lo, hi, d) => Math.floor(num(v, lo, hi, d));
    let cols = DEF_COLS, rows = DEF_ROWS, vert = false;
    if (Array.isArray(o.bd)) {
      vert = o.bd[2] === 1;
      cols = int(o.bd[0], vert ? 12 : 18, 44, DEF_COLS); rows = int(o.bd[1], vert ? 18 : 12, 44, DEF_ROWS);
    }
    const prevCols = COLS, prevRows = ROWS; // a save that fails to load must not leave the board resized
    try {
    const s = W.newGame(int(o.sd, 1, 2147483646, 1), { cols, rows, vert, bare: true });
    s.wave = int(o.w, 1, 100000, 1);
    s.money = num(o.m, 0, 1e15, 0);
    s.barrels = int(o.b, 0, s.maxBarrels, s.maxBarrels);
    s.time = num(o.t, 0, 1e9, 0);
    if (Array.isArray(o.st)) {
      s.stats.kills = int(o.st[0], 0, 1e12, 0); s.stats.leaked = int(o.st[1], 0, 1e12, 0); s.stats.earned = num(o.st[2], 0, 1e15, 0);
      s.stats.lost = int(o.st[3], 0, 1e9, 0);
    }
    for (const a of Array.isArray(o.tw) ? o.tw.slice(0, N) : []) {
      if (!Array.isArray(a)) continue;
      const type = TOWER_ORDER[int(a[0], 0, 99, -1)];
      const cx = int(a[1], 0, COLS - 1, -1), cy = int(a[2], 0, ROWS - 1, -1);
      if (!type || !W.canPlace(s, cx, cy)) continue; // also drops any piece that would seal the route
      const tw = mkTower(type, cx, cy);
      tw.id = s.nextId++;
      for (let i = 0; i < 5; i++) tw.lv[i] = W.hasTrack(type, i) ? int(a[3 + i], 0, 5000, 0) : 0;
      W.calcStats(tw);
      tw.hp = num(a[8], 0, tw.s.maxHp, tw.s.maxHp);
      tw.mode = int(a[9], 0, 4, 0);
      tw.spent = num(a[10], 0, 1e15, TOWERS[type].cost);
      tw.kills = int(a[11], 0, 1e12, 0);
      tw.down = num(a[12], 0, W.KO_TIME, 0);
      tw.dealt = num(a[13], 0, 1e18, 0);
      tw.kos = int(a[14], 0, 1e9, 0);
      s.towers.push(tw); s.occ.set(cy * COLS + cx, tw);
    }
    setWave(s);
    if (o.ph === 1) {
      s.phase = 'wave';
      s.waveT = num(o.wt, 0, 1e6, 0);
      s.spawnIdx = int(o.si, 0, s.waveList.length, 0);
      s.waveDone = int(o.wd, 0, s.waveTotal, 0);
      for (const v of Array.isArray(o.rb) ? o.rb.slice(0, N) : []) {
        const i = int(v, 0, N - 1, -1);
        if (i >= 0 && W.canPlace(s, i % COLS, (i / COLS) | 0)) s.rubble.add(i);
      }
    }
    refreshNav(s);
    if (o.ph === 1) {
      let pool = s.maxBarrels - s.barrels; // no more than this many barrels can be out of the depot
      for (const a of Array.isArray(o.en) ? o.en.slice(0, 2000) : []) {
        if (!Array.isArray(a)) continue;
        const type = ENEMY_ORDER[int(a[0], 0, 99, -1)];
        if (!type) continue;
        let x = num(a[2], -60, W.WORLD_W - 1, -30), y = num(a[3], -60, W.WORLD_H - 1, -30);
        if (x < 0 || y < 0) { // still out beyond the gate: keep how far out, snap onto the approach line
          const far = clamp(Math.max(-x, -y), 1, 60);
          if (s.map.vert) { x = s.map.spawn.x; y = -far; } else { x = -far; y = s.map.spawn.y; }
        } else if (s.nav.block[cellAt(x, y)]) continue; // cannot be standing inside a wall
        const e = mkEnemy(s, type, int(a[1], 1, 100000, s.wave), x, y);
        e.hp = num(a[4], 1, e.maxHp, e.maxHp);
        e.slowT = num(a[5], 0, 10, 0); e.slowF = num(a[6], 0, 0.9, 0);
        e.poison = num(a[7], 0, 1e12, 0); e.poisonT = num(a[8], 0, 10, 0);
        e.burn = num(a[9], 0, 1e12, 0); e.burnT = num(a[10], 0, 10, 0);
        e.carry = Math.min(pool, int(a[12], 0, ENEMIES[type].steal, 0)); pool -= e.carry;
        e.back = a[11] === 1 || e.carry > 0;
        e.ammo = int(a[13], 0, e.ammo, e.ammo);
      }
      for (const a of Array.isArray(o.dr) ? o.dr.slice(0, 200) : []) {
        if (!Array.isArray(a)) continue;
        const n = Math.min(pool, int(a[2], 0, s.maxBarrels, 0));
        if (n <= 0) continue;
        pool -= n;
        s.drops.push({ x: num(a[0], 0, W.WORLD_W, 0), y: num(a[1], 0, W.WORLD_H, 0), n, t: num(a[3], 0, W.DROP_TIME, W.DROP_TIME), age: 1 });
      }
    }
    if (o.ph === 2 || s.barrels + W.atRisk(s) <= 0) s.phase = 'over';
    return s;
    } catch (err) { W.setBoard(prevCols, prevRows); throw err; }
  };

  const b64u = {
    enc(bytes) {
      let str = '';
      for (let i = 0; i < bytes.length; i += 0x8000) str += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    },
    dec(str) {
      str = str.replace(/-/g, '+').replace(/_/g, '/');
      while (str.length % 4) str += '=';
      const bin = atob(str), out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    },
  };
  async function pipe(bytes, stream) {
    const rs = new Blob([bytes]).stream().pipeThrough(stream);
    return new Uint8Array(await new Response(rs).arrayBuffer());
  }
  W.encode = async function (s) {
    const raw = new TextEncoder().encode(JSON.stringify(W.pack(s)));
    if (typeof CompressionStream !== 'undefined') {
      try { return 'z' + b64u.enc(await pipe(raw, new CompressionStream('deflate-raw'))); } catch (e) { /* fall through */ }
    }
    return 'j' + b64u.enc(raw);
  };
  W.decode = async function (code) {
    code = String(code).trim();
    const m = code.match(/[#&?]s=([A-Za-z0-9_-]+)/);
    if (m) code = m[1];
    if (code.length > 400000 || !/^[zj][A-Za-z0-9_-]+$/.test(code)) throw new Error('That does not look like a session code');
    const bytes = b64u.dec(code.slice(1));
    const raw = code[0] === 'z' ? await pipe(bytes, new DecompressionStream('deflate-raw')) : bytes;
    return W.unpack(JSON.parse(new TextDecoder().decode(raw)));
  };
})();
