/* Last Barrel — the world leaderboard: one Cloudflare Worker in front of one D1 (SQLite) database.

   GET  /scores?r=<rules>[&limit=20]                    the best runs under that rules version, best first
   POST /scores  {id, n, w, k, t, b: [cols, rows], r}   enter a run; answers with its place and the top list

   One score: n name, w wave the run ended on, k raiders stopped, t game-seconds played, d when (ms, set here),
   b board size, r rules version (W.RULES in the game). `id` is made up by the game, one per run, so a score
   that is sent twice is stored once.

   A score cannot be proven from here. The game runs in the player's browser, so anyone who reads this file
   can post a made-up run. The checks below keep the board tidy, no more: clean names, numbers a real run
   could have produced, one row per run, and a cap on how many scores one sender can add.                  */

const NAME_MAX = 16, TOP = 20, TOP_MAX = 50, BODY_MAX = 2048;
const PER_10_MIN = 10, PER_DAY = 100; // new scores one sender may add (a shared connection can be a whole classroom)
const RANK_CAP = 1000;              // places are counted up to here; a run further down is "past 1,000"
const MIN10 = 10 * 60 * 1000, DAY = 24 * 60 * 60 * 1000;
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/* Which pages may call this. The game's own address comes from the ORIGINS setting; a page served from this
   computer is let in only while developing (DEV is set in .dev.vars, never on Cloudflare). */
function cors(req, env) {
  const o = req.headers.get('Origin') || '';
  const ok = !!o && (String(env.ORIGINS || '').split(',').some((s) => s.trim() === o) || (!!env.DEV && LOCAL.test(o)));
  return { ok, headers: ok ? { 'Access-Control-Allow-Origin': o, Vary: 'Origin' } : { Vary: 'Origin' } };
}
const json = (body, status, headers) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });

/* The same cleaning as cleanName in js/ui.js: no control, invisible or text-direction characters, no stacks of
   accents, single spaces, at most NAME_MAX characters. */
function cleanName(v) {
  if (typeof v !== 'string') return '';
  const s = v.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/gu, '').replace(/(\p{M}{2})\p{M}+/gu, '$1').replace(/\s+/g, ' ').trim();
  return Array.from(s).slice(0, NAME_MAX).join('').trim();
}
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);

/* What a run that ended on wave w can look like, with room to spare. Measured on the game's own wave maker:
   by wave 400 a wave has about 100 raiders (so about 40,000 in all), and no wave is fully on the field in less
   than 19 game-seconds. A run cannot get past wave 2 without stopping anyone. */
const plausible = (w, k, t) => k <= 40 * w + 1.2 * w * w && k >= w - 2 && t >= 10 * (w - 1);

/* Who is sending, for the cap only: a salted hash of the address, kept for a day in `hits` and never stored
   with a score. IPv6 senders are counted by their /64, since one line usually owns all of it. */
async function senderKey(req, env) {
  let ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  if (ip.includes(':')) ip = ip.split(':').slice(0, 4).join(':');
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(env.SALT || '') + '|' + ip));
  return Array.from(new Uint8Array(d).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');
}

const ORDER = 'wave DESC, kills DESC, secs ASC, at ASC'; // further, then more stopped, then quicker, then earlier
async function top(env, rules, limit) {
  const { results } = await env.DB.prepare(`SELECT name, wave, kills, secs, at FROM scores WHERE rules = ? ORDER BY ${ORDER} LIMIT ?`)
    .bind(rules, limit).all();
  return results.map((r) => ({ n: r.name, w: r.wave, k: r.kills, t: r.secs, d: r.at }));
}
/* How many runs are ahead of this one. Four narrow walks along the ranking index, one per tie-break, each
   stopped at RANK_CAP: the cost is the place itself, however many scores the table holds. */
