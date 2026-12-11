'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ketrag-test-'));
const app = require('../server');

let server, base;
test.before(() => new Promise((r) => { server = app.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }); }));
test.after(() => server.close());

function client() {
  let cookie = '';
  return async (p, opts = {}) => {
    const headers = { ...(opts.headers || {}) };
    if (cookie) headers.cookie = cookie;
    if (opts.json) { headers['content-type'] = 'application/json'; opts.body = JSON.stringify(opts.json); }
    const res = await fetch(base + p, { ...opts, headers });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, body: ct.includes('json') ? await res.json() : await res.arrayBuffer() };
  };
}

test('Registrierung, Meldung mit Foto, Spur und Berechtigungen', async () => {
  const a = client(), b = client(), anon = client();

  assert.equal((await anon('/api/reports')).status, 401);
  assert.equal((await a('/api/register', { method: 'POST', json: { email: 'a@x.ch', name: 'A', password: 'kurz' } })).status, 400);
  assert.equal((await a('/api/register', { method: 'POST', json: { email: 'a@x.ch', name: 'Anna', password: 'geheim123' } })).status, 200);
  const me = (await a('/api/me')).body.user;
  assert.equal(me.name, 'Anna');
  assert.equal(me.is_admin, 1);
  assert.equal((await b('/api/register', { method: 'POST', json: { email: 'A@x.ch', name: 'Dup', password: 'geheim123' } })).status, 409);
  assert.equal((await b('/api/register', { method: 'POST', json: { email: 'b@x.ch', name: 'Beat', password: 'geheim123' } })).status, 200);

  const fd = new FormData();
  fd.append('lat', '47.04'); fd.append('lng', '9.07'); fd.append('accuracy', '8');
  fd.append('category', 'Baustelle'); fd.append('description', 'Weg gesperrt');
  fd.append('photo', new Blob([Buffer.from([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' }), 'foto.jpg');
  const created = await b('/api/reports', { method: 'POST', body: fd });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.ok(created.body.photo_url);

  assert.equal((await anon(created.body.photo_url)).status, 401);
  assert.equal((await a(created.body.photo_url)).status, 200);

  const list = (await a('/api/reports')).body;
  assert.equal(list.length, 1);
  assert.equal(list[0].user_name, 'Beat');

  const bad = new FormData(); bad.append('lat', 'x'); bad.append('lng', '9'); bad.append('category', 'Baustelle');
  assert.equal((await b('/api/reports', { method: 'POST', body: bad })).status, 400);

  // Andere Person (nicht Admin) darf nicht ändern; Admin schon.
  const c = client();
  await c('/api/register', { method: 'POST', json: { email: 'c@x.ch', name: 'Cla', password: 'geheim123' } });
  assert.equal((await c(`/api/reports/${created.body.id}`, { method: 'PATCH', json: { status: 'erledigt' } })).status, 403);
  assert.equal((await a(`/api/reports/${created.body.id}`, { method: 'PATCH', json: { status: 'erledigt' } })).status, 200);
  assert.equal((await b('/api/reports')).body[0].status, 'erledigt');

  const now = Date.now();
  const tr = await b('/api/track', { method: 'POST', json: { points: [
    { lat: 47.04, lng: 9.07, accuracy: 5, t: new Date(now - 60000).toISOString() },
    { lat: 47.041, lng: 9.071, accuracy: 5, t: new Date(now).toISOString() },
    { lat: 999, lng: 9, t: new Date(now).toISOString() },
  ] } });
  assert.equal(tr.body.saved, 2);
  assert.equal((await b('/api/track')).body.length, 2);
  assert.equal((await a('/api/track')).body.length, 0, 'Spur ist privat');

  assert.equal((await b(`/api/reports/${created.body.id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await a('/api/reports')).body.length, 0);

  await b('/api/logout', { method: 'POST' });
  assert.equal((await b('/api/reports')).status, 401);
  assert.equal((await b('/api/login', { method: 'POST', json: { email: 'b@x.ch', password: 'falsch123' } })).status, 401);
  assert.equal((await b('/api/login', { method: 'POST', json: { email: 'b@x.ch', password: 'geheim123' } })).status, 200);
});
