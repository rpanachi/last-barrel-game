/* Last Barrel — canvas renderer. Everything is drawn procedurally; there are no image assets. */
(function () {
  'use strict';
  const W = globalThis.WL;
  const { TILE, TOWERS, ENEMIES } = W;
  // the board size is set per run (W.setBoard), so these follow it
  let COLS = W.COLS, ROWS = W.ROWS, WORLD_W = W.WORLD_W, WORLD_H = W.WORLD_H;
  function syncBoard() { COLS = W.COLS; ROWS = W.ROWS; WORLD_W = W.WORLD_W; WORLD_H = W.WORLD_H; }
  const TAU = Math.PI * 2;
  const R = (W.Render = {});
  const BGS = 2;   // background is pre-rendered at 2x so zooming in stays crisp
  const PAD = 80;  // desert drawn beyond the board edge, so a window that is not exactly board-shaped shows sand, not a bar
  let bg = null;
  const vfx = [], ground = [], parts = [];
  const P = { x: 0, y: 0, ax: 1, ay: 0 };
  // Sprites are authored small and drawn scaled up. Render only: the hit sizes in data.js are untouched.
  // Towers and walls fill their whole tile; raiders are scaled per type so the big rigs still fit a corridor.
  const TOWER_S = 1.3, WALL_S = 1.08;
  const ENEMY_S = { scav: 1.55, runner: 1.55, slinger: 1.55, brute: 1.4, biker: 1.45, buggy: 1.35, hauler: 1.25, warlord: 1.3, dread: 1.15 };

  const snd = (n) => { if (W.Sfx) W.Sfx.play(n); };
  function rr(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }
  function circ(c, x, y, r) { c.beginPath(); c.arc(x, y, r, 0, TAU); }
  function ell(c, x, y, rx, ry) { c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, TAU); }
  function tri(c, x1, y1, x2, y2, x3, y3) { c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.lineTo(x3, y3); c.closePath(); }

  /* ======================================================= background */
  function pathStroke(c, pts, off) {
    c.beginPath();
    for (let i = 0; i < pts.length; i++) {
      let x = pts[i].x, y = pts[i].y;
      if (off) {
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
        const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        x += (-(b.y - a.y) / l) * off; y += ((b.x - a.x) / l) * off;
      }
      if (i) c.lineTo(x, y); else c.moveTo(x, y);
    }
  }

  /* ------------------------------------------------ big landmarks */
  function rrAdd(c, x, y, w, h, r) { // like rr(), but adds to the current path so several can be filled as one shape
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }
  // The union of fat rounded squares, one per tile: neighbours overlap and merge into one irregular slab.
  function slabOf(c, cells, jit, ox, oy, grow, rad) {
    c.beginPath();
    cells.forEach((p, i) => { const g = grow + jit[i]; rrAdd(c, p[0] * TILE + ox - g, p[1] * TILE + oy - g, TILE + g * 2, TILE + g * 2, rad); });
    c.fill();
  }
  function centerOf(cells) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const p of cells) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    return { x: ((x0 + x1 + 1) / 2) * TILE, y: ((y0 + y1 + 1) / 2) * TILE, w: (x1 - x0 + 1) * TILE, h: (y1 - y0 + 1) * TILE };
  }
  function bigRock(c, x, y, rad, r) {
    c.fillStyle = 'rgba(0,0,0,0.28)'; ell(c, x + rad * 0.22, y + rad * 0.42, rad * 1.05, rad * 0.66); c.fill();
    const n = 9, pts = [];
    for (let i = 0; i < n; i++) { const a = (i / n) * TAU, q = rad * (0.78 + r() * 0.3); pts.push([Math.cos(a) * q, Math.sin(a) * q * 0.86]); }
    const shape = (k, ox, oy) => { c.beginPath(); pts.forEach((p, i) => (i ? c.lineTo(x + p[0] * k + ox, y + p[1] * k + oy) : c.moveTo(x + p[0] * k + ox, y + p[1] * k + oy))); c.closePath(); };
    shape(1, 0, 0); c.fillStyle = '#7a6957'; c.fill(); c.strokeStyle = '#473b30'; c.lineWidth = 2; c.stroke();
    shape(0.66, -rad * 0.14, -rad * 0.2); c.fillStyle = '#978571'; c.fill();
    shape(0.34, -rad * 0.24, -rad * 0.3); c.fillStyle = '#b3a189'; c.fill();
    c.strokeStyle = 'rgba(50,38,28,0.5)'; c.lineWidth = 1.2;
    c.beginPath(); c.moveTo(x + rad * 0.1, y - rad * 0.5); c.lineTo(x + rad * 0.25, y); c.lineTo(x + rad * 0.05, y + rad * 0.45); c.stroke();
  }
  function drawCliff(c, f, r) {
    // every layer overlaps its neighbours' tiles, so the ridge reads as one mass of rock rather than separate blocks
    const cells = f.cells, jit = cells.map(() => r() * 3);
    c.fillStyle = 'rgba(0,0,0,0.3)'; slabOf(c, cells, jit, 7, 12, 3, 17);   // cast shadow
    c.fillStyle = '#463020'; slabOf(c, cells, jit, 0, 10, 4, 17);           // the drop: rock face in shade
    c.fillStyle = '#62442b'; slabOf(c, cells, jit, 0, 6, 4, 17);
    c.fillStyle = '#84603c'; slabOf(c, cells, jit, 0, -1, 4, 17);           // rim
    c.fillStyle = '#b48a59'; slabOf(c, cells, jit, -1, -5, 2, 15);          // sunlit top
    for (const p of cells) {
      const x = p[0] * TILE, y = p[1] * TILE - 5;
      c.strokeStyle = 'rgba(80,52,28,0.4)'; c.lineWidth = 1;
      for (let i = 0; i < 2; i++) { // strata
        const yy = y + 7 + r() * 24;
        c.beginPath(); c.moveTo(x + 5 + r() * 8, yy); c.quadraticCurveTo(x + 20, yy + (r() - 0.5) * 9, x + 28 + r() * 8, yy + (r() - 0.5) * 6); c.stroke();
      }
      if (r() < 0.6) { c.fillStyle = 'rgba(238,210,158,0.5)'; ell(c, x + 9 + r() * 22, y + 9 + r() * 20, 3 + r() * 5, 2 + r() * 3); c.fill(); }
      if (r() < 0.35) {
        const px = x + 10 + r() * 20, py = y + 10 + r() * 18;
        c.fillStyle = 'rgba(0,0,0,0.25)'; ell(c, px + 2, py + 3, 6, 4); c.fill();
        c.fillStyle = '#8c7a66'; ell(c, px, py, 5.5, 4.5); c.fill(); c.strokeStyle = '#54463a'; c.lineWidth = 1; c.stroke();
      }
    }
  }
  function drawBoulders(c, f, r) {
    const m = centerOf(f.cells);
    const list = f.cells.map((p) => ({ x: (p[0] + 0.5) * TILE + (r() - 0.5) * 8, y: (p[1] + 0.5) * TILE + (r() - 0.5) * 8, rad: 20 + r() * 5 }));
    let ax = 0, ay = 0;
    for (const o of list) { ax += o.x; ay += o.y; }
    list.push({ x: ax / list.length, y: ay / list.length - 3, rad: Math.min(m.w, m.h) * 0.36 + r() * 4 });
    list.sort((a, b) => a.y - b.y);
    for (const o of list) bigRock(c, o.x, o.y, o.rad, r);
  }
  function drawTruck(c, f, r) {
    const m = centerOf(f.cells);
    c.save(); c.translate(m.x, m.y);
    c.rotate((f.horiz ? 0 : Math.PI / 2) + (f.flip ? Math.PI : 0) + (r() - 0.5) * 0.1);
    c.fillStyle = 'rgba(0,0,0,0.28)'; rr(c, -51, -10, 110, 32, 4); c.fill();
    c.fillStyle = '#17140f';
    for (const [x, y] of [[-46, -19], [-46, 14], [-30, -19], [30, -18], [30, 13]]) { rr(c, x, y, 13, 5.5, 2); c.fill(); }
    // old leftovers: washed-out paint and dull brown rust, nothing bright
    c.fillStyle = '#5d524a'; rr(c, -56, -15, 74, 30, 3); c.fill(); c.strokeStyle = '#27201c'; c.lineWidth = 1.6; c.stroke();
    c.strokeStyle = 'rgba(28,22,18,0.45)'; c.lineWidth = 1; c.beginPath();
    for (let x = -50; x < 16; x += 7) { c.moveTo(x, -15); c.lineTo(x, 15); }
    c.stroke();
    c.fillStyle = 'rgba(146,96,62,0.62)';
    for (let i = 0; i < 9; i++) { ell(c, -52 + r() * 64, -11 + r() * 22, 3 + r() * 7, 2 + r() * 4); c.fill(); }
    c.fillStyle = 'rgba(60,46,38,0.45)';
    for (let i = 0; i < 4; i++) { ell(c, -50 + r() * 60, -10 + r() * 20, 2 + r() * 4, 1.5 + r() * 3); c.fill(); }
    c.fillStyle = '#1a120d'; c.beginPath(); c.moveTo(-22, -15); c.lineTo(-12, -6); c.lineTo(-16, 2); c.lineTo(-28, -3); c.lineTo(-30, -15); c.closePath(); c.fill(); // torn-open roof
    c.fillStyle = '#2b2622'; c.fillRect(18, -5, 7, 10);
    c.fillStyle = '#62534a'; rr(c, 24, -14, 30, 28, 5); c.fill(); c.strokeStyle = '#27201c'; c.lineWidth = 1.6; c.stroke();
    c.fillStyle = '#75655a'; c.fillRect(27, -11, 13, 22);
    c.fillStyle = 'rgba(146,96,62,0.62)'; c.fillRect(27, -11, 7, 8); c.fillRect(33, 3, 7, 8);
    c.fillStyle = '#16120f'; c.fillRect(42, -10.5, 5, 21);
    c.fillStyle = '#77736d'; c.fillRect(53, -11, 3, 22);
    c.restore();
  }
  function drawShip(c, f, r) {
    const m = centerOf(f.cells), L = Math.max(m.w, m.h), hl = L / 2 - 5, hw = 32;
    c.save(); c.translate(m.x, m.y);
    c.rotate((f.horiz ? 0 : Math.PI / 2) + (f.flip ? Math.PI : 0));
    const hull = (k) => { // bow toward +x, squared-off stern
      c.beginPath();
      c.moveTo(hl * k, 0);
      c.quadraticCurveTo((hl - 22) * k, -hw * k, (hl - 62) * k, -hw * k);
      c.lineTo((-hl + 10) * k, -hw * k);
      c.quadraticCurveTo(-hl * k, -hw * k, -hl * k, (-hw + 12) * k);
      c.lineTo(-hl * k, (hw - 12) * k);
      c.quadraticCurveTo(-hl * k, hw * k, (-hl + 10) * k, hw * k);
      c.lineTo((hl - 62) * k, hw * k);
      c.quadraticCurveTo((hl - 22) * k, hw * k, hl * k, 0);
      c.closePath();
    };
    c.save(); c.translate(7, 11); hull(1); c.fillStyle = 'rgba(0,0,0,0.3)'; c.fill(); c.restore();
    // old leftovers: every colour is washed out, the rust is dull brown rather than red
    hull(1); c.fillStyle = '#493a30'; c.fill(); c.strokeStyle = '#1c1714'; c.lineWidth = 2.5; c.stroke();
    c.save(); hull(1); c.clip(); // streaks of rust running down the hull plating
    c.fillStyle = 'rgba(146,96,62,0.62)';
    for (let i = 0; i < 26; i++) { const x = -hl + r() * hl * 2; c.fillRect(x, r() < 0.5 ? -hw : hw - 9, 2 + r() * 6, 9); }
    c.restore();
    hull(0.9); c.fillStyle = '#5f4d40'; c.fill();
    hull(0.82); c.fillStyle = '#70675d'; c.fill(); c.strokeStyle = 'rgba(28,22,18,0.5)'; c.lineWidth = 1.2; c.stroke();
    c.save(); hull(0.82); c.clip();
    c.strokeStyle = 'rgba(36,28,22,0.28)'; c.lineWidth = 1; c.beginPath(); // deck plating
    for (let x = -hl; x < hl; x += 9) { c.moveTo(x, -hw); c.lineTo(x, hw); }
    c.stroke();
    c.fillStyle = 'rgba(146,96,62,0.6)'; // rust
    for (let i = 0; i < 32; i++) { ell(c, -hl + r() * hl * 2, -hw + r() * hw * 2, 4 + r() * 12, 2 + r() * 6); c.fill(); }
    c.fillStyle = 'rgba(52,42,35,0.4)'; // grime
    for (let i = 0; i < 9; i++) { ell(c, -hl + r() * hl * 2, -hw + r() * hw * 2, 3 + r() * 8, 2 + r() * 4); c.fill(); }
    c.restore();
    // cargo hatches
    for (const hx of [hl * 0.02, hl * 0.42]) {
      c.fillStyle = '#847a6f'; rr(c, hx - 2, -17, 30, 34, 2); c.fill();
      c.fillStyle = '#1f1a17'; rr(c, hx + 1, -14, 24, 28, 2); c.fill();
      c.strokeStyle = 'rgba(132,122,110,0.5)'; c.lineWidth = 1; c.beginPath(); c.moveTo(hx + 13, -14); c.lineTo(hx + 13, 14); c.stroke();
    }
    // superstructure and funnel at the stern
    c.fillStyle = 'rgba(0,0,0,0.3)'; rr(c, -hl + 17, -19, 46, 46, 3); c.fill();
    c.fillStyle = '#8b847a'; rr(c, -hl + 13, -24, 46, 46, 3); c.fill(); c.strokeStyle = '#443d36'; c.lineWidth = 1.5; c.stroke();
    c.fillStyle = '#9f978c'; rr(c, -hl + 18, -19, 30, 36, 2); c.fill();
    c.fillStyle = '#1b1613';
    for (let y = -15; y <= 11; y += 8.5) c.fillRect(-hl + 51, y, 5, 5.5);
    c.fillStyle = 'rgba(146,96,62,0.62)'; c.fillRect(-hl + 14, 9, 16, 9); c.fillRect(-hl + 36, -22, 12, 6); c.fillRect(-hl + 20, -19, 9, 12); c.fillRect(-hl + 42, 6, 6, 11);
    c.fillStyle = '#38332f'; circ(c, -hl + 31, -1, 10); c.fill(); c.strokeStyle = '#66503f'; c.lineWidth = 3; c.stroke();
    c.fillStyle = '#100e0c'; circ(c, -hl + 31, -1, 5.5); c.fill();
    // broken mast lying across the foredeck
    c.strokeStyle = 'rgba(0,0,0,0.3)'; c.lineWidth = 4; c.beginPath(); c.moveTo(hl - 66, -9); c.lineTo(hl - 22, 15); c.stroke();
    c.strokeStyle = '#51473f'; c.lineWidth = 3.2; c.beginPath(); c.moveTo(hl - 68, -12); c.lineTo(hl - 24, 12); c.stroke();
    c.fillStyle = '#27211d'; circ(c, hl - 68, -12, 4.2); c.fill();
    // hull breach
    c.fillStyle = '#140e0b'; c.beginPath(); c.moveTo(-hl * 0.32, hw); c.lineTo(-hl * 0.26, hw - 13); c.lineTo(-hl * 0.14, hw - 8); c.lineTo(-hl * 0.08, hw - 16); c.lineTo(0, hw); c.closePath(); c.fill();
    c.restore();
  }
  function drawFeature(c, f) {
    const r = W.rng((f.s * 1e9) | 0);
    if (f.k === 'ship') drawShip(c, f, r);
    else if (f.k === 'cliff') drawCliff(c, f, r);
    else if (f.k === 'truck') drawTruck(c, f, r);
    else drawBoulders(c, f, r);
  }

  function drawDecor(c, d) {
    const r = W.rng((d.s * 1e9) | 0);
    c.save();
    c.translate((d.cx + 0.5) * TILE, (d.cy + 0.5) * TILE);
    c.lineCap = 'round'; c.lineJoin = 'round';
    switch (d.k) {
      case 'shrub': {
        c.translate((d.ox - 0.5) * 22, (d.oy - 0.5) * 22);
        const n = 5 + ((r() * 5) | 0);
        c.fillStyle = 'rgba(60,40,15,0.18)'; ell(c, 1, 2, 7, 2.5); c.fill();
        c.strokeStyle = r() < 0.5 ? '#74733a' : '#8b6c33'; c.lineWidth = 1.4;
        for (let i = 0; i < n; i++) {
          const a = -Math.PI * (0.12 + 0.76 * r()), l = 4 + r() * 8;
          c.beginPath(); c.moveTo(0, 0);
          c.quadraticCurveTo(Math.cos(a) * l * 0.4, Math.sin(a) * l * 0.9, Math.cos(a) * l, Math.sin(a) * l);
          c.stroke();
        }
        break;
      }
      case 'rock': {
        c.fillStyle = 'rgba(0,0,0,0.25)'; ell(c, 3, 6, 16, 9); c.fill();
        const n = 7, pts = [];
        for (let i = 0; i < n; i++) { const a = (i / n) * TAU, rad = 9 + r() * 7; pts.push([Math.cos(a) * rad, Math.sin(a) * rad * 0.82]); }
        const shape = (k, ox, oy) => { c.beginPath(); pts.forEach((p, i) => (i ? c.lineTo(p[0] * k + ox, p[1] * k + oy) : c.moveTo(p[0] * k + ox, p[1] * k + oy))); c.closePath(); };
        shape(1, 0, 0); c.fillStyle = '#84735f'; c.fill(); c.strokeStyle = '#54463a'; c.lineWidth = 1.5; c.stroke();
        shape(0.58, -2.5, -3); c.fillStyle = '#a59480'; c.fill();
        break;
      }
      case 'cactus': {
        c.fillStyle = 'rgba(0,0,0,0.25)'; ell(c, 7, 11, 11, 4); c.fill();
        c.fillStyle = '#4f7d3a'; c.strokeStyle = '#2d4a22'; c.lineWidth = 1.2;
        c.fillRect(-10, 0, 8, 4); c.fillRect(2, -4, 8, 4);
        rr(c, -13, -7, 5.5, 11, 2.7); c.fill(); c.stroke();
        rr(c, 7.5, -11, 5.5, 11, 2.7); c.fill(); c.stroke();
        rr(c, -4.5, -16, 9, 27, 4.5); c.fill(); c.stroke();
        c.strokeStyle = 'rgba(205,235,160,0.4)'; c.lineWidth = 1;
        c.beginPath(); c.moveTo(-1, -13); c.lineTo(-1, 8); c.moveTo(2, -12); c.lineTo(2, 8); c.stroke();
        if (r() < 0.5) { c.fillStyle = '#e8627a'; circ(c, 0, -16, 2.3); c.fill(); }
        break;
      }
      case 'wreck': {
        c.rotate((r() - 0.5) * 1.8);
        c.fillStyle = 'rgba(0,0,0,0.28)'; rr(c, -13, -6, 30, 18, 3); c.fill();
        c.fillStyle = '#5e5148'; rr(c, -15, -9, 30, 18, 3); c.fill(); c.strokeStyle = '#27201c'; c.lineWidth = 1.5; c.stroke();
        c.fillStyle = '#1f1a17'; c.fillRect(-7, -7, 11, 14);
        c.fillStyle = '#74655a'; c.fillRect(6, -7, 7, 14);
        c.fillStyle = 'rgba(146,96,62,0.7)';
        for (let i = 0; i < 6; i++) { circ(c, -13 + r() * 26, -7 + r() * 14, 1 + r() * 2.4); c.fill(); }
        break;
      }
      case 'tires': {
        for (const [x, y] of [[-6, 4], [7, 5], [0, -5]]) {
          c.fillStyle = 'rgba(0,0,0,0.25)'; circ(c, x + 2, y + 3, 8.5); c.fill();
          c.fillStyle = '#211d1b'; circ(c, x, y, 8.5); c.fill();
          c.strokeStyle = '#3b3531'; c.lineWidth = 1.6; c.setLineDash([2.5, 2.5]); circ(c, x, y, 6.6); c.stroke(); c.setLineDash([]);
          c.fillStyle = '#8f6f46'; circ(c, x, y, 3.6); c.fill();
        }
        break;
      }
      case 'bones': {
        c.rotate((r() - 0.5) * 2);
        c.strokeStyle = '#e9dfc8'; c.lineWidth = 1.7;
        c.beginPath(); c.moveTo(-11, 0); c.lineTo(6, 0); c.stroke();
        for (let i = 0; i < 4; i++) { c.beginPath(); c.arc(-8 + i * 4, 0, 5.5, Math.PI * 1.15, Math.PI * 1.85); c.stroke(); c.beginPath(); c.arc(-8 + i * 4, 0, 5.5, Math.PI * 0.15, Math.PI * 0.85); c.stroke(); }
        c.fillStyle = '#efe6d0'; circ(c, 11, 0, 4.6); c.fill();
        c.fillStyle = '#3a2a1c'; circ(c, 12.5, -1.6, 1.1); c.fill(); circ(c, 12.5, 1.6, 1.1); c.fill();
        break;
      }
    }
    c.restore();
  }

  function drawGate(c, map) {
    // drawn for a gate on the left edge; a vertical board swaps x and y, which puts it on the top edge
    c.save();
    if (map.vert) c.transform(0, 1, 1, 0, map.spawn.x, 0); else c.translate(0, map.spawn.y);
    const y = 0;
    c.strokeStyle = '#7a1f16'; c.lineWidth = 3; c.setLineDash([7, 5]);
    c.beginPath(); c.moveTo(13, y - 25); c.lineTo(13, y + 25); c.stroke(); c.setLineDash([]);
    for (const sy of [-1, 1]) {
      c.save(); c.translate(13, y + sy * 38);
      c.fillStyle = 'rgba(0,0,0,0.3)'; c.fillRect(-10, -9, 27, 27);
      for (let i = 0; i < 4; i++) {
        const a = i * (TAU / 4) + 0.785;
        c.fillStyle = '#9a9c9e';
        tri(c, Math.cos(a) * 21, Math.sin(a) * 21, Math.cos(a + 0.35) * 12, Math.sin(a + 0.35) * 12, Math.cos(a - 0.35) * 12, Math.sin(a - 0.35) * 12); c.fill();
      }
      c.fillStyle = '#4a3324'; rr(c, -13, -13, 26, 26, 3); c.fill(); c.strokeStyle = '#231710'; c.lineWidth = 2; c.stroke();
      c.fillStyle = '#6b4a33'; c.fillRect(-8, -8, 16, 16);
      c.strokeStyle = '#3a271a'; c.lineWidth = 1.5; c.beginPath(); c.moveTo(-8, -8); c.lineTo(8, 8); c.moveTo(8, -8); c.lineTo(-8, 8); c.stroke();
      c.fillStyle = '#b02a1e'; tri(c, 0, 0, 22, -4 * sy, 4, -11 * sy); c.fill();
      c.fillStyle = '#1c130d'; circ(c, 0, 0, 2.5); c.fill();
      c.restore();
    }
    c.restore();
  }

  function depotWall(c, x, y, S) {
    c.beginPath();
    c.moveTo(x - S, y - 24); c.lineTo(x - S, y - S + 10);
    c.quadraticCurveTo(x - S, y - S, x - S + 10, y - S); c.lineTo(x + S - 10, y - S);
    c.quadraticCurveTo(x + S, y - S, x + S, y - S + 10); c.lineTo(x + S, y + S - 10);
    c.quadraticCurveTo(x + S, y + S, x + S - 10, y + S); c.lineTo(x - S + 10, y + S);
    c.quadraticCurveTo(x - S, y + S, x - S, y + S - 10); c.lineTo(x - S, y + 24);
  }
  function drawDepot(c, map, r) {
    const x = map.depot.x, y = map.depot.y, S = 58;
    c.fillStyle = 'rgba(0,0,0,0.25)'; rr(c, x - S + 4, y - S + 6, S * 2, S * 2, 10); c.fill();
    c.fillStyle = '#8c6b44'; rr(c, x - S, y - S, S * 2, S * 2, 10); c.fill();
    for (let i = 0; i < 7; i++) { c.fillStyle = 'rgba(30,20,15,0.22)'; ell(c, x - 40 + r() * 80, y - 40 + r() * 80, 4 + r() * 9, 3 + r() * 6); c.fill(); }
    // wall with its door on the west side; a vertical board swaps x and y, which turns the door to the north
    c.save();
    if (map.vert) c.transform(0, 1, 1, 0, x, y); else c.translate(x, y);
    c.lineCap = 'butt';
    depotWall(c, 0, 0, S); c.strokeStyle = '#33231a'; c.lineWidth = 10; c.stroke();
    depotWall(c, 0, 0, S); c.strokeStyle = '#74503a'; c.lineWidth = 6; c.setLineDash([6, 3]); c.stroke(); c.setLineDash([]);
    for (const [px, py] of [[-S, -S], [S, -S], [S, S], [-S, S], [-S, -24], [-S, 24]]) {
      c.fillStyle = '#2a1c14'; circ(c, px, py, 7); c.fill();
      c.fillStyle = '#8e9092'; circ(c, px, py, 3.5); c.fill();
    }
    c.restore();
    c.fillStyle = 'rgba(45,28,16,0.6)'; c.font = 'bold 13px Impact, "Arial Narrow", sans-serif'; c.textAlign = 'center';
    if (map.vert) c.fillText('F U E L', x, y + S - 9); else c.fillText('F U E L', x + 6, y - S + 22);
  }

  R.buildBackground = function (map) {
    syncBoard();
    const FW = WORLD_W + PAD * 2, FH = WORLD_H + PAD * 2; // the painted area: the board plus a margin of open desert
    const AREA = (FW * FH) / (1760 * 960);               // detail counts below were tuned on a 1760 x 960 field
    bg = document.createElement('canvas');
    bg.width = FW * BGS; bg.height = FH * BGS;
    const c = bg.getContext('2d');
    c.scale(BGS, BGS); c.translate(PAD, PAD);
    const r = W.rng(map.seed + 99);
    const rx = () => -PAD + r() * FW, ry = () => -PAD + r() * FH;
    const g = c.createLinearGradient(-PAD, -PAD, WORLD_W + PAD, WORLD_H + PAD);
    g.addColorStop(0, '#d3aa69'); g.addColorStop(0.5, '#c79b5c'); g.addColorStop(1, '#b98a4e');
    c.fillStyle = g; c.fillRect(-PAD, -PAD, FW, FH);
    for (let i = 0; i < 170 * AREA; i++) {
      const x = rx(), y = ry(), rad = 50 + r() * 210;
      const gg = c.createRadialGradient(x, y, 0, x, y, rad);
      gg.addColorStop(0, r() < 0.5 ? 'rgba(242,214,156,0.17)' : 'rgba(108,68,28,0.14)');
      gg.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = gg; c.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    c.lineWidth = 1.2; c.lineCap = 'round';
    for (let i = 0; i < 110 * AREA; i++) {
      const x = rx(), y = ry(), len = 60 + r() * 240, amp = 2 + r() * 4, ph = r() * 6;
      for (const [oy, col] of [[0, 'rgba(255,236,192,0.17)'], [2.5, 'rgba(90,55,20,0.12)']]) {
        c.beginPath();
        for (let k = 0; k <= len; k += 8) { const yy = y + oy + Math.sin(k / 22 + ph) * amp; if (k) c.lineTo(x + k, yy); else c.moveTo(x + k, yy); }
        c.strokeStyle = col; c.stroke();
      }
    }
    for (let i = 0; i < 15000 * AREA; i++) {
      c.fillStyle = r() < 0.5 ? 'rgba(80,50,20,0.17)' : 'rgba(255,240,200,0.17)';
      c.fillRect(rx(), ry(), 1 + r() * 1.5, 1 + r() * 1.5);
    }
    c.strokeStyle = 'rgba(70,42,18,0.3)'; c.lineWidth = 1;
    for (let i = 0; i < 34 * AREA; i++) { // dry cracks
      const x = rx(), y = ry();
      for (let b = 0; b < 3; b++) {
        let a = r() * TAU, px = x, py = y;
        c.beginPath(); c.moveTo(px, py);
        for (let k = 0; k < 5; k++) { a += (r() - 0.5) * 1.3; px += Math.cos(a) * (5 + r() * 9); py += Math.sin(a) * (5 + r() * 9); c.lineTo(px, py); }
        c.stroke();
      }
    }
    for (const f of map.features) drawFeature(c, f);
    for (const d of map.decor) drawDecor(c, d);
    drawGate(c, map);
    drawDepot(c, map, r);
    // the margin is out of bounds: a shade darker, with a faint line where the board ends
    c.fillStyle = 'rgba(52,28,10,0.3)';
    c.fillRect(-PAD, -PAD, FW, PAD); c.fillRect(-PAD, WORLD_H, FW, PAD);
    c.fillRect(-PAD, 0, PAD, WORLD_H); c.fillRect(WORLD_W, 0, PAD, WORLD_H);
    c.strokeStyle = 'rgba(60,34,14,0.35)'; c.lineWidth = 2; c.setLineDash([10, 8]); c.strokeRect(0, 0, WORLD_W, WORLD_H); c.setLineDash([]);
    const big = Math.max(WORLD_W, WORLD_H), small = Math.min(WORLD_W, WORLD_H);
    const vg = c.createRadialGradient(WORLD_W / 2, WORLD_H / 2, small * 0.5, WORLD_W / 2, WORLD_H / 2, big * 0.75);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(60,30,10,0.26)');
    c.fillStyle = vg; c.fillRect(-PAD, -PAD, FW, FH);
  };
  R.reset = function () { vfx.length = 0; ground.length = 0; parts.length = 0; };

  /* =========================================================== towers */
  function towerBase(c, col) {
    c.fillStyle = 'rgba(0,0,0,0.28)'; ell(c, 2, 4, 17, 15); c.fill();
    c.fillStyle = '#25211e'; circ(c, 0, 0, 16); c.fill();
    c.strokeStyle = '#3d3733'; c.lineWidth = 2; c.setLineDash([3, 3]); circ(c, 0, 0, 14.2); c.stroke(); c.setLineDash([]);
    c.fillStyle = '#6b4a33'; circ(c, 0, 0, 11.5); c.fill();
    c.strokeStyle = col; c.lineWidth = 2; circ(c, 0, 0, 11.5); c.stroke();
    c.fillStyle = '#2b201a';
    for (let i = 0; i < 6; i++) { const a = (i * TAU) / 6; c.fillRect(Math.cos(a) * 8.6 - 1, Math.sin(a) * 8.6 - 1, 2, 2); }
  }
  function muzzle(c, x, y, s) {
    c.fillStyle = '#fff3b0';
    c.beginPath(); c.moveTo(x, y - s * 0.5); c.lineTo(x + s * 1.6, y); c.lineTo(x, y + s * 0.5); c.lineTo(x + s * 0.3, y); c.closePath(); c.fill();
    c.fillStyle = 'rgba(255,170,60,0.8)'; circ(c, x + s * 0.3, y, s * 0.55); c.fill();
  }
  const TURRET = {
    rattler(c, tw) {
      const k = tw.flash > 0 ? -1.5 : 0;
      c.fillStyle = '#2b2d2f'; c.fillRect(4 + k, -4.4, 15, 2.8); c.fillRect(4 + k, 1.6, 15, 2.8);
      c.fillStyle = '#7d8288'; rr(c, -8, -6.5, 14, 13, 2.5); c.fill(); c.strokeStyle = '#2a2c2e'; c.lineWidth = 1; c.stroke();
      c.fillStyle = '#5c6b3a'; c.fillRect(-7, -11, 8, 5.5);
      c.fillStyle = '#d6a23c'; c.fillRect(-5.5, -6, 5, 2.2);
      if (tw.flash > 0) { muzzle(c, 19, -3, 4); muzzle(c, 19, 3, 4); }
    },
    boomer(c, tw) {
      const k = tw.flash > 0 ? -3 : 0;
      c.fillStyle = '#33302d'; rr(c, 2 + k, -5.5, 18, 11, 2); c.fill();
      c.fillStyle = '#1b1917'; c.fillRect(17 + k, -6.8, 3.6, 13.6);
      c.fillStyle = '#a3472b'; circ(c, -2, 0, 9.5); c.fill(); c.strokeStyle = '#4d1e12'; c.lineWidth = 1.2; c.stroke();
      c.strokeStyle = '#e0b040'; c.lineWidth = 1.6; c.beginPath(); c.moveTo(-9, -3.2); c.lineTo(5, -3.2); c.moveTo(-9, 3.2); c.lineTo(5, 3.2); c.stroke();
      if (tw.flash > 0) muzzle(c, 20, 0, 7);
    },
    tar(c, tw) {
      c.fillStyle = '#4b4650'; c.fillRect(5, -2.6, 13, 5.2);
      c.fillStyle = '#16141a'; c.fillRect(16, -3.6, 3.5, 7.2);
      c.fillStyle = '#1a181d'; circ(c, -2, 0, 9); c.fill(); c.strokeStyle = '#57505e'; c.lineWidth = 1.4; c.stroke();
      c.strokeStyle = 'rgba(255,255,255,0.28)'; c.lineWidth = 1.6; c.beginPath(); c.arc(-2, 0, 6, 3.5, 4.8); c.stroke();
      c.fillStyle = '#0c0b0e'; circ(c, 21, tw.flash > 0 ? 0 : 0.8, 2); c.fill();
    },
    venom(c, tw) {
      c.fillStyle = '#9a6a3a'; c.fillRect(5, -2.2, 12, 4.4);
      c.fillStyle = '#5a3a1e'; c.fillRect(15, -3.4, 3, 6.8);
      const g = c.createRadialGradient(-4, -3, 1, -2, 0, 9);
      g.addColorStop(0, '#d8ffb0'); g.addColorStop(0.5, '#7ed957'); g.addColorStop(1, '#2f7a2a');
      c.fillStyle = g; circ(c, -2, 0, 8.8); c.fill(); c.strokeStyle = '#1e4a1c'; c.lineWidth = 1.2; c.stroke();
      c.fillStyle = 'rgba(235,255,210,0.75)'; circ(c, -5, 2, 1.4); c.fill(); circ(c, 0, -3, 1); c.fill(); circ(c, 1.5, 3, 0.9); c.fill();
    },
    longshot(c, tw) {
      const k = tw.flash > 0 ? -2.5 : 0;
      c.fillStyle = '#232527'; c.fillRect(-2 + k, -1.7, 29, 3.4);
      c.fillStyle = '#8e9296'; c.fillRect(22 + k, -2.6, 5, 5.2);
      c.fillStyle = '#6b4a2c'; rr(c, -11 + k, -4, 12, 8, 2); c.fill(); c.strokeStyle = '#2f1f12'; c.lineWidth = 1; c.stroke();
      c.fillStyle = '#3c4a55'; c.fillRect(1 + k, -5.2, 9, 2.6);
      c.fillStyle = '#9fd8e8'; c.fillRect(9 + k, -5.2, 1.6, 2.6);
      if (tw.flash > 0) muzzle(c, 27, 0, 5);
    },
    scorcher(c, tw) {
      c.fillStyle = '#34302d'; c.fillRect(0, -2.6, 16, 5.2);
      c.fillStyle = '#1a1816'; c.fillRect(14, -3.8, 4, 7.6);
      c.fillStyle = '#c23a22'; c.strokeStyle = '#5a170d'; c.lineWidth = 1.1;
      circ(c, -5, -5, 5.2); c.fill(); c.stroke(); circ(c, -5, 5, 5.2); c.fill(); c.stroke();
      c.fillStyle = '#e8c63a'; c.fillRect(-7, -6, 4, 1.6); c.fillRect(-7, 4, 4, 1.6);
      c.fillStyle = '#ffb02e'; circ(c, 19.5, 0, tw.flash > 0 ? 3 : 1.7); c.fill();
    },
    lobber(c, tw) {
      const fired = tw.flash > 0;
      c.fillStyle = '#6e5333'; c.strokeStyle = '#34240f'; c.lineWidth = 1;
      rr(c, -12, -9.5, 22, 3.6, 1.2); c.fill(); c.stroke();
      rr(c, -12, 5.9, 22, 3.6, 1.2); c.fill(); c.stroke();
      c.fillStyle = '#3a3532'; c.fillRect(-3, -8, 3.4, 16);
      const tip = fired ? 15 : -13;
      c.strokeStyle = '#8a6a40'; c.lineWidth = 4; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-1, 0); c.lineTo(tip, 0); c.stroke();
      c.fillStyle = '#4a4440'; circ(c, tip, 0, 5.2); c.fill(); c.strokeStyle = '#1f1c1a'; c.lineWidth = 1.2; c.stroke();
      if (!fired) { c.fillStyle = '#8b4a2b'; circ(c, tip, 0, 3); c.fill(); }
    },
    arc(c, tw, t) {
      c.strokeStyle = '#b87333'; c.lineWidth = 2.4; circ(c, 0, 0, 9.5); c.stroke();
      c.strokeStyle = '#d99a52'; c.lineWidth = 2; circ(c, 0, 0, 6.2); c.stroke();
      c.fillStyle = '#2b2622'; circ(c, 0, 0, 4.4); c.fill();
      const p = 0.6 + 0.4 * Math.sin(t * 9);
      c.fillStyle = tw.flash > 0 ? '#ffffff' : `rgba(127,231,255,${p})`; circ(c, 0, 0, tw.flash > 0 ? 4.4 : 3.1); c.fill();
      if (tw.flash > 0) {
        c.strokeStyle = 'rgba(190,245,255,0.9)'; c.lineWidth = 1.2;
        for (let i = 0; i < 4; i++) { const a = Math.random() * TAU; c.beginPath(); c.moveTo(Math.cos(a) * 4, Math.sin(a) * 4); c.lineTo(Math.cos(a + 0.4) * 11, Math.sin(a + 0.4) * 11); c.stroke(); }
      }
    },
  };
  // A wall of sandbags: two courses of fat burlap sacks, the top one offset like brickwork.
  function sandbag(c, x, y, w, h, shade) {
    c.fillStyle = 'rgba(0,0,0,0.22)'; rr(c, x + 1, y + 2, w, h, h * 0.45); c.fill();
    c.fillStyle = shade; rr(c, x, y, w, h, h * 0.45); c.fill();
    c.strokeStyle = 'rgba(70,50,26,0.75)'; c.lineWidth = 1.1; c.stroke();
    c.strokeStyle = 'rgba(255,240,205,0.35)'; c.lineWidth = 1.2; c.lineCap = 'round'; // light catching the top of the sack
    c.beginPath(); c.moveTo(x + w * 0.22, y + h * 0.3); c.lineTo(x + w * 0.7, y + h * 0.3); c.stroke();
    c.strokeStyle = 'rgba(70,50,26,0.5)'; c.lineWidth = 1; // tied-off ends
    c.beginPath(); c.moveTo(x + 2.5, y + h * 0.3); c.lineTo(x + 2.5, y + h * 0.7); c.moveTo(x + w - 2.5, y + h * 0.3); c.lineTo(x + w - 2.5, y + h * 0.7); c.stroke();
  }
  function drawWall(c, tw) {
    const v = ((((tw.cx || 0) * 7 + (tw.cy || 0) * 13) % 4) + 4) % 4;
    const tones = ['#b89a68', '#c2a674', '#ad8f5f', '#bb9f6e'];
    c.fillStyle = 'rgba(0,0,0,0.28)'; rr(c, -16, -13, 36, 35, 6); c.fill();
    c.fillStyle = '#7d6744'; rr(c, -18.5, -18.5, 37, 37, 6); c.fill(); // the packed base the sacks sit on
    // bottom course: three rows of two sacks filling the tile
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 2; col++) sandbag(c, -18 + col * 18, -18 + row * 12, 18, 12.5, tones[(v + row + col) % 4]);
    }
    // top course, offset by half a sack so the joints do not line up
    for (let row = 0; row < 2; row++) {
      sandbag(c, -9, -13.5 + row * 12, 18, 12.5, tones[(v + row + 2) % 4]);
      sandbag(c, -19, -13.5 + row * 12, 9.5, 12.5, tones[(v + row + 1) % 4]);
      sandbag(c, 9.5, -13.5 + row * 12, 9.5, 12.5, tones[(v + row + 3) % 4]);
    }
    if (v === 1) { c.fillStyle = 'rgba(92,66,36,0.45)'; ell(c, 4, 2, 5, 3); c.fill(); } // a patch
  }
  // A piece as it stands on the map: tile-sized slab of junk under every gun (so a row of towers reads as
  // the wall it is), then the sprite scaled up to fill the tile.
  function drawPlaced(c, tw, t, icon) {
    const wall = TOWERS[tw.type].kind === 'wall', k = wall ? WALL_S : TOWER_S;
    if (!wall) {
      c.fillStyle = 'rgba(58,40,24,0.6)'; rr(c, -20, -20, 40, 40, 6); c.fill();
      c.strokeStyle = 'rgba(25,16,8,0.45)'; c.lineWidth = 1.2; c.stroke();
    }
    c.save(); c.scale(k, k);
    drawTower(c, tw, t, icon);
    c.restore();
  }
  function drawTower(c, tw, t, icon) {
    const d = TOWERS[tw.type];
    if (d.kind === 'wall') { drawWall(c, tw); return; }
    towerBase(c, d.color);
    c.save();
    if (tw.type !== 'arc') c.rotate(tw.angle);
    TURRET[tw.type](c, tw, t);
    c.restore();
    if (icon) return;
    const lv = tw.lv[0] + tw.lv[1] + tw.lv[2] + tw.lv[3] + tw.lv[4];
    if (lv > 0) {
      const txt = String(lv), w = Math.max(11, 5 + txt.length * 5.2);
      c.fillStyle = 'rgba(20,14,9,0.9)'; rr(c, 14 - w, 7, w, 10.5, 3); c.fill();
      c.fillStyle = '#ffd76a'; c.font = 'bold 8.5px "Courier New", monospace'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(txt, 14 - w / 2, 12.6);
    }
    if (tw.down > 0) {
      c.fillStyle = 'rgba(15,10,8,0.6)'; circ(c, 0, 0, 16); c.fill();
      c.strokeStyle = '#ff5a44'; c.lineWidth = 3; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-6, -6); c.lineTo(6, 6); c.moveTo(6, -6); c.lineTo(-6, 6); c.stroke();
      c.strokeStyle = '#ffd76a'; c.lineWidth = 2.2;
      c.beginPath(); c.arc(0, 0, 17.5, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - tw.down / W.KO_TIME)); c.stroke();
    } else if (tw.hp < tw.s.maxHp * 0.995) {
      const f = Math.max(0, tw.hp / tw.s.maxHp);
      c.fillStyle = 'rgba(20,14,9,0.85)'; c.fillRect(-13, -22, 26, 4);
      c.fillStyle = f > 0.5 ? '#8fbf4a' : f > 0.25 ? '#e8b21e' : '#d2432f'; c.fillRect(-12, -21, 24 * f, 2);
    }
  }

  /* ========================================================== enemies */
  function walker(c, t, e, s, pace, body, head) {
    const sw = Math.sin(t * pace + e.id * 1.7) * s * 0.5;
    c.fillStyle = '#2a1d12';
    ell(c, sw, -s * 0.42, s * 0.42, s * 0.26); c.fill();
    ell(c, -sw, s * 0.42, s * 0.42, s * 0.26); c.fill();
    c.fillStyle = body; c.strokeStyle = 'rgba(20,12,6,0.75)'; c.lineWidth = 1;
    ell(c, 0, 0, s * 0.58, s); c.fill(); c.stroke();
    c.fillStyle = head; circ(c, s * 0.12, 0, s * 0.47); c.fill(); c.stroke();
  }
  function wheels(c, list) {
    c.fillStyle = '#17140f';
    for (const w of list) { rr(c, w[0] - w[2] / 2, w[1] - w[3] / 2, w[2], w[3], 1.5); c.fill(); }
  }
  function gun(c, x, y, a, len, rad) {
    c.save(); c.translate(x, y); c.rotate(a);
    c.fillStyle = '#1c1a18'; c.fillRect(0, -1.6, len, 3.2);
    c.fillStyle = '#4a4744'; circ(c, 0, 0, rad); c.fill(); c.strokeStyle = '#141210'; c.lineWidth = 1; c.stroke();
    c.restore();
  }
  const BODY = {
    scav(c, e, t) {
      walker(c, t, e, 7, 9, '#7d6245', '#caa27a');
      c.fillStyle = '#2b2118'; c.fillRect(1.8, -3.2, 2, 6.4);
      c.strokeStyle = '#4a4744'; c.lineWidth = 2; c.lineCap = 'round'; c.beginPath(); c.moveTo(1, 6.5); c.lineTo(9, 8.5); c.stroke();
    },
    runner(c, e, t) {
      walker(c, t, e, 6, 17, '#9a3324', '#d0a37c');
      c.strokeStyle = '#f2c230'; c.lineWidth = 2; c.lineCap = 'butt'; c.beginPath(); c.moveTo(-2.5, 0); c.lineTo(3.5, 0); c.stroke();
    },
    slinger(c, e, t) {
      walker(c, t, e, 7, 8, '#55633c', '#c79f78');
      c.fillStyle = '#39452a'; c.beginPath(); c.arc(0.8, 0, 3.4, Math.PI * 0.5, Math.PI * 1.5); c.fill();
      c.strokeStyle = '#1d1b19'; c.lineWidth = 2.2; c.lineCap = 'butt'; c.beginPath(); c.moveTo(0, 4.5); c.lineTo(13, 4.5); c.stroke();
      c.fillStyle = '#7ed957'; c.fillRect(2.6, -2.4, 1.6, 4.8);
    },
    brute(c, e, t) {
      c.fillStyle = '#8e9092';
      tri(c, -3, -9, 3, -9, 0, -15); c.fill(); tri(c, -3, 9, 3, 9, 0, 15); c.fill();
      walker(c, t, e, 10.5, 6, '#3f3b37', '#8c8f92');
      c.fillStyle = '#1a1816'; c.fillRect(3.4, -3.2, 1.8, 6.4);
      c.strokeStyle = '#5c4630'; c.lineWidth = 2.6; c.lineCap = 'round'; c.beginPath(); c.moveTo(2, 9.5); c.lineTo(13, 11); c.stroke();
      c.fillStyle = '#55504b'; c.fillRect(11, 7.5, 5, 7);
    },
    warlord(c, e, t) {
      const p = 0.5 + 0.5 * Math.sin(t * 5);
      c.strokeStyle = `rgba(255,70,40,${0.25 + 0.25 * p})`; c.lineWidth = 2; circ(c, 0, 0, 19 + p * 2); c.stroke();
      c.fillStyle = '#6e1414'; c.beginPath(); c.moveTo(-3, -11); c.lineTo(-20, -8); c.lineTo(-17, 0); c.lineTo(-20, 8); c.lineTo(-3, 11); c.closePath(); c.fill();
      walker(c, t, e, 14, 5, '#4a1f1a', '#c9c0aa');
      c.strokeStyle = '#efe6d0'; c.lineWidth = 2.4; c.lineCap = 'round';
      c.beginPath(); c.moveTo(1, -6); c.quadraticCurveTo(4, -13, 10, -12); c.moveTo(1, 6); c.quadraticCurveTo(4, 13, 10, 12); c.stroke();
      c.fillStyle = '#1a1210'; c.fillRect(4.6, -4, 2, 8);
      c.strokeStyle = '#6b6f73'; c.lineWidth = 4; c.lineCap = 'butt'; c.beginPath(); c.arc(0, 0, 16.5, -0.85, 0.85); c.stroke();
      c.strokeStyle = '#b02a1e'; c.lineWidth = 1.4; c.beginPath(); c.arc(0, 0, 16.5, -0.3, 0.3); c.stroke();
    },
    biker(c, e) {
      wheels(c, [[-9, 0, 7, 3.6], [9, 0, 7, 3.6]]);
      c.fillStyle = '#3a3a3a'; c.fillRect(-7, -1.7, 14, 3.4);
      c.strokeStyle = '#8e9092'; c.lineWidth = 1.6; c.beginPath(); c.moveTo(6, -5.5); c.lineTo(6, 5.5); c.stroke();
      c.fillStyle = '#6b4a2f'; ell(c, -1.5, 0, 4.2, 5.4); c.fill(); c.strokeStyle = 'rgba(20,12,6,0.75)'; c.lineWidth = 1; c.stroke();
      c.fillStyle = '#2b2b2b'; circ(c, 0.5, 0, 3.1); c.fill();
      c.fillStyle = '#ff9a3a'; circ(c, -13.5, 0, 1.6); c.fill();
    },
    buggy(c, e) {
      wheels(c, [[-9, -9, 8, 4.5], [-9, 9, 8, 4.5], [9, -9, 8, 4.5], [9, 9, 8, 4.5]]);
      c.fillStyle = '#b5642c'; rr(c, -13, -7, 26, 14, 3); c.fill(); c.strokeStyle = '#4e260f'; c.lineWidth = 1.2; c.stroke();
      c.fillStyle = '#8a4a20'; c.fillRect(4, -5.5, 8, 11);
      c.fillStyle = '#3c3a38'; c.fillRect(-13, -4, 5, 8);
      c.fillStyle = '#c9a27a'; circ(c, -3, -2.5, 2.6); c.fill(); circ(c, -3, 3, 2.3); c.fill();
      c.strokeStyle = '#26221f'; c.lineWidth = 1.5; c.strokeRect(-8, -6, 11, 12);
      c.fillStyle = '#9a9c9e'; tri(c, 13, -6, 17, -4, 13, -2); c.fill(); tri(c, 13, 2, 17, 4, 13, 6); c.fill();
    },
    hauler(c, e) {
      wheels(c, [[-20, -11, 9, 4.5], [-20, 11, 9, 4.5], [-8, -11, 9, 4.5], [-8, 11, 9, 4.5], [14, -10.5, 9, 4.5], [14, 10.5, 9, 4.5]]);
      c.fillStyle = '#6a5a4a'; rr(c, -27, -10, 34, 20, 2); c.fill(); c.strokeStyle = '#2a2018'; c.lineWidth = 1.3; c.stroke();
      c.strokeStyle = 'rgba(30,20,12,0.6)'; c.lineWidth = 1; c.beginPath();
      for (const x of [-19, -11, -3]) { c.moveTo(x, -10); c.lineTo(x, 10); } c.stroke();
      c.fillStyle = 'rgba(150,80,40,0.55)'; c.fillRect(-25, -8, 5, 4); c.fillRect(-9, 3, 6, 5);
      c.fillStyle = '#7b2a1e'; rr(c, 8, -9, 15, 18, 3); c.fill(); c.strokeStyle = '#2f0f0a'; c.stroke();
      c.fillStyle = '#16120f'; c.fillRect(17.5, -6.5, 3, 13);
      c.fillStyle = '#8e9092'; tri(c, 23, -10, 29, 0, 23, 10); c.fill();
      gun(c, -12, 0, e.aim - e.rot, 11, 4.6);
    },
    dread(c, e, t) {
      wheels(c, [[-34, -17, 12, 6], [-34, 17, 12, 6], [-19, -17, 12, 6], [-19, 17, 12, 6], [6, -17, 12, 6], [6, 17, 12, 6], [23, -16.5, 12, 6], [23, 16.5, 12, 6]]);
      c.fillStyle = '#9a9c9e';
      for (const x of [-34, -22, -10, 2]) { tri(c, x, -15, x + 6, -15, x + 3, -21); c.fill(); tri(c, x, 15, x + 6, 15, x + 3, 21); c.fill(); }
      c.fillStyle = '#3c3836'; rr(c, -42, -15, 66, 30, 3); c.fill(); c.strokeStyle = '#161311'; c.lineWidth = 1.5; c.stroke();
      c.fillStyle = '#55504b'; c.fillRect(-38, -12, 14, 24); c.fillRect(-10, -12, 14, 24);
      c.fillStyle = 'rgba(160,80,40,0.5)'; c.fillRect(-36, -10, 6, 5); c.fillRect(-6, 4, 7, 6);
      c.fillStyle = '#5a1d16'; rr(c, 20, -13.5, 20, 27, 4); c.fill(); c.strokeStyle = '#220b08'; c.stroke();
      c.fillStyle = '#120e0c'; c.fillRect(33, -9.5, 3.5, 19);
      c.fillStyle = '#8e9092'; c.beginPath(); c.moveTo(40, -15); c.lineTo(51, -5); c.lineTo(51, 5); c.lineTo(40, 15); c.closePath(); c.fill(); c.strokeStyle = '#2b2b2b'; c.stroke();
      c.fillStyle = '#efe6d0'; circ(c, 27, 0, 4.4); c.fill();
      c.fillStyle = '#220b08'; circ(c, 28.4, -1.6, 1.1); c.fill(); circ(c, 28.4, 1.6, 1.1); c.fill();
      const fl = 2.4 + Math.sin(t * 30 + e.id) * 0.9;
      for (const y of [-9, 9]) { c.fillStyle = '#1a1715'; circ(c, -40, y, 3.2); c.fill(); c.fillStyle = '#ff9a3a'; circ(c, -40, y, fl * 0.6); c.fill(); }
      gun(c, -17, 0, e.aim - e.rot, 14, 6);
      gun(c, 6, 0, e.aim - e.rot, 14, 6);
    },
  };
  function drawEnemy(c, e, t) {
    const def = ENEMIES[e.type];
    c.fillStyle = 'rgba(0,0,0,0.25)'; ell(c, 1.5, 3, def.r * (def.vehicle ? 1.25 : 0.9), def.r * 0.8); c.fill();
    if (e.slowT > 0) { c.fillStyle = 'rgba(15,12,18,0.5)'; circ(c, 0, 0, def.r * 1.15); c.fill(); }
    c.save(); c.rotate(e.rot);
    BODY[e.type](c, e, t);
    if (e.hit > 0) { c.globalCompositeOperation = 'lighter'; c.fillStyle = 'rgba(255,255,255,0.35)'; circ(c, 0, 0, def.r); c.fill(); }
    c.restore();
    if (e.poisonT > 0) {
      c.fillStyle = 'rgba(126,217,87,0.8)';
      for (let i = 0; i < 3; i++) { const a = t * 3 + i * 2.1 + e.id; circ(c, Math.cos(a) * def.r * 0.8, Math.sin(a) * def.r * 0.8 - 2, 1.7); c.fill(); }
    }
    if (e.burnT > 0) {
      c.fillStyle = 'rgba(255,150,40,0.85)';
      for (let i = 0; i < 2; i++) { const a = t * 11 + i * 3 + e.id; circ(c, Math.cos(a) * def.r * 0.5, -Math.abs(Math.sin(a)) * def.r * 0.7, 2.2); c.fill(); }
    }
    if (e.carry > 0) { // hauling fuel: flag it loudly
      const p = 0.5 + 0.5 * Math.sin(t * 9);
      c.strokeStyle = `rgba(255,80,40,${0.5 + 0.4 * p})`; c.lineWidth = 2; circ(c, 0, 0, def.r + 5 + p * 2.5); c.stroke();
      // walkers lug the barrel behind them so you can still see who has it; vehicles strap it on top
      const back = def.vehicle ? 0 : def.r * 0.95, bx = -Math.cos(e.rot) * back, by = -Math.sin(e.rot) * back;
      barrel(c, bx, by, Math.min(7, 4.5 + def.r * 0.12));
      if (e.carry > 1) badge(c, bx + 10, by - 9, '×' + e.carry);
    }
  }
  function hpBar(c, e) {
    const def = ENEMIES[e.type];
    if (e.hp >= e.maxHp && !def.boss) return;
    const w = def.boss ? Math.max(34, def.r * 2.4) : Math.max(14, def.r * 2.1), h = def.boss ? 4.5 : 3;
    const y = -def.r - (def.boss ? 14 : 8), f = Math.max(0, e.hp / e.maxHp);
    c.fillStyle = 'rgba(20,14,9,0.85)'; c.fillRect(-w / 2 - 1, y - 1, w + 2, h + 2);
    c.fillStyle = def.boss ? '#e8432f' : f > 0.5 ? '#8fbf4a' : f > 0.25 ? '#e8b21e' : '#d2432f';
    c.fillRect(-w / 2, y, w * f, h);
  }

  /* ========================================================= icons */
  const EXTENT = { scav: 11, runner: 10, slinger: 13, brute: 16, biker: 14, buggy: 18, hauler: 30, warlord: 22, dread: 50 };
  function mkIcon(px) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cv = document.createElement('canvas');
    cv.width = cv.height = Math.round(px * dpr); cv.style.width = cv.style.height = px + 'px';
    return [cv, cv.getContext('2d'), px * dpr];
  }
  R.towerIcon = function (type, px) {
    const [cv, c, n] = mkIcon(px);
    c.scale(n / 46, n / 46); c.translate(21, 23);
    drawTower(c, { type, angle: -0.5, flash: 0, down: 0, lv: [0, 0, 0, 0, 0], hp: 1, s: { maxHp: 1 } }, 0, true);
    return cv;
  };
  R.enemyIcon = function (type, px) {
    const [cv, c, n] = mkIcon(px);
    const k = n / (EXTENT[type] * 2.15);
    c.scale(k, k); c.translate(EXTENT[type] * 1.05, EXTENT[type] * 1.08);
    drawEnemy(c, { id: 1, type, rot: 0, aim: -0.6, hit: 0, slowT: 0, poisonT: 0, burnT: 0, hp: 1, maxHp: 1 }, 0.3);
    return cv;
  };

  /* ====================================================== effects */
  function spark(x, y, n, k) {
    for (let i = 0; i < n && parts.length < 600; i++) {
      const a = Math.random() * TAU, v = 60 + Math.random() * 160;
      parts.push({ k: k || 0, x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0, T: 0.2 + Math.random() * 0.25, r: 2 + Math.random() * 3 });
    }
  }
  function puff(x, y, n, k, r) {
    for (let i = 0; i < n && parts.length < 600; i++) {
      const a = Math.random() * TAU, v = 8 + Math.random() * 22;
      parts.push({ k, x: x + Math.cos(a) * 4, y: y + Math.sin(a) * 4, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 8, t: 0, T: 0.5 + Math.random() * 0.5, r: r * (0.6 + Math.random() * 0.7) });
    }
  }
  function consume(s) {
    const q = s.fx;
    for (let i = 0; i < q.length; i++) {
      const f = q[i];
      if (vfx.length > 450 && f.k !== 'steal' && f.k !== 'grab' && f.k !== 'recover') continue;
      switch (f.k) {
        case 'tracer':
          vfx.push({ k: 'line', x1: f.x1 + Math.cos(f.a) * 18 * TOWER_S, y1: f.y1 + Math.sin(f.a) * 18 * TOWER_S, x2: f.x2, y2: f.y2, t: 0, T: 0.06, w: 2, col: '255,226,150' });
          snd('shot'); break;
        case 'rail':
          vfx.push({ k: 'line', x1: f.x1 + Math.cos(f.a) * 26 * TOWER_S, y1: f.y1 + Math.sin(f.a) * 26 * TOWER_S, x2: f.x2, y2: f.y2, t: 0, T: 0.3, w: 4, col: '170,235,255' });
          spark(f.x2, f.y2, 6); snd('rail'); break;
        case 'thump': snd('thump'); break;
        case 'lobfire': snd(f.pay === 'lobber' ? 'lob' : 'pump'); break;
        case 'boom':
          vfx.push({ k: 'boom', x: f.x, y: f.y, r: f.r, t: 0, T: f.big ? 0.5 : 0.36 });
          ground.push({ k: 'scorch', x: f.x, y: f.y, r: f.r * 0.7, t: 0, T: 7 });
          spark(f.x, f.y, f.big ? 12 : 6); puff(f.x, f.y, f.big ? 5 : 2, 1, f.r * 0.22);
          snd(f.big ? 'bigboom' : 'boom'); break;
        case 'cloud': vfx.push({ k: 'cloud', x: f.x, y: f.y, r: f.r, t: 0, T: 1.2, sd: Math.random() * 9 }); snd('hiss'); break;
        case 'splat': ground.push({ k: 'tar', x: f.x, y: f.y, r: f.r, t: 0, T: 2.6, sd: Math.random() * 9 }); snd('splat'); break;
        case 'arc': vfx.push({ k: 'arc', pts: f.pts, t: 0, T: 0.17 }); snd('zap'); break;
        case 'flame':
          for (let k = 0; k < 2 && parts.length < 600; k++) {
            const a = f.a + (Math.random() * 2 - 1) * f.c * 0.9, v = f.r / 0.38;
            parts.push({ k: 2, x: f.x + Math.cos(f.a) * 18 * TOWER_S, y: f.y + Math.sin(f.a) * 18 * TOWER_S, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0, T: 0.34, r: 5 + Math.random() * 5 });
          }
          snd('flame'); break;
        case 'die': {
          const def = ENEMIES[f.type], er = def.r * ENEMY_S[f.type];
          if (def.vehicle) {
            vfx.push({ k: 'boom', x: f.x, y: f.y, r: er * 1.7, t: 0, T: 0.45 });
            ground.push({ k: 'scorch', x: f.x, y: f.y, r: er * 1.3, t: 0, T: 9 });
            spark(f.x, f.y, 10); puff(f.x, f.y, 4, 1, er * 0.5);
            snd(def.boss ? 'bigboom' : 'boom');
          } else { puff(f.x, f.y, 4, 3, er * 0.6); snd('die'); }
          vfx.push({ k: 'text', x: f.x, y: f.y - er, str: '+' + f.b, col: '#ffd76a', big: !!def.boss, t: 0, T: 0.85 });
          break;
        }
        case 'grab':
          vfx.push({ k: 'text', x: f.x, y: f.y, str: '−' + f.n + ' FUEL TAKEN', col: '#ffb02e', big: true, t: 0, T: 1.6 });
          snd('grab'); break;
        case 'snatch':
          vfx.push({ k: 'text', x: f.x, y: f.y - 14, str: 'SNATCHED', col: '#ffb02e', t: 0, T: 1 });
          snd('grab'); break;
        case 'recover':
          vfx.push({ k: 'text', x: f.x, y: f.y, str: '+' + f.n + ' FUEL BACK', col: '#a8e05f', big: true, t: 0, T: 1.8 });
          snd('recover'); break;
        case 'steal':
          vfx.push({ k: 'text', x: f.x, y: f.y - 40, str: '−' + f.n + ' FUEL LOST', col: '#ff5a44', big: true, t: 0, T: 2.2 });
          snd('steal'); break;
        case 'eshot': snd('eshot'); break;
        case 'thit': spark(f.x, f.y, 3); break;
        case 'ko':
          vfx.push({ k: 'boom', x: f.x, y: f.y, r: 26, t: 0, T: 0.4 });
          vfx.push({ k: 'text', x: f.x, y: f.y - 22, str: 'WRECKED', col: '#ff5a44', t: 0, T: 1.2 });
          puff(f.x, f.y, 5, 1, 7); snd('ko'); break;
      }
    }
    q.length = 0;
  }
  function age(list, dt) {
    let j = 0;
    for (let i = 0; i < list.length; i++) { const o = list[i]; o.t += dt; if (o.t < o.T) list[j++] = o; }
    list.length = j;
  }
  function advance(dt) {
    age(vfx, dt); age(ground, dt);
    let j = 0;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      p.t += dt;
      if (p.t >= p.T) continue;
      p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.k !== 2) { p.vx *= 1 - 3 * dt; p.vy *= 1 - 3 * dt; }
      parts[j++] = p;
    }
    parts.length = j;
  }

  function drawGround(c) {
    for (const g of ground) {
      const u = g.t / g.T;
      if (g.k === 'tar') {
        c.fillStyle = `rgba(18,15,22,${0.6 * (1 - u * u * u)})`;
        for (let i = 0; i < 5; i++) { const a = g.sd + i * 1.3; circ(c, g.x + Math.cos(a) * g.r * 0.4, g.y + Math.sin(a) * g.r * 0.4, g.r * (0.45 + 0.12 * Math.sin(a * 3))); c.fill(); }
        circ(c, g.x, g.y, g.r * 0.62); c.fill();
      } else {
        c.fillStyle = `rgba(35,22,14,${0.28 * (1 - u)})`; circ(c, g.x, g.y, g.r); c.fill();
      }
    }
  }
  // The route raiders will take right now: a worn track on the sand with arrows flowing along it.
  function drawRoute(c, route, clock, alpha, rgb) {
    c.lineCap = 'round'; c.lineJoin = 'round';
    pathStroke(c, route.pts);
    c.strokeStyle = `rgba(70,40,15,${0.22 * alpha})`; c.lineWidth = 30; c.stroke();
    c.strokeStyle = `rgba(${rgb},${0.14 * alpha})`; c.lineWidth = 21; c.stroke();
    const gap = 40, off = (clock * 26) % gap;
    c.beginPath();
    for (let d = off; d < route.len - 4; d += gap) {
      W.pathPos(route, d, P);
      if (P.x < 4) continue;
      const nx = -P.ay * 7, ny = P.ax * 7;
      c.moveTo(P.x - P.ax * 5 + nx, P.y - P.ay * 5 + ny);
      c.lineTo(P.x + P.ax * 4, P.y + P.ay * 4);
      c.lineTo(P.x - P.ax * 5 - nx, P.y - P.ay * 5 - ny);
    }
    c.strokeStyle = `rgba(60,32,10,${alpha * 0.55})`; c.lineWidth = 5.5; c.stroke();
    c.strokeStyle = `rgba(${rgb},${alpha})`; c.lineWidth = 2.8; c.stroke();
  }
  function drawRubble(c, x, y, sd) {
    c.fillStyle = 'rgba(0,0,0,0.25)'; ell(c, x + 2, y + 4, 16, 11); c.fill();
    for (let i = 0; i < 6; i++) {
      const a = sd + i * 1.9, r = 5 + ((sd * 7 + i * 3) % 6);
      c.fillStyle = i % 2 ? '#b89a68' : '#8a7350';
      c.save(); c.translate(x + Math.cos(a) * 8, y + Math.sin(a) * 7); c.rotate(a);
      rr(c, -r, -r * 0.5, r * 2, r, r * 0.4); c.fill(); c.strokeStyle = 'rgba(70,50,26,0.7)'; c.lineWidth = 1; c.stroke();
      c.restore();
    }
    c.fillStyle = 'rgba(214,180,124,0.8)'; ell(c, x - 2, y + 3, 9, 5); c.fill();
  }
  function barrel(c, x, y, r) {
    c.fillStyle = 'rgba(0,0,0,0.3)'; circ(c, x + r * 0.2, y + r * 0.3, r); c.fill();
    c.fillStyle = '#b3402c'; circ(c, x, y, r); c.fill();
    c.strokeStyle = '#5e1c12'; c.lineWidth = r * 0.19; c.stroke();
    c.strokeStyle = '#d97255'; c.lineWidth = r * 0.125; circ(c, x, y, r * 0.62); c.stroke();
    c.fillStyle = '#2a1410'; circ(c, x + r * 0.33, y - r * 0.33, r * 0.18); c.fill();
  }
  function badge(c, x, y, txt) {
    const w = 6 + txt.length * 5.2;
    c.fillStyle = 'rgba(20,14,9,0.9)'; rr(c, x - w / 2, y - 5.2, w, 10.5, 3); c.fill();
    c.fillStyle = '#ffd76a'; c.font = 'bold 8.5px "Courier New", monospace'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(txt, x, y + 0.4);
  }
  function drawBarrels(c, s, clock) {
    const x0 = s.map.depot.x + (s.map.vert ? 0 : 6), y0 = s.map.depot.y + (s.map.vert ? 0 : 8), risk = W.atRisk(s);
    const p = 0.5 + 0.5 * Math.sin(clock * 7);
    for (let i = 0; i < s.maxBarrels; i++) {
      const x = x0 + ((i % 5) - 2) * 19, y = y0 + (((i / 5) | 0) - 1.5) * 19;
      if (i < s.barrels) barrel(c, x, y, 8);
      else if (i < s.barrels + risk) { // taken, but still out there to win back
        c.strokeStyle = `rgba(255,90,50,${0.45 + 0.55 * p})`; c.lineWidth = 2; c.setLineDash([3, 3]);
        circ(c, x, y, 7); c.stroke(); c.setLineDash([]);
      } else { c.strokeStyle = 'rgba(40,25,12,0.4)'; c.lineWidth = 1.5; circ(c, x, y, 7); c.stroke(); }
    }
  }
  function drawDrops(c, s) {
    for (const d of s.drops) {
      barrel(c, d.x, d.y, 9.5);
      c.strokeStyle = 'rgba(20,14,9,0.7)'; c.lineWidth = 3.8; circ(c, d.x, d.y, 15); c.stroke();
      c.strokeStyle = '#a8e05f'; c.lineWidth = 2.2; c.lineCap = 'round'; // fills up as the barrel gets closer to rolling home
      c.beginPath(); c.arc(d.x, d.y, 15, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - Math.max(0, d.t) / W.DROP_TIME)); c.stroke();
      if (d.n > 1) badge(c, d.x + 14, d.y - 14, '×' + d.n);
    }
  }
  function drawShots(c, s) {
    for (const p of s.shots) {
      if (p.k === 'lob') {
        const u = p.t / p.T, x = p.sx + (p.tx - p.sx) * u, y = p.sy + (p.ty - p.sy) * u;
        const h = Math.sin(Math.PI * u) * (26 + Math.hypot(p.tx - p.sx, p.ty - p.sy) * 0.16), k = 1.3 * (1 + Math.sin(Math.PI * u) * 0.5);
        c.fillStyle = 'rgba(0,0,0,0.22)'; ell(c, x, y, 5, 3); c.fill();
        if (p.pay === 'lobber') {
          c.fillStyle = '#4f4a45'; circ(c, x, y - h, 5.5 * k); c.fill();
          c.fillStyle = '#9a5a30'; circ(c, x - 1.5, y - h - 1.5, 2.4 * k); c.fill();
          c.fillStyle = '#ffb02e'; circ(c, x + 3 * k, y - h - 3 * k, 1.6); c.fill();
        } else if (p.pay === 'venom') {
          c.fillStyle = '#2f7a2a'; circ(c, x, y - h, 4.4 * k); c.fill();
          c.fillStyle = '#b6ff8a'; circ(c, x - 1, y - h - 1, 2.2 * k); c.fill();
        } else { c.fillStyle = '#121016'; circ(c, x, y - h, 4.2 * k); c.fill(); }
      } else if (p.k === 'shell') {
        c.fillStyle = '#1c1a18'; circ(c, p.x, p.y, 4.6); c.fill();
        c.fillStyle = 'rgba(255,180,80,0.8)'; circ(c, p.x, p.y, 2.2); c.fill();
      } else {
        c.fillStyle = 'rgba(255,90,50,0.35)'; circ(c, p.x, p.y, p.big ? 8 : 5.5); c.fill();
        c.fillStyle = '#ffb07a'; circ(c, p.x, p.y, p.big ? 4 : 2.8); c.fill();
      }
    }
  }
  function drawParts(c) {
    for (const p of parts) {
      const u = p.t / p.T;
      if (p.k === 1) { c.fillStyle = `rgba(55,50,46,${0.4 * (1 - u)})`; circ(c, p.x, p.y, p.r * (1 + u * 1.6)); c.fill(); }
      else if (p.k === 3) { c.fillStyle = `rgba(190,150,95,${0.5 * (1 - u)})`; circ(c, p.x, p.y, p.r * (1 + u)); c.fill(); }
    }
    c.globalCompositeOperation = 'lighter';
    for (const p of parts) {
      const u = p.t / p.T;
      if (p.k === 0) {
        c.strokeStyle = `rgba(255,220,130,${1 - u})`; c.lineWidth = 1.5;
        c.beginPath(); c.moveTo(p.x, p.y); c.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035); c.stroke();
      } else if (p.k === 2) {
        c.fillStyle = `rgba(255,${(215 - 150 * u) | 0},40,${0.55 * (1 - u)})`; circ(c, p.x, p.y, p.r * (0.6 + u * 1.3)); c.fill();
      }
    }
    c.globalCompositeOperation = 'source-over';
  }
  function drawVfx(c) {
    for (const f of vfx) {
      const u = f.t / f.T;
      switch (f.k) {
        case 'line':
          c.strokeStyle = `rgba(${f.col},${1 - u})`; c.lineWidth = f.w * (1 - u * 0.5); c.lineCap = 'round';
          c.beginPath(); c.moveTo(f.x1, f.y1); c.lineTo(f.x2, f.y2); c.stroke(); break;
        case 'boom': {
          const rad = f.r * (0.35 + 0.65 * (1 - (1 - u) * (1 - u)));
          const g = c.createRadialGradient(f.x, f.y, 0, f.x, f.y, rad);
          g.addColorStop(0, `rgba(255,244,190,${1 - u})`); g.addColorStop(0.45, `rgba(255,140,40,${0.8 * (1 - u)})`); g.addColorStop(1, 'rgba(90,40,20,0)');
          c.fillStyle = g; circ(c, f.x, f.y, rad); c.fill();
          c.strokeStyle = `rgba(255,225,170,${0.55 * (1 - u)})`; c.lineWidth = 2; circ(c, f.x, f.y, rad); c.stroke();
          break;
        }
        case 'cloud':
          c.fillStyle = `rgba(126,217,87,${0.24 * (1 - u)})`;
          for (let i = 0; i < 6; i++) { const a = f.sd + i * 1.05 + u; circ(c, f.x + Math.cos(a) * f.r * 0.45, f.y + Math.sin(a) * f.r * 0.45, f.r * (0.45 + 0.25 * u)); c.fill(); }
          break;
        case 'arc': {
          c.globalCompositeOperation = 'lighter'; c.lineJoin = 'round';
          for (const [w, col] of [[4, `rgba(80,190,255,${0.5 * (1 - u)})`], [1.6, `rgba(235,252,255,${1 - u})`]]) {
            c.strokeStyle = col; c.lineWidth = w; c.beginPath(); c.moveTo(f.pts[0], f.pts[1]);
            for (let i = 2; i < f.pts.length; i += 2) {
              const x0 = f.pts[i - 2], y0 = f.pts[i - 1], x1 = f.pts[i], y1 = f.pts[i + 1];
              for (let k = 1; k <= 3; k++) { const q = k / 4; c.lineTo(x0 + (x1 - x0) * q + (Math.random() - 0.5) * 12, y0 + (y1 - y0) * q + (Math.random() - 0.5) * 12); }
              c.lineTo(x1, y1);
            }
            c.stroke();
          }
          c.globalCompositeOperation = 'source-over';
          break;
        }
      }
    }
  }
  function drawTexts(c) {
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
    for (const f of vfx) {
      if (f.k !== 'text') continue;
      const u = f.t / f.T;
      c.globalAlpha = 1 - u * u;
      c.font = (f.big ? 'bold 17px' : 'bold 11px') + ' Impact, "Arial Narrow", sans-serif';
      c.strokeStyle = 'rgba(20,12,6,0.9)'; c.lineWidth = 3; c.strokeText(f.str, f.x, f.y - 24 * u);
      c.fillStyle = f.col; c.fillText(f.str, f.x, f.y - 24 * u);
    }
    c.globalAlpha = 1;
  }
  function rangeRing(c, x, y, st, ok) {
    if (!(st.range > 0)) return;
    c.fillStyle = ok ? 'rgba(255,240,200,0.10)' : 'rgba(255,80,60,0.10)';
    circ(c, x, y, st.range); c.fill();
    c.strokeStyle = ok ? 'rgba(255,240,200,0.75)' : 'rgba(255,90,70,0.8)'; c.lineWidth = 1.5; c.setLineDash([7, 5]); c.stroke();
    if (st.minRange) { c.strokeStyle = 'rgba(255,90,70,0.6)'; circ(c, x, y, st.minRange); c.stroke(); }
    c.setLineDash([]);
  }

  /* ============================================================= frame */
  const ghost = { type: null, angle: -0.5, flash: 0, down: 0, lv: [0, 0, 0, 0, 0], hp: 1, s: null };
  R.draw = function (c, s, G, dt, clock) {
    const v = G.view, k = v.z * G.dpr;
    syncBoard();
    consume(s);
    advance(dt);
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = '#5a4226'; c.fillRect(0, 0, c.canvas.width, c.canvas.height); // open desert beyond the map edge
    c.setTransform(k, 0, 0, k, -v.x * k, -v.y * k);
    c.drawImage(bg, -PAD, -PAD, WORLD_W + PAD * 2, WORLD_H + PAD * 2);

    drawGround(c);
    // while a piece is being placed, show the route as it would become
    const hv0 = G.hover;
    const pvErr = G.placing && hv0 ? W.placeError(s, hv0.cx, hv0.cy) : 'none';
    const pvRoute = pvErr === null ? W.previewRoute(s, hv0.cx, hv0.cy) : null;
    const rerouted = pvRoute && Math.abs(pvRoute.len - s.nav.route.len) > 0.5;
    drawRoute(c, s.nav.route, clock, rerouted ? 0.3 : s.phase === 'wave' ? 0.55 : 0.9, '255,224,150');
    if (rerouted) drawRoute(c, pvRoute, clock, 0.95, '170,255,140');
    let ri = 0;
    for (const cell of s.rubble) drawRubble(c, ((cell % COLS) + 0.5) * TILE, (((cell / COLS) | 0) + 0.5) * TILE, cell + ri++);

    if (G.placing) { // build grid
      c.strokeStyle = 'rgba(40,24,10,0.14)'; c.lineWidth = 1; c.beginPath();
      for (let x = 0; x <= COLS; x++) { c.moveTo(x * TILE, 0); c.lineTo(x * TILE, WORLD_H); }
      for (let y = 0; y <= ROWS; y++) { c.moveTo(0, y * TILE); c.lineTo(WORLD_W, y * TILE); }
      c.stroke();
    }
    drawBarrels(c, s, clock);
    drawDrops(c, s);

    const t = s.time;
    // a group selection, or what the selection box being dragged would pick
    const pickList = G.box ? G.box.tws : G.multi, pick = pickList && pickList.length ? new Set(pickList) : null;
    for (const tw of s.towers) {
      c.save(); c.translate(tw.x, tw.y);
      drawPlaced(c, tw, t, false);
      if (G.sel === tw || (pick && pick.has(tw))) { c.strokeStyle = '#ffd76a'; c.lineWidth = 2.5; rr(c, -22, -22, 44, 44, 7); c.stroke(); }
      c.restore();
      if (tw.down > 0 && Math.random() < dt * 5) puff(tw.x, tw.y - 4, 1, 1, 5);
    }

    const en = s.enemies;
    for (let pass = 0; pass < 2; pass++) { // bosses on top
      for (let i = 0; i < en.length; i++) {
        const e = en[i];
        if (e.dead || !!ENEMIES[e.type].boss !== !!pass) continue;
        const a = Math.atan2(e.ay, e.ax);
        if (e.rot === undefined) e.rot = a;
        else { let d = a - e.rot; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU; e.rot += d * Math.min(1, dt * 9); }
        const k = ENEMY_S[e.type];
        c.save(); c.translate(e.x, e.y); c.scale(k, k);
        drawEnemy(c, e, t);
        hpBar(c, e);
        c.restore();
        if (ENEMIES[e.type].vehicle && Math.random() < dt * 7) puff(e.x - e.ax * e.r * k, e.y - e.ay * e.r * k, 1, 3, 5);
      }
    }

    drawShots(c, s);
    drawParts(c);
    drawVfx(c);

    const hv = G.hover;
    if (G.sel && !G.sel.sold) rangeRing(c, G.sel.x, G.sel.y, G.sel.s, true);
    if (G.placing && hv) {
      const ok = pvErr === null && s.money >= W.towerCost(s, G.placing);
      const x = (hv.cx + 0.5) * TILE, y = (hv.cy + 0.5) * TILE;
      ghost.type = G.placing; ghost.s = W.calcStats({ type: G.placing, lv: ghost.lv });
      c.fillStyle = ok ? 'rgba(143,191,74,0.3)' : 'rgba(210,67,47,0.35)';
      c.fillRect(hv.cx * TILE, hv.cy * TILE, TILE, TILE);
      rangeRing(c, x, y, ghost.s, ok);
      c.save(); c.translate(x, y); c.globalAlpha = 0.75; drawPlaced(c, ghost, t, true); c.restore();
    } else if (hv && hv.tw && hv.tw !== G.sel && !hv.tw.sold) {
      rangeRing(c, hv.tw.x, hv.tw.y, hv.tw.s, true);
    }
    if (G.box) {
      const b = G.box, x = Math.min(b.x0, b.x1), y = Math.min(b.y0, b.y1), w = Math.abs(b.x1 - b.x0), h = Math.abs(b.y1 - b.y0);
      c.fillStyle = 'rgba(255,215,106,0.12)'; c.fillRect(x, y, w, h);
      c.strokeStyle = 'rgba(255,215,106,0.95)'; c.lineWidth = 1.5 / v.z; c.setLineDash([6 / v.z, 4 / v.z]);
      c.strokeRect(x, y, w, h); c.setLineDash([]);
    }
    drawTexts(c);
  };
})();