async function placeOf(env, r) {
  const part = (where) => `(SELECT COUNT(*) FROM (SELECT 1 FROM scores WHERE rules = ?1 AND ${where} LIMIT ${RANK_CAP}))`;
  const row = await env.DB.prepare(
    `SELECT ${part('wave > ?2')} + ${part('wave = ?2 AND kills > ?3')} + ${part('wave = ?2 AND kills = ?3 AND secs < ?4')} + ` +
    `${part('wave = ?2 AND kills = ?3 AND secs = ?4 AND at < ?5')} AS ahead`).bind(r.rules, r.wave, r.kills, r.secs, r.at).first();
  return Math.min(row.ahead, RANK_CAP) + 1;
}

async function list(url, env, c) {
  const rules = int(Number(url.searchParams.get('r')), 1, 100000);
  if (rules == null) return json({ error: 'Which rules? Add ?r=' }, 400, c.headers);
  const limit = int(Number(url.searchParams.get('limit') || TOP), 1, TOP_MAX) || TOP;
  return json({ scores: await top(env, rules, limit) }, 200, { ...c.headers, 'Cache-Control': 'public, max-age=20' });
}

async function enter(req, env, c) {
  const bad = (msg, status) => json({ error: msg }, status || 400, c.headers);
  const text = await req.text();
  if (text.length > BODY_MAX) return bad('Too much data', 413);
  let o = null;
  try { o = JSON.parse(text); } catch (e) { /* handled below */ }
  if (!o || typeof o !== 'object') return bad('That is not a score');

  const id = typeof o.id === 'string' && /^[A-Za-z0-9_-]{12,40}$/.test(o.id) ? o.id : null;
  const name = cleanName(o.n);
  const wave = int(o.w, 1, 5000), kills = int(o.k, 0, 1e9), secs = int(o.t, 0, 1e7), rules = int(o.r, 1, 100000);
  const cols = Array.isArray(o.b) ? int(o.b[0], 6, 80) : null, rows = Array.isArray(o.b) ? int(o.b[1], 6, 80) : null;
  if (!id || wave == null || kills == null || secs == null || rules == null || cols == null || rows == null) return bad('That is not a score');
  if (!name) return bad('A score needs a name');
  if (!plausible(wave, kills, secs)) return bad('Those numbers do not add up to a real run');

  const now = Date.now();
  let row = await env.DB.prepare('SELECT rules, wave, kills, secs, at FROM scores WHERE id = ?').bind(id).first();
  if (!row) { // a new run (one that is sent again just gets its place again)
    const who = await senderKey(req, env);
    await env.DB.prepare('DELETE FROM hits WHERE at < ?').bind(now - DAY).run();
    const h = await env.DB.prepare('SELECT COUNT(*) AS day, COALESCE(SUM(at > ?2), 0) AS recent FROM hits WHERE sender = ?1').bind(who, now - MIN10).first();
    if (h.recent >= PER_10_MIN || h.day >= PER_DAY) return bad('Too many scores from this connection. Try again later.', 429);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO scores (id, name, wave, kills, secs, bcols, brows, rules, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
        .bind(id, name, wave, kills, secs, cols, rows, rules, now),
      env.DB.prepare('INSERT INTO hits (sender, at) VALUES (?, ?)').bind(who, now),
    ]);
    row = { rules, wave, kills, secs, at: now };
  }
  const [place, scores] = await Promise.all([placeOf(env, row), top(env, row.rules, TOP)]);
  return json({ ok: true, place, past: place > RANK_CAP, scores }, 200, c.headers);
}

export default {
  async fetch(req, env) {
    const c = cors(req, env);
    try {
      const url = new URL(req.url);
      if (url.pathname !== '/scores') return json({ error: 'Nothing here' }, 404, c.headers);
      if (req.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: { ...c.headers, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } });
      }
      if (req.method === 'GET') return await list(url, env, c);
      if (req.method === 'POST') return c.ok ? await enter(req, env, c) : json({ error: 'Scores are entered from the game' }, 403, c.headers);
      return json({ error: 'GET or POST' }, 405, { ...c.headers, Allow: 'GET, POST, OPTIONS' });
    } catch (e) {
      console.error(e && e.stack ? e.stack : e);
      return json({ error: 'The leaderboard tripped over something' }, 500, c.headers);
    }
  },
};
