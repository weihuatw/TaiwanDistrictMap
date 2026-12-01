import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker, { inTaipei } from '../workers/smoke/worker.mjs';
import { parseRoute, transferTheme } from '../src/routing/hash-router.ts';

test('Taipei smoke routes retain only Taipei districts', () => {
  assert.deepEqual(parseRoute('#/smoke/63000/63000010').ids, ['63000', '63000010']);
  assert.deepEqual(transferTheme(parseRoute('#/admin/65000/65000010'), 'smoke').ids, ['63000']);
  assert.throws(() => parseRoute('#/smoke/63000/63000010/63000010001'));
});

test('smoke API publishes exact coordinates, deduplicates votes, and reflects direct deletion', async t => {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  database.exec(readFileSync(new URL('../workers/smoke/migrations/0001_reports.sql', import.meta.url), 'utf8'));
  const origin = 'https://weihuatw.github.io';
  const env = {
    DB: { prepare(sql) { return { bind(...params) {
      const statement = database.prepare(sql);
      return {
        all: async () => ({ results: statement.all(...params) }),
        first: async () => statement.get(...params),
        run: async () => ({ meta: statement.run(...params) }),
      };
    } }; } },
    FRONTEND_ORIGIN: origin, TURNSTILE_SECRET: 'local-test', VISITOR_SECRET: 'local-test', TURNSTILE_SITEKEY: 'public',
  };
  t.mock.method(globalThis, 'fetch', async (_url, options) => Response.json({
    success: true, hostname: new URL(origin).hostname, action: options.body.get('response'),
  }));
  const id = crypto.randomUUID();
  const lon = 121.56451234, lat = 25.03752345;
  const observed = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date());
  const base = 'https://worker.example/v1/reports';
  const post = (suffix, body, ip = '192.0.2.1') => worker.fetch(new Request(base + suffix, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
    body: JSON.stringify(body),
  }), env);
  assert(inTaipei(lon, lat));
  assert(!inTaipei(120.3, 22.6));
  const report = { id, lon, lat, kind: 'smell', frequency: 'often', observed, periods: ['evening'], note: '路口附近', token: 'smoke_report' };
  assert.equal((await post('', { ...report, lon: 120.3 })).status, 400);
  assert.equal((await post('', { ...report, token: 'smoke_vote' })).status, 403);
  assert.equal((await post('', report)).status, 201);
  assert.equal((await post('', report)).status, 200);
  const votes = '/' + id + '/votes';
  assert.equal((await post(votes, { token: 'smoke_vote' }, '192.0.2.2')).status, 201);
  assert.equal((await post(votes, { token: 'smoke_vote' }, '192.0.2.2')).status, 200);
  const get = async () => (await (await worker.fetch(new Request(base), env)).json()).reports;
  assert.deepEqual(await get(), [{ id, lon, lat, kind: 'smell', frequency: 'often', observed, periods: 'evening', note: '路口附近', votes: 1 }]);
  database.prepare('DELETE FROM reports WHERE id = ?').run(id);
  assert.deepEqual(await get(), []);
  assert.equal(database.prepare('SELECT COUNT(*) AS count FROM votes').get().count, 0);
});
