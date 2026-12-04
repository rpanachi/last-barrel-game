/* Last Barrel — static game data: towers, upgrade tracks, enemies. */
(function () {
  'use strict';
  const W = (globalThis.WL = globalThis.WL || {});

  // The field: 28 x 20 tiles. Deliberately coarse and not too wide, so pieces and raiders read large on
  // screen even when the whole map is fitted into a narrow or portrait window.
  W.TILE = 40;
  W.COLS = 28;
  W.ROWS = 20;
  W.WORLD_W = W.COLS * W.TILE;
  W.WORLD_H = W.ROWS * W.TILE;

  W.START_MONEY = 260;
  W.START_BARRELS = 20;
  W.SELL_REFUND = 0.7;   // share of everything spent on a tower that selling returns
  W.KO_TIME = 10;        // seconds a wrecked tower stays out of action
  W.DROP_TIME = 4;       // seconds a dropped barrel lies on the road before it rolls back to the depot
  W.FLEE_SPEED = 1.4;    // raiders heading back to the gate move this much faster
  W.RULES = 3;           // goes on every leaderboard score: raise it when balance changes, so scores from different rules can be told apart
  W.SCORES_URL = 'https://last-barrel-scores.rpanachi.workers.dev'; // the world leaderboard (the Cloudflare Worker in worker/); empty = scores stay in this browser

  W.DMG_TYPES = { bullet: 'Bullets', blast: 'Blast', toxic: 'Toxic', pierce: 'Piercing', fire: 'Fire', shock: 'Shock' };

  /* ---------------------------------------------------------------- towers
     dmg  = damage per hit (venom: poison damage per second)
     rate = shots per second, range in world pixels                        */
  W.TOWER_ORDER = ['wall', 'rattler', 'boomer', 'tar', 'venom', 'longshot', 'scorcher', 'lobber', 'arc'];
  W.TOWERS = {
    wall: {
      name: 'Sandbags', tag: 'Barricade', kind: 'wall', type: null, color: '#b79a6a',
      desc: 'A wall of stacked sandbags. It does nothing but stand in the way, which is the point: raiders have to walk around it.',
      good: 'bending the route', bad: 'does not shoot',
      cost: 10, dmg: 0, rate: 0, range: 0, hp: 1,
    },
    rattler: {
      name: 'Rattler', tag: 'Machine gun', kind: 'bullet', type: 'bullet', color: '#d6a23c',
      desc: 'Belt-fed scrap gun. Fast and cheap, but its bullets ping off armor.',
      good: 'raiders on foot', bad: 'armor, vehicles',
      cost: 60, dmg: 7, rate: 5, range: 135, hp: 110,
    },
    boomer: {
      name: 'Boomer', tag: 'Drum cannon', kind: 'shell', type: 'blast', color: '#c0502c',
      desc: 'Oil-drum cannon lobbing explosive shells. Cracks vehicles open.',
      good: 'vehicles, tight packs', bad: 'lone runners',
      cost: 140, dmg: 30, rate: 0.8, range: 165, splash: 48, hp: 150,
    },
    tar: {
      name: 'Tar Pump', tag: 'Slows', kind: 'lob', type: 'blast', color: '#3a3340',
      desc: 'Hoses the road with sticky tar. Slowed raiders also burn hotter.',
      good: 'everything (bosses resist)', bad: 'deals almost no damage',
      cost: 110, dmg: 4, rate: 1.1, range: 125, splash: 46, slow: 0.4, slowT: 2.6, hp: 120,
    },
    venom: {
      name: 'Venom Still', tag: 'Poison', kind: 'lob', type: 'toxic', color: '#7ed957',
      desc: 'Lobs jars of toxic sludge that rot flesh over time. Engines barely notice.',
      good: 'anything on foot', bad: 'vehicles',
      cost: 170, dmg: 13, rate: 0.7, range: 155, splash: 44, poisonT: 5, hp: 120,
    },
    longshot: {
      name: 'Longshot', tag: 'Rail rifle', kind: 'rail', type: 'pierce', color: '#9fd8e8',
      desc: 'Fires sharpened rebar across half the map. Slow, brutal, punches through armor.',
      good: 'brutes, bosses, rigs', bad: 'swarms',
      cost: 260, dmg: 180, rate: 0.42, range: 330, hp: 100,
    },
    scorcher: {
      name: 'Scorcher', tag: 'Flamethrower', kind: 'flame', type: 'fire', color: '#ff8a2a',
      desc: 'Short-range fuel burner. Roasts everything inside its cone and sets it alight.',
      good: 'packs, tarred targets', bad: 'short reach',
      cost: 340, dmg: 7, rate: 9, range: 108, cone: 0.5, hp: 170,
    },
    lobber: {
      name: 'Junk Lobber', tag: 'Catapult', kind: 'lob', type: 'blast', color: '#b08a55',
      desc: 'Catapult hurling scrap bombs. Huge blast, long reach, slow reload. Cannot hit close targets.',
      good: 'packs, vehicles', bad: 'anything right next to it',
      cost: 520, dmg: 240, rate: 0.28, range: 310, minRange: 90, splash: 85, hp: 200,
    },
    arc: {
      name: 'Arc Coil', tag: 'Chain lightning', kind: 'arc', type: 'shock', color: '#7fe7ff',
      desc: 'Jury-rigged coil that arcs from raider to raider. Fries engines.',
      good: 'vehicles, packs', bad: 'pricey',
      cost: 800, dmg: 75, rate: 1.0, range: 150, chains: 4, hp: 140,
    },
  };

  /* ------------------------------------------------------- upgrade tracks
     Endless: cost of the next level = tower base cost * k * g^level.
     Effects (see sim.js calcStats): damage +30%/lv, rate +15%/lv, range +6%/lv,
     armor +40% hull/lv, area +8% blast radius (or +10% cone, +1 chain) per lv. */
  W.TRACKS = [
    { id: 'dmg', name: 'Damage', key: 'Q', k: 0.55, g: 1.25 },
    { id: 'rate', name: 'Fire rate', key: 'W', k: 0.6, g: 1.25 },
    { id: 'range', name: 'Range', key: 'E', k: 0.4, g: 1.38 },
    { id: 'armor', name: 'Armor', key: 'R', k: 0.3, g: 1.25 },
    { id: 'area', name: 'Blast area', key: 'T', k: 0.5, g: 1.35 },
  ];
  W.hasTrack = function (type, i) {
    const d = W.TOWERS[type];
    if (d.kind === 'wall') return false;
    if (i < 4) return true;
    return !!(d.splash || d.cone || d.chains);
  };
  W.trackName = function (type, i) {
    const d = W.TOWERS[type];
    if (i === 4) return d.cone ? 'Flame spread' : d.chains ? 'Chain length' : 'Blast area';
    if (i === 0 && d.slow) return 'Potency';
    if (i === 0 && type === 'venom') return 'Toxicity';
    return W.TRACKS[i].name;
  };

  /* --------------------------------------------------------------- enemies
     res = damage multipliers by damage type (missing = 1).
     cost = wave-budget points, unlock = first wave it can appear in.
     spawn = occupants released on foot when the vehicle is destroyed.
     ranged.ammo = shots it carries; once they are spent it just walks (so a long maze is not punished). */
  W.ENEMY_ORDER = ['scav', 'runner', 'slinger', 'brute', 'biker', 'buggy', 'hauler', 'warlord', 'dread'];
  W.ENEMIES = {
    scav: {
      name: 'Scavenger', note: 'Weak, steady', hp: 34, speed: 60, bounty: 5, steal: 1, r: 7, lane: 11, cost: 1, unlock: 1,
    },
    runner: {
      name: 'Runner', note: 'Fast, fragile', hp: 20, speed: 118, bounty: 5, steal: 1, r: 6, lane: 12, cost: 1.2, unlock: 2,
    },
    slinger: {
      name: 'Slinger', note: 'Shoots your towers until its ammo runs out', hp: 48, speed: 52, bounty: 9, steal: 1, r: 7, lane: 11, cost: 2.2, unlock: 4,
      ranged: { dmg: 7, rate: 0.8, range: 150, ammo: 10 },
    },
    brute: {
      name: 'Brute', note: 'Slow, armored', hp: 200, speed: 38, bounty: 16, steal: 2, r: 10, lane: 8, cost: 4, unlock: 5,
      res: { bullet: 0.5, fire: 0.75, pierce: 1.5 },
    },
    biker: {
      name: 'Biker', note: 'Very fast, drops its rider', hp: 62, speed: 150, bounty: 8, steal: 1, r: 9, lane: 9, cost: 2.6, unlock: 7,
      vehicle: true, spawn: [['scav', 1]], res: { toxic: 0.25, shock: 1.5 },
    },
    buggy: {
      name: 'Buggy', note: 'Tough car, 2 occupants', hp: 235, speed: 88, bounty: 18, steal: 2, r: 14, lane: 5, cost: 6.5, unlock: 9,
      vehicle: true, spawn: [['scav', 2]], res: { toxic: 0.25, bullet: 0.7, blast: 1.25, shock: 1.5 },
    },
    hauler: {
      name: 'Hauler', note: 'Armored rig with a gun turret', hp: 980, speed: 42, bounty: 55, steal: 4, r: 22, lane: 2, cost: 24, unlock: 14,
      vehicle: true, spawn: [['scav', 3], ['brute', 1]], ranged: { dmg: 9, rate: 1, range: 170, ammo: 18 },
      res: { toxic: 0.2, bullet: 0.5, fire: 0.8, blast: 1.25, pierce: 1.25, shock: 1.5 },
    },
    warlord: {
      name: 'Warlord', note: 'Mini-boss', hp: 300, speed: 44, bounty: 45, steal: 2, r: 13, lane: 3, boss: 1,
      res: { bullet: 0.6, pierce: 1.4 }, slowRes: 0.5,
    },
    dread: {
      name: 'Dreadnought', note: 'Boss rig', hp: 1000, speed: 32, bounty: 220, steal: 5, r: 30, lane: 0, boss: 2,
      vehicle: true, spawn: [['brute', 2], ['scav', 4]], ranged: { dmg: 12, rate: 1.4, range: 200, ammo: 40 },
      res: { toxic: 0.2, bullet: 0.5, fire: 0.8, shock: 1.3, pierce: 1.25 }, slowRes: 0.4,
    },
  };
})();
