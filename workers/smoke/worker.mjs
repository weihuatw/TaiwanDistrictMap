import taipei from './taipei.json' with { type: 'json' };

const periods = ['morning', 'afternoon', 'evening', 'night'];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const day = 86400000;
const taipeiDate = (timestamp) => new Date(timestamp + 8 * 3600000).toISOString().slice(0, 10);

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[j];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
  }
  return inside;
}

export function inTaipei(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const polygons = taipei.type === 'Polygon' ? [taipei.coordinates] : taipei.coordinates;
  return polygons.some(([outer, ...holes]) => inRing(x, y, outer) && !holes.some(ring => inRing(x, y, ring)));
}

async function verify(token, action, env) {
  if (typeof token !== 'string' || !token || token.length > 2048 || !env.TURNSTILE_SECRET) return false;
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token }),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return false;
  const result = await response.json();
  return result.success === true && result.hostname === new URL(env.FRONTEND_ORIGIN).hostname && result.action === action;
}

async function fingerprint(ip, secret) {
  const codec = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', codec.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, codec.encode(ip))), x => x.toString(16).padStart(2, '0')).join('');
}

async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let size = 0, text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 8192) { await reader.cancel(); return; }
    text += decoder.decode(value, { stream: true });
  }
  try { return JSON.parse(text + decoder.decode()); } catch { return undefined; }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const headers = { 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (origin === env.FRONTEND_ORIGIN) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Content-Type';
    }
    const respond = (data, status = 200) => Response.json(data, { status, headers });
    const path = new URL(request.url).pathname;
    const voteId = path.match(/^\/v1\/reports\/([a-f0-9-]+)\/votes$/i)?.[1];
    if (path !== '/v1/reports' && !voteId) return respond({ error: 'not_found' }, 404);
    if (request.method === 'OPTIONS' && origin === env.FRONTEND_ORIGIN) return new Response(null, { status: 204, headers });
    const now = Date.now();
    const cutoff = taipeiDate(now - 29 * day);
    try {
      if (request.method === 'GET' && !voteId) {
        const { results } = await env.DB.prepare(`SELECT id, lon, lat, kind, frequency, observed, periods, note,
          (SELECT COUNT(*) FROM votes WHERE report_id = reports.id) AS votes
          FROM reports WHERE observed >= ? ORDER BY observed DESC, created DESC, id LIMIT 5000`).bind(cutoff).all();
        return respond({ reports: results, sitekey: env.TURNSTILE_SITEKEY ?? null });
      }
      if (request.method !== 'POST') return respond({ error: 'method' }, 405);
      if (origin !== env.FRONTEND_ORIGIN) return respond({ error: 'origin' }, 403);
      const ip = request.headers.get('CF-Connecting-IP');
      if (!env.VISITOR_SECRET || !ip) return respond({ error: 'unavailable' }, 503);
      if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json') return respond({ error: 'invalid' }, 400);
      const body = await readBody(request);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return respond({ error: 'invalid' }, 400);
      const action = voteId ? 'smoke_vote' : 'smoke_report';
      if (!await verify(body.token, action, env)) return respond({ error: 'verification' }, 403);
      const visitor = await fingerprint(ip, env.VISITOR_SECRET);
      if (voteId) {
        if (!uuid.test(voteId)) return respond({ error: 'invalid' }, 400);
        const result = await env.DB.prepare(`INSERT INTO votes (report_id, voter)
          SELECT id, ? FROM reports WHERE id = ? AND observed >= ? ON CONFLICT DO NOTHING`)
          .bind(visitor, voteId, cutoff).run();
        if (result.meta.changes) return respond({ added: true }, 201);
        const exists = await env.DB.prepare('SELECT 1 FROM votes WHERE report_id = ? AND voter = ?').bind(voteId, visitor).first();
        return exists ? respond({ added: false }) : respond({ error: 'not_found' }, 404);
      }
      const { id, lon, lat, kind, frequency, observed, note } = body;
      const datestring = typeof observed === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(observed) && Date.parse(observed);
      if (typeof id !== 'string' || !uuid.test(id) || !inTaipei(lon, lat)
        || !['smoking', 'smell'].includes(kind) || !['often', 'sometimes'].includes(frequency)
        || !datestring || new Date(datestring).toISOString().slice(0, 10) !== observed
        || observed < cutoff || observed > taipeiDate(now)
        || !Array.isArray(body.periods) || body.periods.length > periods.length || !body.periods.every(p => periods.includes(p))
        || typeof note !== 'string' || [...note].length > 120 || /[\u0000-\u001f\u007f]/.test(note)) {
        return respond({ error: 'invalid' }, 400);
      }
      const values = [id, lon, lat, kind, frequency, observed, [...new Set(body.periods)].join(','), note.trim(), visitor];
      const result = await env.DB.prepare(`INSERT INTO reports (id, lon, lat, kind, frequency, observed, periods, note, author)
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE
        (SELECT COUNT(*) FROM reports WHERE author = ? AND created >= unixepoch() - 86400) < 15
        ON CONFLICT DO NOTHING`).bind(...values, visitor).run();
      if (result.meta.changes) return respond({ id }, 201);
      const existing = await env.DB.prepare('SELECT id FROM reports WHERE id = ? AND author = ?').bind(id, visitor).first();
      return existing ? respond({ id }) : respond({ error: 'limit' }, 429);
    } catch {
      return respond({ error: 'unavailable' }, 503);
    }
  },
};
