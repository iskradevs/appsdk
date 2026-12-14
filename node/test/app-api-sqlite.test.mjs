import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { DatabaseSync, constants } from 'node:sqlite';
import test from 'node:test';
import { defineAppApi } from '../dist/app-api.js';
import { openAppApiDatabase } from '../dist/app-api-sqlite.js';
import { actorRef, otherId, ownerProfileId, manifest, mounted, object } from './app-api-fixture.mjs';
function setup(handler, opts = {}) {
  const f = manifest(), db = openAppApiDatabase(join(f.dir, 'state.sqlite'));
  db.exec('CREATE TABLE counter (value INTEGER NOT NULL); INSERT INTO counter VALUES (0)');
  const api = defineAppApi({ apiVersion: '1', title: 'Counter', methods: { 'clients.list': { summary: 'Increment', description: 'Atomic counter with optimistic revision', effect: 'write', inputSchema: { type: 'object', properties: { revision: { type: 'integer' } }, additionalProperties: false }, outputSchema: { type: 'integer' }, handler: (args, ctx) => handler(db, args, ctx) } } });
  const m = mounted(api, { database: db, ...opts });
  return { db, api, ...m, close: () => { m.fixture.close(); db.close(); f.close(); }, value: () => db.prepare('SELECT value FROM counter').get().value };
}
const increment = (db, args) => {
  const current = db.prepare('SELECT value FROM counter').get().value;
  if (args.revision !== undefined && args.revision !== current)
    throw Error('stale revision');
  db.exec('UPDATE counter SET value=value+1');
  return current + 1;
};
test('portable database handle retains native SQL, binary bindings and constructor options', () => {
  const db = openAppApiDatabase(new TextEncoder().encode(':memory:'), { readBigInts: true, timeout: 100 });
  try {
    assert.ok(db instanceof DatabaseSync);
    db.exec('CREATE TABLE blobs (payload BLOB, label TEXT, quantity INTEGER)');
    const bytes = new Uint8Array([1, 2, 3]);
    const named = db.prepare('INSERT INTO blobs VALUES ($payload, $label, $quantity)');
    assert.equal(named.run({ payload: new DataView(bytes.buffer, 1, 2), label: 'named', quantity: 3n }).changes, 1n);
    db.prepare('INSERT INTO blobs VALUES (?, ?, ?)').run(new Uint8Array([4]), 'anonymous', 7);
    const rows = db.prepare('SELECT * FROM blobs ORDER BY rowid').all();
    assert.equal(rows.length, 2);
    assert.deepEqual([...rows[0].payload], [2, 3]);
    assert.deepEqual([...rows[1].payload], [4]);
    assert.equal(db.prepare('SELECT quantity FROM blobs WHERE label = $label').get({ label: 'named' }).quantity, 3n);
    assert.equal(db.isTransaction, false);
  } finally {
    db.close();
  }
});
test('profile write to another owner replays exact saved result before revision check', async () => {
  const api = defineAppApi({ apiVersion: '1', title: 'T', methods: { a: { summary: 'Write', description: 'atomic', effect: 'write', inputSchema: object, outputSchema: { type: 'null' }, handler: () => null } } });
  const f = manifest();
  try {
    assert.throws(() => api.router({ manifestPath: f.manifestPath, appId: actorRef }), /database/i);
  }
  finally {
    f.close();
  }
  const contexts = [];
  const m = setup((db, args, ctx) => { contexts.push(ctx); return increment(db, args); });
  const claims = { effect: 'write', action_key: 'same', actor_kind: 'profile', source_kind: 'private_chat', sub: otherId };
  try {
    for (const action_key of ['', 'contains whitespace', 'x'.repeat(129), '\t'])
      assert.equal((await m.request('{}', { effect: 'write', action_key })).status, 401);
    assert.equal(m.value(), 0);
    const a = await m.request('{"revision":0}', claims), raw = await a.text();
    assert.equal(a.status, 200);
    assert.equal(raw, '1');
    assert.deepEqual(contexts[0].actor, { kind: 'profile', ref: otherId });
    assert.equal(contexts[0].ownerProfileId, ownerProfileId);
    assert.equal(contexts[0].sourceKind, 'private_chat');
    const b = await m.request('{"revision":0}', claims);
    assert.equal(b.status, 200);
    assert.equal(await b.text(), raw);
    assert.equal(contexts.length, 1);
    assert.equal(m.value(), 1);
    for (const body of ['{"revision":1}', ' {"revision":0} '])
      assert.equal((await m.request(body, claims)).status, 409);
    assert.equal(m.value(), 1);
    assert.equal(m.db.prepare('SELECT count(*) AS n FROM __iskra_api_actions').get().n, 1);
  }
  finally {
    m.close();
  }
});
test('ledger isolates actor and owner and does not include app revision in action identity', async () => {
  const m = setup(increment);
  try {
    const write = (claims = {}) => m.request('{}', { effect: 'write', action_key: 'key', ...claims });
    assert.equal(await (await write()).text(), '1');
    assert.equal(await (await write({ sub: otherId })).text(), '2');
    assert.equal(await (await write({ owner_profile_id: otherId })).text(), '3');
    assert.equal(await (await write({ actor_kind: 'profile', source_kind: 'private_chat' })).text(), '4');
    const next = mounted(m.api, { database: m.db, version: '2.0.0' });
    try {
      const replay = await next.request('{}', { effect: 'write', action_key: 'key', app_version: '2.0.0' });
      assert.equal(replay.status, 200);
      assert.equal(await replay.text(), '1');
      assert.equal(m.value(), 4);
    }
    finally {
      next.fixture.close();
    }
  }
  finally {
    m.close();
  }
});
test('profile writes replay only through the original authorization source', async () => {
  const m = setup(increment);
  try {
    for (const [source, other, revision] of [['private_chat', 'api_key', 0], ['api_key', 'private_chat', 1]]) {
      const body = JSON.stringify({ revision });
      const write = sourceKind => m.request(body, { actor_kind: 'profile', source_kind: sourceKind, effect: 'write', action_key: source });
      const first = await write(source);
      assert.equal(first.status, 200);
      assert.equal(await first.text(), String(revision + 1));

      const conflict = await write(other);
      assert.equal(conflict.status, 409);
      assert.equal((await conflict.json()).code, 'action_conflict');

      const replay = await write(source);
      assert.equal(replay.status, 200);
      assert.equal(await replay.text(), String(revision + 1));
      assert.equal(m.value(), revision + 1);
    }
  }
  finally {
    m.close();
  }
});
test('result validation, thrown handlers, Promise and nested transactions roll back business and ledger', async () => {
  for (const finish of [() => 'invalid result', () => { throw Error('private'); }, () => Promise.resolve(1), db => { db.exec('BEGIN'); return 1; }, db => { db.exec('SAVEPOINT authored'); return 1; }, db => {
      try {
        db.exec('BEGIN');
      }
      catch { }
      return 1;
    }]) {
    const m = setup(db => { db.exec('UPDATE counter SET value=value+1'); return finish(db); });
    try {
      const response = await m.request('{}', { effect: 'write', action_key: 'failed' });
      assert.equal(response.status, 500);
      assert.equal(m.value(), 0);
      assert.equal(m.db.prepare('SELECT count(*) AS n FROM __iskra_api_actions').get().n, 0);
    }
    finally {
      m.close();
    }
  }
  const db = openAppApiDatabase(':memory:');
  db.exec('CREATE TABLE counter(value INTEGER);INSERT INTO counter VALUES(0)');
  const api = defineAppApi({ apiVersion: '1', title: 'Async', methods: { 'clients.list': { summary: 'Async', description: 'Invalid async mutation', effect: 'write', inputSchema: object, outputSchema: { type: 'integer' }, handler: async () => { await Promise.resolve(); db.exec('UPDATE counter SET value=1'); return 1; } } } });
  const m = mounted(api, { database: db });
  try {
    assert.equal((await m.request('{}', { effect: 'write', action_key: 'async' })).status, 500);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(db.prepare('SELECT value FROM counter').get().value, 0);
  }
  finally {
    m.fixture.close();
    db.close();
  }
});
test('signed deadline expiring during a write rolls back business and ledger before COMMIT', async () => {
  const realNow = Date.now;
  let now = realNow();
  const m = setup(db => { db.exec('UPDATE counter SET value=value+1'); now += 10001; return 1; });
  Date.now = () => now;
  try {
    const response = await m.request('{}', { effect: 'write', action_key: 'deadline' });
    assert.equal(response.status, 408);
    assert.equal(m.value(), 0);
    assert.equal(m.db.prepare('SELECT count(*) AS n FROM __iskra_api_actions').get().n, 0);
  }
  finally {
    Date.now = realNow;
    m.close();
  }
});
test('lost response after commit and process restart retain one business effect in the same SQLite file', () => {
  const f = manifest(), path = join(f.dir, 'persistent.sqlite');
  try {
    const run = mode => spawnSync(process.execPath, ['test/app-api-sqlite-child.mjs', path, mode], { encoding: 'utf8' });
    const first = run('lose');
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout, '');
    const retry = run('replay');
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(retry.stdout, '1');
    const db = new DatabaseSync(path);
    try {
      assert.equal(db.prepare('SELECT value FROM counter').get().value, 1);
      assert.equal(db.prepare('SELECT count(*) AS n FROM __iskra_api_actions').get().n, 1);
    }
    finally {
      db.close();
    }
  }
  finally {
    f.close();
  }
});
test('foreign database retains its authorizer when write mounting is rejected', () => {
  const db = new DatabaseSync(':memory:');
  let checked = 0;
  db.setAuthorizer(action => { checked++; return action === constants.SQLITE_CREATE_TABLE ? constants.SQLITE_DENY : constants.SQLITE_OK; });
  const api = defineAppApi({ apiVersion: '1', title: 'Foreign', methods: { a: { summary: 'Write', description: 'atomic', effect: 'write', inputSchema: object, outputSchema: { type: 'null' }, handler: () => null } } });
  const f = manifest();
  try {
    assert.throws(() => api.router({ database: db, manifestPath: f.manifestPath, appId: actorRef }), /openAppApiDatabase/);
    assert.throws(() => db.exec('CREATE TABLE forbidden(id INTEGER)'));
    assert.ok(checked > 0);
  }
  finally {
    db.close();
    f.close();
  }
});
test('caught or prepared COMMIT and SAVEPOINT cannot escape the SDK transaction', async () => {
  for (const command of ['COMMIT', 'SAVEPOINT authored']) {
    let prepared;
    const m = setup(db => {
      db.exec('UPDATE counter SET value=value+1');
      try {
        prepared.run();
      }
      catch { }
      return 1;
    });
    prepared = m.db.prepare(command);
    try {
      const response = await m.request('{}', { effect: 'write', action_key: 'guard' });
      assert.equal(response.status, 500, command);
      assert.equal(m.value(), 0, command);
      assert.equal(m.db.prepare('SELECT count(*) AS n FROM __iskra_api_actions').get().n, 0);
    }
    finally {
      m.close();
    }
  }
});

test('public author errors preserve HTTP status, roll back writes and retain prior action replay', async () => {
  const { AppApiError } = await import('../dist/app-api.js');
  const m = setup((db, args) => {
    const revision = db.prepare('SELECT value FROM counter').get().value;
    db.exec('UPDATE counter SET value=value+1');
    if (args.revision !== revision) throw new AppApiError('revision_conflict', 409);
    return revision + 1;
  });
  try {
    assert.equal(await (await m.request('{"revision":0}', { effect: 'write', action_key: 'accepted' })).text(), '1');
    const stale = await m.request('{"revision":0}', { effect: 'write', action_key: 'stale-new-action' });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, 'revision_conflict');
    assert.equal(m.value(), 1);
    const replay = await m.request('{"revision":0}', { effect: 'write', action_key: 'accepted' });
    assert.equal(replay.status, 200);
    assert.equal(await replay.text(), '1');
    assert.equal(m.value(), 1);
    assert.equal(m.db.prepare('SELECT count(*) AS n FROM __iskra_api_actions').get().n, 1);
  } finally { m.close(); }
});
