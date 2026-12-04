/* Last Barrel — browser glue: main loop, camera, input, HUD, shop, tower panel, menus, save/share. */
(function () {
  'use strict';
  const W = globalThis.WL, R = W.Render, Sfx = W.Sfx;
  const $ = (id) => document.getElementById(id);
  const LS_SAVE = 'lastbarrel.save.v' + W.SAVE_V, LS_PREF = 'lastbarrel.prefs.v1';
  const STEP = 1 / 60;
  const MODES = ['First', 'Last', 'Strong', 'Weak', 'Near'];
  const MODE_TIPS = ['Furthest along the road', 'Closest to the gate', 'Most health', 'Least health', 'Nearest to the tower'];
  const canvas = $('game'), ctx = canvas.getContext('2d');
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  const G = {
    state: null, started: false, paused: false, wasPaused: false, speed: 1, auto: false, autoT: 0, acc: 0,
    placing: null, sel: null, multi: null, box: null, hover: null, modal: null, overShown: false, score: null, name: '', boardTab: '',
    view: { x: 0, y: 0, z: 1 }, dpr: 1, cw: 1, ch: 1, minZ: 1, fit: true,
  };
  W.G = G; // handy in the console

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* storage unavailable */ } },
  };
  const randSeed = () => ((Math.random() * 2147483646) | 0) + 1;

  // The stylesheet's "small screen" switch: there the two bars are cut down to icons and numbers.
  const compactMQ = window.matchMedia('(max-width: 600px), (max-height: 520px)');
  const compact = () => compactMQ.matches;

  function fmt(n, lim) {
    n = Math.floor(n);
    if (n < (lim || 100000)) return n.toLocaleString('en-US');
    const u = ['k', 'M', 'B', 'T', 'Qa', 'Qi'];
    let i = -1;
    while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
    return n.toFixed(n < 10 ? 2 : n < 100 ? 1 : 0) + u[i];
  }
  const f1 = (v) => (v < 100 ? String(Math.round(v * 10) / 10) : fmt(v));
  function clock(sec) {
    sec = Math.floor(sec);
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (h ? h + 'h ' : '') + m + 'm ' + String(s).padStart(2, '0') + 's';
  }

  /* ------------------------------------------------------------ toast */
  let toastT = 0;
  function toast(msg, bad) {
    const el = $('toast');
    el.textContent = msg;
    el.className = 'show' + (bad ? ' bad' : '');
    clearTimeout(toastT);
    toastT = setTimeout(() => { el.className = bad ? 'bad' : ''; }, 2800);
  }

  /* ----------------------------------------------------------- camera */
  function clampView() {
    const v = G.view, vw = G.cw / v.z, vh = G.ch / v.z;
    v.x = vw >= W.WORLD_W ? (W.WORLD_W - vw) / 2 : clamp(v.x, 0, W.WORLD_W - vw);
    v.y = vh >= W.WORLD_H ? (W.WORLD_H - vh) / 2 : clamp(v.y, 0, W.WORLD_H - vh);
  }
  let refitting = false;
  function resize() {
    const r = canvas.getBoundingClientRect();
    G.dpr = Math.min(2, window.devicePixelRatio || 1);
    G.cw = Math.max(1, r.width); G.ch = Math.max(1, r.height);
    canvas.width = Math.round(G.cw * G.dpr); canvas.height = Math.round(G.ch * G.dpr);
    // Before a run starts nothing is at stake, so the board on show simply follows the window. (Once a run
    // is going its board is fixed; a window of another shape then shows open desert around it.)
    if (G.state && !G.started && !refitting) {
      const b = W.boardFor(G.cw, G.ch);
      if (b.cols !== W.COLS || b.rows !== W.ROWS || b.vert !== G.state.map.vert) {
        refitting = true;
        setGame(W.newGame(G.state.seed, b));
        refitting = false;
      }
    }
    G.minZ = Math.min(G.cw / W.WORLD_W, G.ch / W.WORLD_H);
    if (G.fit || G.view.z < G.minZ) G.view.z = G.minZ;
    clampView();
  }
  function zoomAt(px, py, f) {
    const v = G.view, wx = px / v.z + v.x, wy = py / v.z + v.y;
    v.z = clamp(v.z * f, G.minZ, 3);
    v.x = wx - px / v.z; v.y = wy - py / v.z;
    G.fit = v.z <= G.minZ * 1.001;
    clampView();
  }
  function toWorld(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: (ev.clientX - r.left) / G.view.z + G.view.x, y: (ev.clientY - r.top) / G.view.z + G.view.y };
  }

  /* ------------------------------------------------------------- shop */
  const cards = {};
  function buildShop() {
    const el = $('shop');
    W.TOWER_ORDER.forEach((type, i) => {
      const d = W.TOWERS[type];
      const b = document.createElement('button');
      b.className = 'card';
      b.innerHTML = `<span class="nm">${d.name}</span><span class="cost"></span><kbd>${i + 1}</kbd>`;
      b.insertBefore(R.towerIcon(type, 46), b.firstChild);
      b.addEventListener('click', () => { setPlacing(type); b.blur(); });
      b.addEventListener('mouseenter', () => showTip(b, type));
      b.addEventListener('mouseleave', () => { $('tip').hidden = true; });
      el.appendChild(b);
      cards[type] = { el: b, cost: b.querySelector('.cost'), txt: '', cls: '' };
    });
  }
  function syncShop() {
    const s = G.state;
    for (const type of W.TOWER_ORDER) {
      const c = cards[type], cost = W.towerCost(s, type);
      const txt = fmt(cost, 10000), cls = 'card' + (s.money < cost ? ' no' : '') + (G.placing === type ? ' on' : '');
      if (c.txt !== txt) { c.txt = txt; c.cost.textContent = txt; }
      if (c.cls !== cls) { c.cls = cls; c.el.className = cls; }
    }
  }
  function showTip(card, type) {
    if (compact()) return; // no room for it there: picking a piece names it in a toast instead
    const d = W.TOWERS[type], st = W.calcStats({ type, lv: [0, 0, 0, 0, 0] });
    const rows = [], wall = d.kind === 'wall';
    if (wall) rows.push(['Blocks', 'one tile'], ['Shoots', 'no'], ['Lay a row', 'click and drag']);
    else {
      if (type === 'venom') rows.push(['Poison', `${st.dmg}/s for ${d.poisonT}s`]);
      else if (d.slow) rows.push(['Slow', `${Math.round(st.slow * 100)}% for ${d.slowT}s`]);
      else if (d.kind === 'flame') rows.push(['Damage', `${Math.round(st.dmg * st.rate)}/s to all in cone`]);
      else rows.push(['Damage', String(st.dmg)]);
      if (d.kind !== 'flame') rows.push(['Fire rate', st.rate + '/s']);
      rows.push(['Range', Math.round(st.range) + (d.minRange ? ` (min ${d.minRange})` : '')]);
      if (d.splash) rows.push(['Blast radius', d.splash]);
      if (d.chains) rows.push(['Chains to', d.chains + ' more']);
      rows.push(['Hull', d.hp], ['Type', W.DMG_TYPES[d.type]]);
    }
    const tip = $('tip');
    tip.innerHTML = `<h4>${d.name}<small>${d.tag}</small></h4><p>${d.desc}</p>` +
      `<dl>${rows.map((r) => `<dt>${r[0]}</dt><dd>${r[1]}</dd>`).join('')}</dl>` +
      `<p><span class="good">${wall ? 'Good for' : 'Good vs'} ${d.good}</span><br><span class="bad">Weak: ${d.bad}</span></p>`;
    tip.hidden = false;
    const sr = $('stage').getBoundingClientRect(), cr = card.getBoundingClientRect();
    tip.style.left = clamp(cr.left - sr.left + cr.width / 2 - 125, 6, sr.width - 256) + 'px';
    tip.style.bottom = '8px';
  }
  function setPlacing(type) {
    G.placing = G.placing === type ? null : type;
    if (G.placing) select(null);
    if (G.placing && compact()) { // the cards show no names on a small screen
      const d = W.TOWERS[type];
      toast(`${d.name} — ${d.tag}, good ${d.kind === 'wall' ? 'for' : 'vs'} ${d.good}`);
    }
  }

  /* ------------------------------------------------------ tower panel */
  let pEls = null;
  function trackVal(tw, st, i) {
    const d = W.TOWERS[tw.type];
    switch (i) {
      case 0: return tw.type === 'venom' ? f1(st.dmg) + '/s' : d.slow ? Math.round(st.slow * 100) + '% slow' : f1(st.dmg);
      case 1: return st.rate.toFixed(2) + '/s';
      case 2: return String(Math.round(st.range));
      case 3: return fmt(st.maxHp) + ' hull';
      default: return d.cone ? Math.round((st.cone * 360) / Math.PI) + '°' : d.chains ? st.chains + ' jumps' : String(Math.round(st.splash));
    }
  }
  const setT = (el, v) => { if (el.textContent !== v) el.textContent = v; };
  // G.sel is the one piece the panel is about; G.multi is a group of two or more guns picked together.
  const isGun = (tw) => W.TOWERS[tw.type].kind !== 'wall';
  function select(tw) {
    G.sel = tw || null; G.multi = null;
    if (tw) G.placing = null;
    buildPanel();
  }
  // Walls never join a group: there is nothing on them to upgrade.
  function selectMany(list) {
    list = list.filter((tw) => !tw.sold && isGun(tw));
    if (list.length < 2) { select(list[0] || null); return; }
    G.sel = null; G.multi = list; G.placing = null;
    buildPanel();
  }
  const picked = () => (G.multi ? G.multi.slice() : G.sel && isGun(G.sel) ? [G.sel] : []);
  function togglePick(tw) {
    const list = picked(), i = list.indexOf(tw);
    if (i >= 0) list.splice(i, 1); else list.push(tw);
    selectMany(list);
  }
  // What one click on a group's upgrade button buys: one level for each gun, cheapest first, so scrap that
  // does not stretch to all of them still goes as far as it can.
  function groupPlan(list, i, money) {
    const costs = [];
    let lo = Infinity, hi = 0;
    for (const tw of list) {
      if (!W.hasTrack(tw.type, i)) continue;
      costs.push(W.upCost(tw, i));
      lo = Math.min(lo, tw.lv[i]); hi = Math.max(hi, tw.lv[i]);
    }
    costs.sort((a, b) => a - b);
    let n = 0, cost = 0, total = 0;
    for (const c of costs) { total += c; if (cost + c <= money) { cost += c; n++; } }
    return { all: costs.length, n, cost, total, lo, hi };
  }
  function groupTrackName(list, i) {
    let nm = null;
    for (const tw of list) {
      if (!W.hasTrack(tw.type, i)) continue;
      const n = W.trackName(tw.type, i);
      if (nm === null) nm = n; else if (nm !== n) return i === 4 ? 'Area' : W.TRACKS[i].name; // blast radius, flame spread and chain length mixed
    }
    return nm;
  }
  const modeSeg = () => `<div class="plabel">Target</div><div class="seg">${MODES.map((m, i) => `<button data-mode="${i}" title="${MODE_TIPS[i]}">${m}</button>`).join('')}</div>`;
  function buildGroupPanel() {
    const p = $('panel'), list = G.multi, counts = {};
    for (const tw of list) counts[tw.type] = (counts[tw.type] || 0) + 1;
    const tracks = [0, 1, 2, 3, 4].filter((i) => list.some((tw) => W.hasTrack(tw.type, i)));
    p.hidden = false;
    p.innerHTML =
      `<div class="ph"><div><h3>${list.length} towers</h3><small>Changes go to all of them</small></div>` +
      `<button class="x" data-act="close" title="Deselect (Esc)">×</button></div>` +
      `<div class="gmix"></div>` + modeSeg() +
      `<div class="plabel">Upgrade all <em>Shift-click = ×10</em></div>` +
      `<div class="ups">${tracks.map((i) => `<button class="up" data-up="${i}"><kbd>${W.TRACKS[i].key}</kbd><span class="un">${groupTrackName(list, i)}<em></em></span><span class="ue"></span><span class="uc"></span></button>`).join('')}</div>` +
      `<div class="prow"><button class="btn" data-act="repair"></button></div>`;
    const mix = p.querySelector('.gmix');
    for (const type of W.TOWER_ORDER) {
      if (!counts[type]) continue;
      const ch = document.createElement('span');
      ch.className = 'chip'; ch.title = W.TOWERS[type].name;
      ch.appendChild(R.towerIcon(type, 28));
      ch.appendChild(document.createTextNode('×' + counts[type]));
      mix.appendChild(ch);
    }
    pEls = {
      group: true,
      modes: [...p.querySelectorAll('[data-mode]')],
      ups: [...p.querySelectorAll('.up')].map((b) => ({ b, i: +b.dataset.up, lv: b.querySelector('.un em'), ue: b.querySelector('.ue'), uc: b.querySelector('.uc') })),
      repair: p.querySelector('[data-act=repair]'),
    };
    refreshPanel();
  }
  function refreshGroup() {
    const s = G.state, list = G.multi;
    if (list.some((tw) => tw.sold)) { selectMany(list); return; }
    pEls.modes.forEach((b, i) => { const on = list.every((tw) => tw.mode === i); if (b.classList.contains('on') !== on) b.classList.toggle('on', on); });
    for (const u of pEls.ups) {
      const pl = groupPlan(list, u.i, s.money);
      setT(u.lv, pl.lo === pl.hi ? 'LV ' + pl.lo : 'LV ' + pl.lo + '–' + pl.hi);
      setT(u.ue, pl.n && pl.n < pl.all ? pl.n + ' of ' + pl.all + ' towers' : pl.all + (pl.all === 1 ? ' tower' : ' towers'));
      setT(u.uc, '⚙ ' + fmt(pl.n ? pl.cost : pl.total));
      const dis = !pl.n || s.phase === 'over';
      if (u.b.disabled !== dis) u.b.disabled = dis;
    }
    let rc = 0, rn = 0, least = Infinity;
    for (const tw of list) { const c = W.repairCost(tw); if (c) { rc += c; rn++; least = Math.min(least, c); } }
    setT(pEls.repair, rn ? 'REPAIR ' + rn + ' ⚙ ' + fmt(rc) : 'HULLS OK');
    const rdis = !rn || s.money < least;
    if (pEls.repair.disabled !== rdis) pEls.repair.disabled = rdis;
  }
  function buildPanel() {
    const p = $('panel'), tw = G.sel;
    if (G.multi) { buildGroupPanel(); return; }
    if (!tw) { p.hidden = true; pEls = null; return; }
    const d = W.TOWERS[tw.type];
    if (d.kind === 'wall') {
      p.hidden = false;
      p.innerHTML =
        `<div class="ph"><span class="pi"></span><div><h3>${d.name}</h3><small>${d.tag}</small></div><button class="x" data-act="close" title="Close (Esc)">×</button></div>` +
        '<p class="pnote">Just an obstacle: raiders have to walk around it. Sell one mid-wave and its wreckage keeps the tile blocked until the wave is over.</p>' +
        '<div class="prow"><button class="btn danger" data-act="sell" title="Sell for 70% of what it cost (X)"></button></div>';
      p.querySelector('.pi').appendChild(R.towerIcon(tw.type, 40));
      pEls = { wall: true, sell: p.querySelector('[data-act=sell]') };
      refreshPanel();
      return;
    }
    const tracks = [0, 1, 2, 3, 4].filter((i) => W.hasTrack(tw.type, i));
    p.hidden = false;
    p.innerHTML =
      `<div class="ph"><span class="pi"></span><div><h3>${d.name}<em id="p-lv"></em></h3><small>${d.tag} · ${W.DMG_TYPES[d.type]}</small></div>` +
      `<button class="x" data-act="close" title="Close (Esc)">×</button></div>` +
      `<div class="hull"><i id="p-hull"></i><span id="p-hulltxt"></span></div>` +
      `<div class="pstats" id="p-stats"></div>` +
      modeSeg() +
      `<div class="plabel">Upgrades <em>Shift-click = ×10</em></div>` +
      `<div class="ups">${tracks.map((i) => `<button class="up" data-up="${i}"><kbd>${W.TRACKS[i].key}</kbd><span class="un">${W.trackName(tw.type, i)}<em></em></span><span class="ue"></span><span class="uc"></span></button>`).join('')}</div>` +
      `<div class="prow"><button class="btn" data-act="repair"></button><button class="btn danger" data-act="sell" title="Sell for 70% of everything spent on it (X)"></button></div>`;
    p.querySelector('.pi').appendChild(R.towerIcon(tw.type, 40));
    pEls = {
      lv: $('p-lv'), hull: $('p-hull'), hulltxt: $('p-hulltxt'), stats: $('p-stats'),
      modes: [...p.querySelectorAll('[data-mode]')],
      ups: [...p.querySelectorAll('.up')].map((b) => ({ b, i: +b.dataset.up, lv: b.querySelector('.un em'), ue: b.querySelector('.ue'), uc: b.querySelector('.uc') })),
      repair: p.querySelector('[data-act=repair]'), sell: p.querySelector('[data-act=sell]'),
    };
    refreshPanel();
  }
  function refreshPanel() {
    const tw = G.sel, s = G.state;
    if (G.multi && pEls) { refreshGroup(); return; }
    if (!tw || !pEls) return;
    if (tw.sold) { select(null); return; }
    if (pEls.wall) { setT(pEls.sell, 'SELL +⚙ ' + fmt(W.sellValue(tw))); return; }
    const d = W.TOWERS[tw.type], st = tw.s;
    const total = tw.lv.reduce((a, b) => a + b, 0);
    setT(pEls.lv, total ? 'LV ' + total : '');
    const f = tw.hp / st.maxHp;
    pEls.hull.style.width = Math.round(f * 100) + '%';
    pEls.hull.style.background = tw.down > 0 ? '#555' : f > 0.5 ? 'var(--ok)' : f > 0.25 ? 'var(--hazard)' : 'var(--danger)';
    setT(pEls.hulltxt, tw.down > 0 ? 'WRECKED — back in ' + Math.ceil(tw.down) + 's' : fmt(Math.ceil(tw.hp)) + ' / ' + fmt(st.maxHp));
    let dps;
    if (tw.type === 'venom') dps = f1(st.dmg) + '/s';
    else if (d.slow) dps = Math.round(st.slow * 100) + '% slow';
    else dps = f1(st.dmg * st.rate);
    const html = `<div><span>${d.slow ? 'Effect' : tw.type === 'venom' ? 'Poison' : 'DPS'}</span><b>${dps}</b></div><div><span>Range</span><b>${Math.round(st.range)}</b></div>` +
      `<div><span>Kills</span><b>${fmt(tw.kills)}</b></div><div><span>Dealt</span><b>${fmt(tw.dealt)}</b></div>`;
    if (pEls.statsHtml !== html) { pEls.statsHtml = html; pEls.stats.innerHTML = html; }
    pEls.modes.forEach((b, i) => { const on = tw.mode === i; if (b.classList.contains('on') !== on) b.classList.toggle('on', on); });
    for (const u of pEls.ups) {
      const cost = W.upCost(tw, u.i);
      const nx = W.calcStats({ type: tw.type, lv: tw.lv.map((v, k) => (k === u.i ? v + 1 : v)) });
      setT(u.lv, 'LV ' + tw.lv[u.i]);
      setT(u.ue, trackVal(tw, st, u.i) + ' → ' + trackVal(tw, nx, u.i));
      setT(u.uc, '⚙ ' + fmt(cost));
      const dis = s.money < cost || s.phase === 'over';
      if (u.b.disabled !== dis) u.b.disabled = dis;
    }
    const rc = W.repairCost(tw);
    setT(pEls.repair, rc ? 'REPAIR ⚙ ' + fmt(rc) : 'HULL OK');
    const rdis = !rc || s.money < rc;
    if (pEls.repair.disabled !== rdis) pEls.repair.disabled = rdis;
    setT(pEls.sell, 'SELL +⚙ ' + fmt(W.sellValue(tw)));
  }
  // One level (ten with Shift) for the selected tower, or for every tower of a group that has this track.
  function doUpgrade(i, many) {
    const list = (G.multi || (G.sel ? [G.sel] : [])).filter((tw) => W.hasTrack(tw.type, i));
    if (!list.length) return;
    let n = 0;
    for (let round = many ? 10 : 1; round > 0; round--) {
      list.sort((a, b) => W.upCost(a, i) - W.upCost(b, i));
      let k = 0;
      while (k < list.length && W.upgrade(G.state, list[k], i)) k++;
      n += k;
      if (k < list.length) break; // out of scrap
    }
    Sfx.play(n ? 'up' : 'deny');
    refreshPanel();
  }
  function doRepair() {
    const list = (G.multi || (G.sel ? [G.sel] : [])).filter((tw) => W.repairCost(tw)).sort((a, b) => W.repairCost(a) - W.repairCost(b));
    let n = 0;
    while (n < list.length && W.repair(G.state, list[n])) n++;
    Sfx.play(n ? 'build' : 'deny');
    refreshPanel();
  }
  function sellSel() {
    const tw = G.sel;
    if (!tw || G.state.phase === 'over') return;
    const midWave = G.state.phase === 'wave';
    const v = W.sell(G.state, tw);
    Sfx.play('sell');
    toast('Sold ' + W.TOWERS[tw.type].name + ' for ' + fmt(v) + ' scrap' + (midWave ? ' — its wreckage blocks the tile until the wave ends' : ''));
    select(null);
  }

  /* ----------------------------------------------------- wave preview */
  function buildPreview() {
    const s = G.state, el = $('preview'), small = compact();
    const counts = {};
    for (const it of s.waveList) counts[it.type] = (counts[it.type] || 0) + 1;
    el.className = s.phase === 'wave' ? 'live' : '';
    el.innerHTML = `<h4><span>${s.phase === 'wave' ? 'WAVE ' + s.wave + ' UNDERWAY' : 'NEXT UP: WAVE ' + s.wave}</span>${counts.dread ? '<em>BOSS<i> WAVE</i></em>' : ''}</h4><div class="chips"></div>`;
    const chips = el.querySelector('.chips');
    for (const type of W.ENEMY_ORDER) {
      if (!counts[type]) continue;
      const d = W.ENEMIES[type];
      const ch = document.createElement('span');
      ch.className = 'chip' + (d.boss ? ' boss' : '');
      ch.title = d.name + ' — ' + d.note;
      ch.appendChild(R.enemyIcon(type, small ? (d.boss === 2 ? 26 : d.vehicle ? 20 : 16) : d.boss === 2 ? 42 : d.vehicle ? 30 : 24));
      ch.appendChild(document.createTextNode('×' + counts[type]));
      chips.appendChild(ch);
    }
  }

  /* -------------------------------------------------------------- HUD */
  const cache = {};
  function setText(id, v) { if (cache[id] !== v) { cache[id] = v; $(id).textContent = v; } }
  function updateHud() {
    const s = G.state, inWave = s.phase === 'wave', rem = W.waveRemaining(s);
    setText('barrels', String(s.barrels)); setText('barrels-max', '/' + s.maxBarrels);
    const risk = W.atRisk(s);
    setText('barrels-risk', risk ? String(risk) : ''); // the stylesheet adds the words
    setText('money', fmt(s.money)); setText('wave', String(s.wave));
    setText('route', String(Math.round(W.routeTiles(s))));
    setText('enemies-label', inWave ? 'Raiders left' : 'Raiders incoming');
    setText('enemies', inWave ? rem + '/' + s.waveTotal : String(s.waveTotal));
    const pct = inWave ? Math.round((rem / Math.max(1, s.waveTotal)) * 100) + '%' : '100%';
    if (cache.bar !== pct) { cache.bar = pct; $('enemybar').style.width = pct; }
    let label, dis = false;
    if (s.phase === 'over') { label = 'RUN OVER'; dis = true; }
    else if (inWave) { label = 'WAVE ' + s.wave + ' UNDERWAY'; dis = true; }
    else if (G.auto && G.started && isFinite(G.autoT)) label = 'WAVE ' + s.wave + ' IN ' + Math.max(1, Math.ceil(G.autoT)) + 's';
    else label = 'SEND WAVE ' + s.wave;
    setText('btn-wave', label);
    if (cache.wdis !== dis) { cache.wdis = dis; $('btn-wave').disabled = dis; }
    setText('btn-pause', G.paused ? 'RESUME' : 'PAUSE');
    if (cache.plive !== G.paused) { cache.plive = G.paused; $('btn-pause').classList.toggle('live', G.paused); }
    const pb = G.paused && !G.modal;
    if (cache.pb !== pb) { cache.pb = pb; $('pausebadge').hidden = !pb; }
    syncShop();
  }
  function setSpeed(v) {
    G.speed = v;
    document.querySelectorAll('#speed button').forEach((b) => b.classList.toggle('on', +b.dataset.s === v));
    savePrefs();
  }
  function setPaused(p) { G.paused = p; if (p) saveLocal(); }
  function sendWave() {
    if (G.modal || !G.started) return;
    if (W.startWave(G.state)) { if (G.paused) setPaused(false); }
  }

  /* ------------------------------------------------------ persistence */
  function savePrefs() { store.set(LS_PREF, JSON.stringify({ muted: Sfx.muted, auto: G.auto, speed: G.speed, name: G.name })); }
  function loadPrefs() {
    let p = {};
    try { p = JSON.parse(store.get(LS_PREF) || '{}') || {}; } catch (e) { /* ignore bad prefs */ }
    Sfx.setMuted(!!p.muted);
    G.auto = !!p.auto; $('auto').checked = G.auto;
    if ([1, 2, 4].includes(p.speed)) G.speed = p.speed;
    G.name = cleanName(p.name);
    $('btn-sound').classList.toggle('off', Sfx.muted);
    setSpeed(G.speed);
  }
  function saveLocal() {
    const s = G.state;
    if (!s || !G.started) return;
    if (s.phase === 'over') store.del(LS_SAVE);
    else store.set(LS_SAVE, JSON.stringify(W.pack(s)));
  }
  const baseUrl = () => location.href.split('#')[0];

  /* ------------------------------------------------------------ games */
  function setGame(s) {
    G.state = s; G.sel = null; G.multi = null; G.box = null; G.placing = null; G.acc = 0; G.hover = null; G.overShown = false; G.score = null;
    G.autoT = Infinity; // AUTO never fires the first wave of a fresh or loaded run on its own
    R.buildBackground(s.map); R.reset();
    G.fit = true; resize(); // the new board may be another size: fit it to the window again
    buildPreview(); buildPanel();
  }
  function startWith(s, paused) {
    // Set before setGame: only the demo board behind the title screen follows the window. A real run keeps
    // its own board, or a save made on a screen of another shape would be thrown away for a fresh map here.
    G.started = true;
    setGame(s);
    closeModal();
    G.paused = !!paused;
    if (s.phase === 'over') gameOver(true);
  }
  // A new run gets a board cut to the window: as wide and as tall as the space allows, and upright (gate on
  // top, depot at the bottom) when the window is taller than it is wide. `sameMap` replays the current one.
  function newRun(sameMap) {
    const cur = G.state, again = sameMap && cur;
    const board = again ? { cols: W.COLS, rows: W.ROWS, vert: cur.map.vert } : W.boardFor(G.cw, G.ch);
    startWith(W.newGame(again ? cur.seed : randSeed(), board), false);
    toast('The sandbags by your depot already bend the route. Add your own, then send wave 1');
  }

  function gameOver(now) {
    if (G.overShown) return;
    G.overShown = true;
    store.del(LS_SAVE);
    if (!now) Sfx.play('over');
    // A run goes on the leaderboard once, and only if it ended here: one that was already lost when it was
    // loaded from a link has had its chance.
    G.score = now ? null : { saved: false, place: 0, entry: null };
    setTimeout(showOver, now ? 0 : 1100);
  }
  function showOver() {
    const s = G.state, sc = G.score, ask = sc && !sc.saved, e = sc && sc.entry;
    let form = '';
    if (ask) {
      form = `<div class="score"><label for="sc-name">Put this run on the ${World.on ? 'world ' : ''}leaderboard</label>` +
        `<div class="row"><input type="text" id="sc-name" maxlength="${NAME_MAX}" placeholder="Your name" autocomplete="nickname" autocapitalize="words" spellcheck="false">` +
        '<button class="btn primary" data-act="score">SAVE SCORE</button></div>' +
        (World.on ? '<span class="note">Your name and score will be public.</span>' : '') + '<span class="note err" id="sc-err"></span></div>';
    } else if (sc) {
      form = `<p class="note">${!World.on ? 'On the leaderboard' + (sc.place ? ' at place ' + sc.place : '') + '.'
        : e.s === 1 ? 'On the world leaderboard ' + placeText(e.p) + '.'
        : sc.sending ? 'Sending your score to the world leaderboard…'
        : e.s === -1 ? 'Saved on this device only: the world leaderboard did not take this run.'
        : 'Saved on this device. It is not on the world leaderboard yet.'}</p>`;
    }
    openModal('over',
      `<h2>THE DEPOT IS DRY</h2><p>The raiders drove off with your last barrel on wave ${s.wave}.</p>` +
      `<div class="big"><div><b>${s.wave - 1}</b><small>Waves held</small></div><div><b>${fmt(s.stats.kills)}</b><small>Raiders stopped</small></div>` +
      `<div><b>${fmt(s.stats.earned)}</b><small>Scrap earned</small></div><div><b>${clock(s.time)}</b><small>Time</small></div></div>` + form +
      `<div class="row"><button class="btn${ask ? '' : ' primary'}" data-act="new">NEW RUN</button><button class="btn" data-act="again">SAME MAP AGAIN</button>` +
      '<button class="btn" data-act="board">LEADERBOARD</button></div>');
    const inp = $('sc-name');
    if (inp) { inp.value = G.name; if (!compact()) inp.focus(); } // on a phone the keyboard would hide the result
  }

  /* ----------------------------------------------------------- scores
     The leaderboard lives in two places. `Scores` keeps the runs played in this browser. `World` talks to the
     score service (the worker/ folder), which keeps everybody's. A run is written here first and then sent,
     so with no connection it stays on this device and goes out the next time the game opens.
     One score: n name, w wave the run ended on, k raiders stopped, t seconds played, d when (ms),
     b board [cols, rows], r rules version, id made up here (one per run, so sending it twice stores it once),
     s how sending went (0 not yet, 1 on the world board, -1 refused), p its place there.                  */
  const LS_SCORES = 'lastbarrel.scores.v1', NAME_MAX = 16, BOARD_KEEP = 50, BOARD_SHOW = 20;
  // A game served from this computer talks to a score service on this computer (see worker/wrangler.jsonc),
  // never to the real board. With no address at all the leaderboard is this browser's only.
  const API = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'http://127.0.0.1:8787' : W.SCORES_URL || '';
  // The same cleaning as cleanName in worker/src/index.js: no control, invisible or text-direction characters,
  // no stacks of accents, single spaces, at most NAME_MAX characters.
  function cleanName(v) {
    if (typeof v !== 'string') return '';
    const t = v.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/gu, '').replace(/(\p{M}{2})\p{M}+/gu, '$1').replace(/\s+/g, ' ').trim();
    return Array.from(t).slice(0, NAME_MAX).join('').trim();
  }
  const byScore = (a, b) => b.w - a.w || b.k - a.k || a.t - b.t || a.d - b.d; // further, then more kills, then quicker, then earlier
  const runId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const placeText = (p) => (p > 1000 ? 'past place 1,000' : 'at place ' + fmt(p));
  const Scores = {
    list() {
      let a = null;
      try { a = JSON.parse(store.get(LS_SCORES) || '[]'); } catch (e) { /* unreadable: start a new list */ }
      if (!Array.isArray(a)) a = [];
      return a.filter((e) => e && typeof e.n === 'string' && e.w >= 1 && e.k >= 0 && e.t >= 0 && e.d > 0).sort(byScore);
    },
    add(e) { // returns the place the run took (1 = best), or 0 if it did not make the list
      const a = Scores.list();
      a.push(e); a.sort(byScore);
      if (a.length > BOARD_KEEP) a.length = BOARD_KEEP;
      store.set(LS_SCORES, JSON.stringify(a));
      return a.indexOf(e) + 1;
    },
    mark(id, sent, place) {
      const a = Scores.list(), e = a.find((x) => x.id === id);
      if (!e) return;
      e.s = sent; if (place) e.p = place;
      store.set(LS_SCORES, JSON.stringify(a));
    },
  };
  const World = {
    on: !!API,
    last: null, // the newest list from the service and when it came, shown again for half a minute instead of asking twice
    call(path, body) {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 9000);
      // The body goes as plain text: that keeps it a request the browser sends straight away, without asking the service for leave first.
      return fetch(API + path, body ? { method: 'POST', body: JSON.stringify(body), signal: ctl.signal } : { signal: ctl.signal })
        .then((r) => r.json().catch(() => null).then((j) => {
          if (!r.ok || !j || !Array.isArray(j.scores)) { const err = new Error((j && j.error) || 'The leaderboard gave no answer'); err.status = r.status; throw err; }
          World.last = { at: Date.now(), scores: j.scores };
          return j;
        }))
        .finally(() => clearTimeout(timer));
    },
    top() { return World.last && Date.now() - World.last.at < 30000 ? Promise.resolve(World.last) : World.call('/scores?r=' + W.RULES); },
    // Sends one run and writes down how that went, on the entry and in this browser's list.
    send(e) {
      return World.call('/scores', { id: e.id, n: e.n, w: e.w, k: e.k, t: e.t, b: e.b, r: e.r }).then((res) => {
        e.s = 1; e.p = res.place; Scores.mark(e.id, 1, res.place);
        return res;
      }, (err) => {
        if (err.status >= 400 && err.status < 500 && err.status !== 429) { e.s = -1; Scores.mark(e.id, -1); } // refused for good: never sent again
        throw err;
      });
    },
    // Runs that could not be sent when they ended go out now, oldest trouble first; the first one that fails ends the try.
    sendWaiting() {
      if (!World.on) return;
      const wait = Scores.list().filter((e) => e.id && !e.s).slice(0, 5);
      const next = () => { const e = wait.shift(); if (e) World.send(e).then(next, (err) => { if (e.s === -1) next(); }); };
      next();
    },
  };

  function saveScore() {
    const s = G.state, sc = G.score, inp = $('sc-name');
    if (!sc || sc.saved || !inp) return;
    const name = cleanName(inp.value);
    if (!name) { $('sc-err').textContent = 'Type a name first'; inp.focus(); return; }
    G.name = name; savePrefs();
    sc.entry = { id: runId(), n: name, w: s.wave, k: s.stats.kills, t: Math.round(s.time), d: Date.now(), b: [W.COLS, W.ROWS], r: W.RULES, s: 0 };
    sc.place = Scores.add(sc.entry); sc.saved = true;
    sendMine();
    showBoard(World.on ? 'world' : 'device');
  }
  // Sends this run's score. Whatever comes of it, a board or game-over screen that is showing is drawn again.
  function sendMine() {
    const sc = G.score;
    if (!World.on || !sc || !sc.entry || sc.sending || sc.entry.s) return;
    sc.err = '';
    const done = () => {
      sc.sending = null;
      if (G.score !== sc) return; // a new run has started since
      if (G.modal === 'board') showBoard(); else if (G.modal === 'over') showOver();
    };
    sc.sending = World.send(sc.entry).then(done, (err) => { sc.err = err.status ? err.message : 'offline'; done(); });
  }
  function showBoard(tab) {
    const over = G.started && G.state.phase === 'over', sc = G.score, mine = sc && sc.entry;
    tab = !World.on ? 'device' : tab || G.boardTab || 'world';
    G.boardTab = tab;
    const world = tab === 'world', unsent = world && mine && !mine.s && !sc.sending;
    const tabBtn = (t, label) => `<button data-act="tab" data-tab="${t}"${t === tab ? ' class="on"' : ''}>${label}</button>`;
    openModal('board',
      '<h2>LEADERBOARD</h2>' + (World.on ? `<div class="seg tabs">${tabBtn('world', 'WORLD')}${tabBtn('device', 'THIS DEVICE')}</div>` : '') +
      '<p class="note" id="lb-note"></p><div class="lb" id="lb"></div>' +
      `<div class="row">${unsent ? '<button class="btn primary" data-act="resend">SEND AGAIN</button>' : ''}` +
      `${over ? `<button class="btn${unsent ? '' : ' primary'}" data-act="new">NEW RUN</button>` : ''}<button class="btn${over || unsent ? '' : ' primary'}" data-act="boardback">BACK</button></div>`);
    const el = $('lb'), noteEl = $('lb-note');
    const note = (text, bad) => { noteEl.textContent = text; noteEl.className = 'note' + (bad ? ' err' : ''); };
    const say = (text) => { const p = document.createElement('p'); p.className = 'note'; p.textContent = text; el.replaceChildren(p); };
    // names are other people's text: they only ever go in as text, never as markup
    const row = (cls, cells) => {
      const r = document.createElement('div');
      r.className = 'lr' + cls;
      cells.forEach((c) => { const sp = document.createElement('span'); sp.className = c[0]; sp.textContent = c[1]; r.appendChild(sp); });
      el.appendChild(r);
      return r;
    };
    const fill = (list, empty) => {
      el.replaceChildren();
      if (!list.length) { say(empty); return; }
      row(' hd', [['rk', '#'], ['nm', 'Name'], ['wv', 'Wave'], ['k', 'Stopped'], ['tm', 'Time'], ['dt', 'Date']]);
      let me = null;
      list.forEach((e, i) => {
        const isMe = !!mine && (e.id ? e.id === mine.id : e.n === mine.n && e.w === mine.w && e.k === mine.k && e.t === mine.t);
        const r = row(isMe ? ' me' : '', [['rk', String(i + 1)], ['nm', e.n], ['wv', String(e.w)], ['k', fmt(e.k)], ['tm', clock(e.t).replace(/ \d+s$/, '') || '0m'],
          ['dt', new Date(e.d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })]]);
        if (isMe && !me) me = r;
      });
      if (me) me.scrollIntoView({ block: 'nearest' });
    };
    if (!world) {
      note('The best runs played in this browser.');
      fill(Scores.list().slice(0, BOARD_SHOW), 'No runs here yet. Finish one and put your name on it.');
      return;
    }
    if (sc && sc.sending) { note('Sending your score…'); say('One moment.'); return; } // sendMine draws this again when the answer is in
    const tok = ++boardTok;
    if (mine && mine.s === 1) note('Your run is ' + placeText(mine.p) + '.');
    else if (mine && mine.s === -1) note(`The world leaderboard did not take this run${sc.err ? ' (' + sc.err + ')' : ''}. It stays on this device.`, true);
    else if (mine) note(sc.err && sc.err !== 'offline' ? sc.err.replace(/\.?$/, '.') + ' Your run is saved on this device.' : 'Your run could not be sent. It is saved on this device and goes out when the game next opens.', true);
    else note('The best runs by everyone.');
    say('Loading…');
    World.top().then((res) => { if (G.modal === 'board' && G.boardTab === 'world' && tok === boardTok) fill(res.scores.slice(0, BOARD_SHOW), 'Nobody is on the board yet. Be the first.'); },
      () => { if (G.modal === 'board' && G.boardTab === 'world' && tok === boardTok) say('The world leaderboard cannot be reached right now. Check your connection and open this again.'); });
  }
  let boardTok = 0; // which request the open board is waiting for: an answer to an older one is dropped
  const boardBack = () => (!G.started ? showTitle() : G.state.phase === 'over' ? showOver() : showMenu());

  /* ----------------------------------------------------------- modals */
  const KEYS =
    '<hr><div class="keys">' +
    '<span><kbd>1</kbd>–<kbd>9</kbd></span><span>pick a wall or tower</span><span><kbd>Space</kbd></span><span>pause / resume</span>' +
    '<span><kbd>N</kbd></span><span>send next wave</span><span><kbd>F</kbd></span><span>game speed</span>' +
    '<span><kbd>Q</kbd><kbd>W</kbd><kbd>E</kbd><kbd>R</kbd><kbd>T</kbd></span><span>upgrade selected</span><span><kbd>X</kbd></span><span>sell selected</span>' +
    '<span>Drag a box</span><span>select several towers (touch: hold, then drag)</span><span><kbd>A</kbd></span><span>select every tower</span>' +
    '<span><kbd>Shift</kbd>+click</span><span>build several / add to selection / upgrade ×10</span><span>Wheel or pinch</span><span>zoom</span>' +
    '<span>Right-drag, arrows</span><span>move the map (one finger on touch)</span><span>Drag with Sandbags</span><span>lay a row of them</span>' +
    '</div>';
  function openModal(name, html) {
    if (!G.modal) G.wasPaused = G.paused;
    G.modal = name; G.paused = true;
    $('modal').innerHTML = html;
    $('overlay').hidden = false;
    $('tip').hidden = true;
  }
  function closeModal() {
    if (!G.modal) return;
    $('overlay').hidden = true;
    G.modal = null; G.paused = G.wasPaused;
  }
  function savedInfo() {
    try { const o = JSON.parse(store.get(LS_SAVE) || 'null'); return o && o.v === W.SAVE_V ? o : null; } catch (e) { return null; }
  }
  function showTitle() {
    const o = savedInfo();
    openModal('title',
      '<h1>LAST <span>BARREL</span></h1><div class="sub">Endless wasteland tower defense</div>' +
      '<p>Raiders are coming across the sand for your fuel. There is no road: they take the shortest open way to your depot, and everything you bolt down is in their way.</p>' +
      '<ul>' +
      '<li><b>Build the road yourself</b> — towers and Sandbags are obstacles. The arrows show the route raiders will take right now; bend it into a labyrinth that drags them past your guns again and again. While you place a piece, the new route shows in green. You can never wall the depot off completely. The sandbags already standing by the depot show the idea, and rocks, cliffs and wrecks block raiders just the same.</li>' +
      '<li><b>Upgrade forever</b> — click a tower: damage, fire rate, range, armor and blast area have no level cap. Drag a box around several towers to upgrade them all with one click. Selling returns 70%.</li>' +
      '<li><b>Mix your guns</b> — bullets ping off armor, poison ignores engines, tarred raiders burn hotter.</li>' +
      `<li><b>Mind your hull</b> — slingers, haulers and bosses shoot back until their ammo runs out. A wrecked tower is out for ${W.KO_TIME} seconds.</li>` +
      '<li><b>Fuel thieves</b> — raiders who reach the depot haul barrels back to their gate. Kill the carrier and the barrel drops; it rolls home after a few seconds unless another raider snatches it. Fuel is only lost once it leaves the map.</li>' +
      '<li><b>Every 5th wave</b> a Dreadnought rolls in. Clear that wave and you salvage a barrel back.</li>' +
      '</ul><div class="row">' +
      (o ? `<button class="btn primary" data-act="continue">CONTINUE — WAVE ${o.w}</button>` : '') +
      `<button class="btn${o ? '' : ' primary'}" data-act="new">NEW RUN</button><button class="btn" data-act="share">LOAD A CODE</button><button class="btn" data-act="board">LEADERBOARD</button></div>` + KEYS);
  }
  function showMenu() {
    openModal('menu',
      '<h2>PAUSED</h2><p class="note">The run saves itself in this browser. Use SAVE / SHARE to move it to another one.</p>' +
      '<div class="row"><button class="btn primary" data-act="close">RESUME</button><button class="btn" data-act="share">SAVE / SHARE</button>' +
      `<button class="btn" data-act="board">LEADERBOARD</button><button class="btn" data-act="sound">SOUND ${Sfx.muted ? 'OFF' : 'ON'}</button>` +
      '<button class="btn" data-act="again">RESTART THIS MAP</button><button class="btn danger" data-act="new">NEW RUN</button></div>' + KEYS);
  }
  function showShare() {
    const live = G.started;
    openModal('share',
      '<h2>SAVE / SHARE</h2>' +
      (live
        ? '<p>The whole run — map, towers, upgrades, even the raiders on the road right now — is packed into this link. Open it in any browser to carry on from this exact moment.</p>' +
          '<input type="text" id="sh-link" readonly value="Packing…"><div class="row"><button class="btn primary" data-act="copy">COPY LINK</button><span class="note" id="sh-note"></span></div><hr>'
        : '') +
      '<p>Got a link or code from another browser? Paste it here.</p>' +
      '<textarea id="ld-code" placeholder="Paste a Last Barrel link or code" spellcheck="false"></textarea>' +
      `<div class="row"><button class="btn${live ? '' : ' primary'}" data-act="doload">LOAD</button><button class="btn" data-act="${live ? 'close' : 'title'}">${live ? 'CLOSE' : 'BACK'}</button><span class="note err" id="ld-err"></span></div>`);
    if (live) {
      W.encode(G.state).then((code) => {
        const el = $('sh-link');
        if (!el) return;
        el.value = baseUrl() + '#s=' + code;
        $('sh-note').textContent = code.length + ' characters';
      });
    }
  }
  function copyLink() {
    const el = $('sh-link'), note = $('sh-note');
    const done = () => { note.textContent = 'Copied to clipboard'; };
    const fallback = () => { el.focus(); el.select(); try { document.execCommand('copy'); done(); } catch (e) { note.textContent = 'Press Ctrl/Cmd+C to copy'; } };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(el.value).then(done, fallback);
    else fallback();
  }
  function loadCode(text) {
    return W.decode(text).then((s) => {
      startWith(s, true);
      saveLocal();
      if (s.phase !== 'over') toast('Session loaded — paused. Press Space to resume.');
    });
  }
  $('modal').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'sc-name') { e.preventDefault(); saveScore(); } });
  $('modal').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    switch (b.dataset.act) {
      case 'new': newRun(); break;
      case 'again': newRun(true); break;
      case 'close': closeModal(); break;
      case 'title': showTitle(); break;
      case 'share': showShare(); break;
      case 'copy': copyLink(); break;
      case 'score': saveScore(); break;
      case 'board': showBoard(); break;
      case 'tab': showBoard(b.dataset.tab); break;
      case 'resend': sendMine(); showBoard(); break;
      case 'boardback': boardBack(); break;
      case 'sound': $('btn-sound').click(); b.textContent = 'SOUND ' + (Sfx.muted ? 'OFF' : 'ON'); break;
      case 'continue': {
        const o = savedInfo();
        try { startWith(W.unpack(o), true); toast('Welcome back — paused. Press Space to resume.'); }
        catch (err) { store.del(LS_SAVE); showTitle(); toast('That save could not be read', true); }
        break;
      }
      case 'doload':
        $('ld-err').textContent = '';
        loadCode($('ld-code').value).catch((err) => { const el = $('ld-err'); if (el) el.textContent = (err && err.message) || 'Could not read that code'; });
        break;
    }
  });

  /* ------------------------------------------------------------ input */
  let drag = null;
  function setHover(ev) {
    const w = toWorld(ev), cx = Math.floor(w.x / W.TILE), cy = Math.floor(w.y / W.TILE);
    G.hover = { cx, cy, tw: W.towerAt(G.state, cx, cy) };
  }
  const PLACE_MSG = {
    taken: 'Cannot build there',
    raider: 'A raider is standing there',
    sealed: 'That would wall the depot off — raiders must always have a way through',
  };
  // Put the selected piece on a tile. Walls (and Shift-clicks) stay in placing mode for the next one.
  function tryPlace(cx, cy, keep, quiet) {
    const s = G.state, type = G.placing;
    const err = W.placeError(s, cx, cy);
    const tw = !err && s.money >= W.towerCost(s, type) ? W.buyTower(s, type, cx, cy) : null;
    if (!tw) {
      if (!quiet) { Sfx.play('deny'); toast(err ? PLACE_MSG[err] : 'Not enough scrap', true); }
      return null;
    }
    Sfx.play('build');
    if ((keep || type === 'wall') && s.money >= W.towerCost(s, type)) return tw;
    if (type === 'wall') G.placing = null; else select(tw);
    return tw;
  }
  function clickWorld(ev) {
    const s = G.state, w = toWorld(ev), cx = Math.floor(w.x / W.TILE), cy = Math.floor(w.y / W.TILE);
    if (G.placing) { tryPlace(cx, cy, ev.shiftKey, false); return; }
    const tw = W.towerAt(s, cx, cy), mod = ev.shiftKey || ev.metaKey || ev.ctrlKey;
    if (mod && tw && isGun(tw)) togglePick(tw);          // Shift-click adds a gun to the selection or takes it out
    else if (!mod || !picked().length) select(tw);
  }
  // Selection box: drag across open ground with the mouse; on touch, hold a finger still for a moment first
  // (a plain one-finger drag pans). The box is kept in world units.
  const HOLD_MS = 380;
  let holdT = 0;
  function towersIn(b) {
    const m = W.TILE * 0.3; // reaching a little way into a tower's tile is enough
    const x0 = Math.min(b.x0, b.x1) - m, x1 = Math.max(b.x0, b.x1) + m, y0 = Math.min(b.y0, b.y1) - m, y1 = Math.max(b.y0, b.y1) + m;
    return G.state.towers.filter((tw) => isGun(tw) && tw.x >= x0 && tw.x <= x1 && tw.y >= y0 && tw.y <= y1);
  }
  function boxStart(d) {
    d.box = true; d.moved = true;
    G.box = { x0: d.w0.x, y0: d.w0.y, x1: d.w0.x, y1: d.w0.y, tws: [] };
  }
  function boxTo(e) {
    const b = G.box, w = toWorld(e), inside = towersIn(Object.assign(b, { x1: w.x, y1: w.y }));
    b.tws = e.shiftKey ? [...new Set(picked().concat(inside))] : inside; // Shift adds to what is already picked
    G.hover = null;
  }
  // Dragging with a wall selected lays a row of them instead of panning the map.
  function paintTo(cx, cy) {
    const x0 = drag.lx, y0 = drag.ly, n = Math.max(Math.abs(cx - x0), Math.abs(cy - y0));
    for (let i = 1; i <= n && G.placing === 'wall'; i++) tryPlace(Math.round(x0 + ((cx - x0) * i) / n), Math.round(y0 + ((cy - y0) * i) / n), true, true);
    drag.lx = cx; drag.ly = cy;
  }
  // Touch: two fingers pinch-zoom and pan the map. `touches` holds every finger currently on the canvas.
  const touches = new Map();
  let pinch = null;
  function pinchStart() {
    const [a, b] = [...touches.values()];
    const r = canvas.getBoundingClientRect();
    const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
    pinch = { d0: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), z0: G.view.z, wx: mx / G.view.z + G.view.x, wy: my / G.view.z + G.view.y };
    drag = null; G.hover = null; G.box = null; // whatever the first finger was doing (panning, laying sandbags, a box) is off
    clearTimeout(holdT);
    canvas.classList.remove('grab');
  }
  function pinchMove() {
    const [a, b] = [...touches.values()];
    const r = canvas.getBoundingClientRect(), v = G.view;
    const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top;
    v.z = clamp(pinch.z0 * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d0), G.minZ, 3);
    v.x = pinch.wx - mx / v.z; v.y = pinch.wy - my / v.z; // the spot that was between the fingers stays between them
    G.fit = v.z <= G.minZ * 1.001;
    clampView();
  }
  canvas.addEventListener('pointerdown', (e) => {
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size === 2) { pinchStart(); return; }
      if (touches.size > 2) return;
    }
    const d = drag = {
      id: e.pointerId, x: e.clientX, y: e.clientY, vx: G.view.x, vy: G.view.y, moved: e.button !== 0, btn: e.button,
      paint: false, pending: false, lx: 0, ly: 0, touch: e.pointerType === 'touch', box: false, held: false, w0: toWorld(e),
    };
    clearTimeout(holdT);
    if (e.button === 0 && G.placing === 'wall' && !G.modal) {
      setHover(e);
      drag.paint = true; drag.lx = G.hover.cx; drag.ly = G.hover.cy;
      // a finger may be the first half of a pinch, so its sandbag waits until the finger moves on or lifts
      if (e.pointerType === 'touch') drag.pending = true;
      else tryPlace(G.hover.cx, G.hover.cy, true, false);
    } else if (d.touch && !G.placing && !G.modal) {
      holdT = setTimeout(() => { // the finger stayed put: from here on it draws a selection box
        if (drag !== d || d.moved || G.placing || G.modal) return;
        boxStart(d); d.held = true;
        try { navigator.vibrate(12); } catch (err) { /* no vibration on this device */ }
      }, HOLD_MS);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const t = e.pointerType === 'touch' ? touches.get(e.pointerId) : null;
    if (t) { t.x = e.clientX; t.y = e.clientY; }
    if (pinch) { if (touches.size >= 2) pinchMove(); return; }
    setHover(e);
    if (!drag || drag.id !== e.pointerId) return;
    if (drag.paint) {
      if (G.hover.cx !== drag.lx || G.hover.cy !== drag.ly) {
        if (drag.pending) { drag.pending = false; tryPlace(drag.lx, drag.ly, true, true); }
        if (G.placing === 'wall') paintTo(G.hover.cx, G.hover.cy);
      }
      return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) > (drag.touch ? 10 : 6)) {
      drag.moved = true;
      if (drag.btn === 0 && !drag.touch && !G.placing && !G.modal) boxStart(drag);
    }
    if (drag.box) { boxTo(e); return; }
    if (drag.moved && (dx || dy)) {
      drag.panned = true;
      canvas.classList.add('grab');
      G.view.x = drag.vx - dx / G.view.z; G.view.y = drag.vy - dy / G.view.z;
      clampView();
    }
  });
  function pointerEnd(e, cancelled) {
    if (e.pointerType === 'touch') {
      touches.delete(e.pointerId);
      if (pinch) {
        if (touches.size >= 2) { pinchStart(); return; } // three fingers were down: carry on with the two that remain
        pinch = null;
        // a finger still down carries on as a pan; it never counts as a tap
        const rest = [...touches.entries()][0];
        drag = rest ? { id: rest[0], x: rest[1].x, y: rest[1].y, vx: G.view.x, vy: G.view.y, moved: true, panned: true, btn: 0, paint: false, pending: false, lx: 0, ly: 0 } : null;
        return;
      }
    }
    const d = drag;
    if (!d || d.id !== e.pointerId) return;
    drag = null;
    clearTimeout(holdT);
    canvas.classList.remove('grab');
    const box = G.box;
    G.box = null;
    if (cancelled || G.modal) return;
    if (d.paint) { if (d.pending) tryPlace(d.lx, d.ly, true, false); return; }
    if (d.box && box) {
      if (d.held && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 10) {
        // held but never dragged: the touch version of Shift-click
        const tw = W.towerAt(G.state, Math.floor(box.x0 / W.TILE), Math.floor(box.y0 / W.TILE));
        if (tw && isGun(tw)) togglePick(tw);
      } else {
        G.box = box; boxTo(e); G.box = null;
        selectMany(box.tws);
        if (G.multi) Sfx.play('build');
      }
      return;
    }
    if (d.btn === 0 && !d.moved) clickWorld(e);
    else if (d.btn === 2 && !d.panned) { if (G.placing) G.placing = null; else select(null); }
  }
  canvas.addEventListener('pointerup', (e) => pointerEnd(e, false));
  canvas.addEventListener('pointercancel', (e) => pointerEnd(e, true));
  canvas.addEventListener('pointerleave', () => { if (!drag && !pinch) G.hover = null; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });

  $('panel').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !(G.sel || G.multi)) return;
    if (b.dataset.up !== undefined) doUpgrade(+b.dataset.up, e.shiftKey);
    else if (b.dataset.mode !== undefined) { for (const tw of G.multi || [G.sel]) tw.mode = +b.dataset.mode; refreshPanel(); }
    else if (b.dataset.act === 'close') select(null);
    else if (b.dataset.act === 'sell') sellSel();
    else if (b.dataset.act === 'repair') doRepair();
    b.blur();
  });

  $('btn-wave').addEventListener('click', (e) => { sendWave(); e.currentTarget.blur(); });
  $('btn-pause').addEventListener('click', (e) => { setPaused(!G.paused); e.currentTarget.blur(); });
  $('btn-share').addEventListener('click', (e) => { showShare(); e.currentTarget.blur(); });
  $('btn-menu').addEventListener('click', (e) => { showMenu(); e.currentTarget.blur(); });
  $('btn-sound').addEventListener('click', (e) => {
    Sfx.setMuted(!Sfx.muted);
    e.currentTarget.classList.toggle('off', Sfx.muted);
    savePrefs(); e.currentTarget.blur();
  });
  $('auto').addEventListener('change', (e) => { G.auto = e.target.checked; G.autoT = 5; savePrefs(); e.target.blur(); });
  $('speed').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { setSpeed(+b.dataset.s); b.blur(); } });

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'checkbox') return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (G.modal) {
      if (k === 'Escape' && (G.modal === 'menu' || (G.modal === 'share' && G.started))) closeModal();
      else if (k === 'Escape' && G.modal === 'board') boardBack();
      return;
    }
    if (k >= '1' && k <= '9') setPlacing(W.TOWER_ORDER[+k - 1]);
    else if (k === ' ') { e.preventDefault(); setPaused(!G.paused); }
    else if (k === 'Escape') { if (G.placing) G.placing = null; else if (G.sel || G.multi) select(null); else showMenu(); }
    else if (k === 'a') selectMany(G.state.towers.slice());
    else if (k === 'n' || k === 'Enter') sendWave();
    else if (k === 'f') setSpeed(G.speed === 1 ? 2 : G.speed === 2 ? 4 : 1);
    else if (k === 'm') $('btn-sound').click();
    else if (k === 'x' || k === 'Delete') sellSel();
    else if ('qwert'.includes(k)) doUpgrade('qwert'.indexOf(k), e.shiftKey);
    else if (k.startsWith('Arrow')) {
      const st = 70 / G.view.z;
      G.view.x += k === 'ArrowLeft' ? -st : k === 'ArrowRight' ? st : 0;
      G.view.y += k === 'ArrowUp' ? -st : k === 'ArrowDown' ? st : 0;
      clampView(); e.preventDefault();
    }
  });
  const arm = () => { Sfx.armed = true; };
  window.addEventListener('pointerdown', arm, { once: true });
  window.addEventListener('keydown', arm, { once: true });
  window.addEventListener('resize', resize);
  const onCompact = () => { if (G.state) buildPreview(); $('tip').hidden = true; }; // its icons come in two sizes
  if (compactMQ.addEventListener) compactMQ.addEventListener('change', onCompact); else compactMQ.addListener(onCompact);
  if (window.ResizeObserver) new ResizeObserver(resize).observe($('stage'));
  document.addEventListener('visibilitychange', () => { if (document.hidden) saveLocal(); });
  window.addEventListener('pagehide', saveLocal);

  /* -------------------------------------------------------- main loop */
  let grabToastT = -1e9;
  function flashFuel() {
    const el = $('st-barrels');
    el.classList.remove('hit'); void el.offsetWidth; el.classList.add('hit');
  }
  function handleEvents(s) {
    if (!s.ev.length) return;
    const evs = s.ev.splice(0);
    for (const e of evs) {
      if (e.k === 'wavestart') {
        Sfx.play('horn'); buildPreview(); saveLocal();
        if (s.waveList.some((it) => it.type === 'dread')) toast('BOSS WAVE — a Dreadnought is coming', true);
      } else if (e.k === 'clear') {
        Sfx.play('clear'); buildPreview(); saveLocal(); G.autoT = 5;
        toast(`Wave ${e.n} cleared  ·  +${e.bonus} scrap` + (e.barrel ? '  ·  +1 barrel salvaged' : ''));
      } else if (e.k === 'grab') {
        flashFuel();
        const now = performance.now();
        if (now - grabToastT > 9000) { grabToastT = now; toast('Raiders grabbed fuel — stop them before they reach their gate', true); }
      } else if (e.k === 'steal') flashFuel();
      else if (e.k === 'over') gameOver(false);
    }
  }
  let last = performance.now(), saveT = 0, frameN = 0;
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const s = G.state;
    let simDt = 0;
    if (!G.paused && s.phase !== 'over') {
      G.acc += dt * G.speed;
      let n = 0;
      while (G.acc >= STEP && n < 14) { W.step(s, STEP); G.acc -= STEP; n++; }
      if (n >= 14) G.acc = 0;
      simDt = n * STEP;
      if (G.auto && G.started && s.phase === 'build' && isFinite(G.autoT)) {
        G.autoT -= dt;
        if (G.autoT <= 0) { G.autoT = 5; W.startWave(s); }
      }
      saveT += dt;
      if (saveT > 20) { saveT = 0; saveLocal(); }
    }
    handleEvents(s);
    if (s.phase === 'over' && !G.overShown && G.started) gameOver(false);
    R.draw(ctx, s, G, simDt, now / 1000);
    updateHud();
    if ((G.sel || G.multi) && (frameN++ & 3) === 0) refreshPanel();
    requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------- boot */
  buildShop();
  loadPrefs();
  resize();
  setGame(W.newGame(randSeed(), W.boardFor(G.cw, G.ch)));
  const m = location.hash.match(/s=([A-Za-z0-9_-]+)/);
  if (m) {
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* file:// may refuse */ }
    loadCode(m[1]).catch(() => { showTitle(); toast('The session in that link could not be read', true); });
  } else showTitle();
  requestAnimationFrame(frame);
  setTimeout(World.sendWaiting, 3000);
})();
