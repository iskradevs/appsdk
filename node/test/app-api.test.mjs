import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { Hono } from 'hono';
import { defineAppApi } from '../dist/app-api.js';
import { compileAppApiSchema } from '../dist/app-api-schema.js';
import { appId, actorRef, ownerProfileId, otherId, hash, jwks, manifest, mounted, object, registry, token } from './app-api-fixture.mjs';
test('one frozen registry emits deterministic standard OpenAPI and canonical fixed routes', async () => {
  const method = { summary: 'List', description: 'Static description', inputSchema: structuredClone(object), outputSchema: { type: 'string' }, effect: 'read', handler: function internalSecretFunction() { return 'ok'; } };
  const api = defineAppApi({ apiVersion: '1', title: 'Author title', methods: { 'clients.list': method } });
  method.summary = 'Changed';
  method.inputSchema.additionalProperties = true;
  const f = manifest();
  try {
    const app = new Hono();
    api.mount(app, { appId, jwks, manifestPath: f.manifestPath });
    const response = await app.request('/__iskra_app_api/openapi.json');
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Iskra-App-API-Invocation-Sources'), 'api_key');
    assert.equal(await response.text(), api.documentBytes);
    assert.equal(hash(api.documentBytes), api.contractHash);
    const doc = JSON.parse(api.documentBytes), post = doc.paths['/__iskra_app_api/methods/clients.list'].post;
    assert.equal(doc.openapi, '3.1.1');
    assert.equal(doc.info.version, '1');
    assert.equal(post.operationId, 'clients.list');
    assert.equal(post.summary, 'List');
    assert.equal(post.requestBody.content['application/json'].schema.additionalProperties, false);
    assert.deepEqual(post.security, [{ CoreInvocation: [] }]);
    assert.equal(doc.components.securitySchemes.CoreInvocation.scheme, 'bearer');
    assert.ok(!api.documentBytes.includes('internalSecretFunction'));
    assert.ok(!api.documentBytes.includes(appId));
    assert.equal((await app.request('/viewer/__iskra_app_api/openapi.json')).status, 404);
  }
  finally {
    f.close();
  }
});
test('same bundle has byte-identical snapshot in separate processes with different data and environment', () => {
  const f = manifest(), g = manifest();
  writeFileSync(new URL('data.json', `file://${g.dir}/`), 'different business data');
  try {
    const run = (title, cwd) => spawnSync(process.execPath, [new URL('./app-api-fixture.mjs', import.meta.url).pathname, 'snapshot'], { cwd, encoding: 'utf8', env: { ...process.env, APP_TITLE: title, APP_SLUG: title, APP_ID: title, TZ: title === 'a' ? 'UTC' : 'Pacific/Honolulu' } });
    const a = run('a', f.dir), b = run('b', g.dir);
    assert.equal(a.status, 0, a.stderr);
    assert.equal(b.status, 0, b.stderr);
    assert.equal(a.stdout, b.stdout);
    const snapshot = JSON.parse(a.stdout);
    assert.equal(snapshot.contractHash, hash(snapshot.documentBytes));
  }
  finally {
    f.close();
    g.close();
  }
});
test('Go publication and SDK registration share schema fixtures including nullable, ref siblings and safe integers', () => {
  const fixtures = JSON.parse(readFileSync(new URL('../../internal/appapi/testdata/schema-cases.json', import.meta.url), 'utf8'));
  for (const fixture of fixtures) {
    const register = () => defineAppApi({ apiVersion: '1', title: 'Schema contract', schemas: fixture.models, methods: { 'clients.list': { summary: 'List clients', description: 'Shared output schema profile.', effect: 'read', inputSchema: object, outputSchema: fixture.schema, handler: () => null } } });
    if (!fixture.valid) {
      assert.throws(() => compileAppApiSchema(fixture.schema, fixture.models), undefined, fixture.name);
      assert.throws(register, undefined, fixture.name);
      continue;
    }
    assert.doesNotThrow(register, fixture.name);
    const validate = compileAppApiSchema(fixture.schema, fixture.models);
    for (const sample of fixture.values)
      assert.equal(validate(sample.value).ok, sample.valid, `${fixture.name}: ${JSON.stringify(sample.value)}`);
  }
});
test('Go publication and SDK registration share the object input profile', async t => {
  const fixtures = JSON.parse(readFileSync(new URL('../../internal/appapi/testdata/input-object-cases.json', import.meta.url), 'utf8'));
  for (const fixture of fixtures) {
    await t.test(fixture.name, () => {
      const register = () => defineAppApi({ apiVersion: '1', title: 'Object input contract', schemas: fixture.models, methods: { 'clients.list': { summary: 'List clients', description: 'Accepts object arguments narrowed by a local model.', effect: 'read', inputSchema: fixture.schema, outputSchema: { type: 'null' }, handler: () => null } } });
      if (!fixture.valid) {
        assert.throws(register, undefined, fixture.name);
        return;
      }
      assert.doesNotThrow(register, fixture.name);
      const validate = compileAppApiSchema(fixture.schema, fixture.models);
      for (const sample of fixture.values ?? [])
        assert.equal(validate(sample.value).ok, sample.valid, `${fixture.name}: ${JSON.stringify(sample.value)}`);
    });
  }
});
test('Go publication and SDK registration share required metadata text rules', async t => {
  const fixtures = JSON.parse(readFileSync(new URL('../../internal/appapi/testdata/metadata-text-cases.json', import.meta.url), 'utf8'));
  for (const field of fixtures.fields) {
    for (const fixture of fixtures.cases) {
      await t.test(`${field.name}/${fixture.name}`, () => {
        const value = fixture.value.repeat(fixture.lengthOffset === undefined ? 1 : field.maxLength + fixture.lengthOffset);
        const method = { summary: 'List clients', description: 'Required metadata contract.', effect: 'read', inputSchema: object, outputSchema: { type: 'null' }, handler: () => null };
        const definition = { apiVersion: '1', title: 'Metadata contract', methods: { 'clients.list': method } };
        if (field.name === 'title') definition.title = value;
        else if (field.name === 'errorDescription') method.errors = { '409': value };
        else method[field.name] = value;
        if (!fixture.valid) {
          assert.throws(() => defineAppApi(definition), /registry does not match/);
          return;
        }
        const document = JSON.parse(defineAppApi(definition).documentBytes);
        const operation = document.paths['/__iskra_app_api/methods/clients.list'].post;
        const emitted = field.name === 'title' ? document.info.title
          : field.name === 'resultDescription' ? operation.responses['200'].description
          : field.name === 'errorDescription' ? operation.responses['409'].description
          : operation[field.name];
        assert.equal(emitted, value);
      });
    }
  }
});
test('SDK object ref with nullable type emits the CORE fixture and rejects null before the handler', async () => {
  const fixtures = JSON.parse(readFileSync(new URL('../../internal/appapi/testdata/input-object-cases.json', import.meta.url), 'utf8'));
  const fixture = fixtures.find(value => value.name === 'nullable-type-object-ref');
  let calls = 0;
  const api = defineAppApi({ apiVersion: '1', title: 'Object input contract', schemas: fixture.models, methods: { 'clients.list': { summary: 'List clients', description: 'Accepts object arguments narrowed by a local model.', effect: 'read', inputSchema: fixture.schema, outputSchema: { type: 'null' }, handler: () => { calls++; return null; } } } });
  assert.equal(api.documentBytes, readFileSync(new URL('../../internal/appapi/testdata/input-object-sdk-openapi.json', import.meta.url), 'utf8'));
  assert.equal(api.contractHash, hash(api.documentBytes));
  const m = mounted(api);
  try {
    assert.equal((await m.request('{"limit":5}')).status, 200);
    assert.equal((await m.request('null')).status, 400);
    assert.equal(calls, 1);
  }
  finally {
    m.fixture.close();
  }
});
test('schema graph closes keywords and bounds expanded DAG cost and depth before compilation', () => {
  for (const schema of [{ type: ['number', 'string'] }, { type: 'array', items: { type: 'string' }, maxItems: 101 }, { type: 'array', items: { type: 'string' } }, { type: 'string', description: 'x'.repeat(2001) }])
    assert.throws(() => registry(() => null, { outputSchema: schema }));
  let schema = { type: 'string' };
  for (let i = 0; i < 16; i++)
    schema = { type: 'object', properties: { a: schema } };
  assert.throws(() => compileAppApiSchema(schema));
  const models = {};
  for (let i = 0; i < 12; i++)
    models[`M${i}`] = { type: 'object', properties: { a: i ? { $ref: `#/components/schemas/M${i - 1}` } : { type: 'string' }, b: i ? { $ref: `#/components/schemas/M${i - 1}` } : { type: 'string' } } };
  assert.throws(() => compileAppApiSchema({ $ref: '#/components/schemas/M11' }, models));
  const proto = JSON.parse('{"__proto__":{"type":"string"},"constructor":{"type":"integer"}}');
  const safe = defineAppApi({ apiVersion: '1', title: 'Safe models', schemas: proto, methods: { 'clients.list': { summary: 'List', description: 'safe', effect: 'read', inputSchema: object, outputSchema: { $ref: '#/components/schemas/__proto__' }, handler: () => 'value' } } });
  assert.ok(Object.hasOwn(JSON.parse(safe.documentBytes).components.schemas, '__proto__'));
});
test('registration bounds method ids, count, title, input root and manifest capability', () => {
  const method = { summary: 'List', description: 'description', effect: 'read', inputSchema: object, outputSchema: { type: 'null' }, handler: () => null };
  for (const id of ['', 'Upper', 'a/b', 'a.'.repeat(50) + 'a'])
    assert.throws(() => defineAppApi({ apiVersion: '1', title: 'T', methods: { [id]: method } }));
  assert.throws(() => defineAppApi({ apiVersion: '1', title: 'T', methods: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`m${i}`, method])) }));
  assert.throws(() => defineAppApi({ apiVersion: '1', title: 'T', methods: { a: { ...method, inputSchema: { type: 'array', maxItems: 10 } } } }));
  assert.throws(() => defineAppApi({ apiVersion: '1', title: 'x'.repeat(262145), methods: { a: method } }));
  const f = manifest();
  try {
    const value = JSON.parse(readFileSync(f.manifestPath));
    delete value.api;
    writeFileSync(f.manifestPath, JSON.stringify(value));
    assert.throws(() => registry().router({ appId, jwks, manifestPath: f.manifestPath }));
  }
  finally {
    f.close();
  }
});
test('signed HTTP invocation preserves app or profile actor independently from target owner', async t => {
  for (const [kind, sourceKind] of [['app', 'runtime_app'], ['profile', 'private_chat'], ['profile', 'api_key']]) {
    await t.test(sourceKind, async () => {
      let calls = 0, context;
      const api = registry((_args, ctx) => { calls++; context = ctx; return { ok: true }; }, { inputSchema: { type: 'object' } }), m = mounted(api);
      const claims = { actor_kind: kind, source_kind: sourceKind };
      try {
        const response = await m.request(JSON.stringify({ actor: { kind: 'profile', ref: otherId }, ownerProfileId: otherId, readOnly: false }), claims);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { ok: true });
        assert.equal(calls, 1);
        assert.deepEqual(context.actor, { kind, ref: actorRef });
        assert.equal(context.ownerProfileId, ownerProfileId);
        assert.equal(context.sourceKind, sourceKind);
        assert.equal(context.readOnly, true);
        assert.ok(Object.isFrozen(context));
        assert.ok(Object.isFrozen(context.actor));
        const raw = '{}', signed = await token(api, raw, claims);
        assert.equal((await m.app.request('/__iskra_app_api/methods/clients.list', { method: 'POST', headers: { authorization: `Bearer ${signed}` }, body: ' { } ' })).status, 401);
        assert.equal(calls, 1);
      }
      finally {
        m.fixture.close();
      }
    });
  }
});
test('HTTP rejects unsigned, runtime, viewer, forged headers and wrong signed targets before handler', async () => {
  let calls = 0;
  const api = registry(() => { calls++; return { ok: true }; }), m = mounted(api);
  try {
    for (const authorization of ['', 'Bearer runtime-secret', 'Bearer a.b.c'])
      assert.equal((await m.app.request('/__iskra_app_api/methods/clients.list', { method: 'POST', headers: { authorization }, body: '{}' })).status, 401);
    const now = Math.floor(Date.now() / 1000);
    // Граничные claims задают iat явно: fixture берёт iat в момент подписи,
    // и смена секунды после now сдвинула бы окно deadline_at на 1000 мс.
    for (const claims of [{ iss: 'iskra-apps' }, { aud: appId }, { request_id: 'invalid' }, { owner_profile_id: 'invalid' }, { actor_kind: 'viewer' }, { action_key: 'contains whitespace' }, { action_key: 'x'.repeat(129) }, { extra: 'x'.repeat(16384) }, { iat: now + 60, exp: now + 75, deadline_at: (now + 60) * 1000 + 10000 }, { aud: [otherId] }, { aud: [appId, otherId] }, { app_version: '2.0.0' }, { api_version: '2' }, { operation_id: 'clients.update' }, { effect: 'write', action_key: 'a' }, { contract_hash: '0'.repeat(64) }, { body_hash: '0'.repeat(64) }, { sub: 'invalid' }, { actor_kind: 'profile', source_kind: 'runtime_app' }, { source_kind: 'private_chat' }, { source_kind: 'api_key' }, { iat: now - 30, exp: now - 15, deadline_at: (now - 30) * 1000 + 10000 }, { iat: now, exp: now + 16, deadline_at: now * 1000 + 10000 }, { iat: now, exp: now + 15, deadline_at: now * 1000 + 10001 }, { iat: now, exp: now + 15, deadline_at: now * 1000 - 1 }])
      assert.equal((await m.request('{}', claims)).status, 401, JSON.stringify(claims));
    for (const header of [{ kid: 'unknown' }, { typ: 'JWT' }, { jku: 'https://attacker.invalid/keys' }, { crit: ['fake'], fake: true }])
      assert.equal((await m.request('{}', {}, header)).status, 401);
    const good = await token(api);
    const forged = good.slice(0, -8) + 'AAAAAAAA';
    assert.equal((await m.app.request('/__iskra_app_api/methods/clients.list', { method: 'POST', headers: { authorization: `Bearer ${forged}` }, body: '{}' })).status, 401);
    assert.equal(calls, 0);
    assert.equal((await m.request('{}', { actor_kind: 'profile', source_kind: 'private_chat', sub: ownerProfileId })).status, 200);
  }
  finally {
    m.fixture.close();
  }
});
test('invalid JSON, closed input, malformed output and handler errors reject without exposing private data', async () => {
  let calls = 0;
  const api = registry(() => { calls++; throw Error('secret-password db.sqlite /data/private'); });
  const m = mounted(api);
  try {
    for (const raw of ['{', '{"extra":"SECRET"}', '{"n":9007199254740992}']) {
      const response = await m.request(raw);
      assert.equal(response.status, 400);
      const text = await response.text();
      assert.ok(!text.includes('SECRET'));
      assert.ok(!text.includes('9007199254740992'));
    }
    assert.equal(calls, 0);
    const response = await m.request();
    assert.equal(response.status, 500);
    assert.ok(!(await response.text()).includes('secret-password'));
  }
  finally {
    m.fixture.close();
  }
  for (const handler of [() => ({ ok: 'bad' }), () => ({ ok: true, secret: undefined }), () => ({ ok: true, toJSON: () => ({ ok: true }) })]) {
    const bad = mounted(registry(handler));
    try {
      assert.equal((await bad.request()).status, 500);
    }
    finally {
      bad.fixture.close();
    }
  }
});
test('document probe is offline and dispatch fetches the fixed CORE JWKS URL without redirects', async () => {
  const original = globalThis.fetch, seen = [];
  globalThis.fetch = async (url, options) => { seen.push([String(url), options]); return new Response(JSON.stringify(jwks)); };
  const f = manifest();
  try {
    const api = registry(), app = api.router({ appId, apiUrl: 'https://core.invalid/__iskra/', manifestPath: f.manifestPath });
    assert.equal((await app.request('/__iskra_app_api/openapi.json')).status, 200);
    assert.equal(seen.length, 0);
    const response = await app.request('/__iskra_app_api/methods/clients.list', { method: 'POST', headers: { authorization: `Bearer ${await token(api)}` }, body: '{}' });
    assert.equal(response.status, 200);
    assert.equal(seen[0][0], 'https://core.invalid/__iskra/api/apps/jwks');
    assert.equal(seen[0][1].redirect, 'error');
  }
  finally {
    globalThis.fetch = original;
    f.close();
  }
});
test('shared raw wire fixtures preserve whitespace, unicode, escaping and numeric spellings through dispatch', async () => {
  const fixtures = JSON.parse(readFileSync(new URL('../../internal/appapi/testdata/wire-cases.json', import.meta.url), 'utf8'));
  let calls = 0;
  const api = registry(() => { calls++; return { ok: true }; }, { inputSchema: { type: 'object' } }), m = mounted(api);
  try {
    for (const fixture of fixtures) {
      assert.equal(hash(fixture.body), fixture.sha256);
      assert.equal((await m.request(fixture.body, { body_hash: fixture.sha256 })).status, 200);
    }
    assert.equal(calls, fixtures.length);
  }
  finally {
    m.fixture.close();
  }
});
test('HTTP byte limits reject oversized args and oversized JSON results', async () => {
  let calls = 0;
  const api = registry(() => { calls++; return 'x'.repeat(1048576); }, { inputSchema: { type: 'object' }, outputSchema: { type: 'string' } }), m = mounted(api);
  try {
    assert.equal((await m.request('{"value":"' + 'x'.repeat(65536) + '"}')).status, 413);
    assert.equal(calls, 0);
    assert.equal((await m.request()).status, 500);
    assert.equal(calls, 1);
  }
  finally {
    m.fixture.close();
  }
});
test('open schemas still enforce at most 100 entries in every result list', async () => {
  const m = mounted(registry(() => ({ items: Array.from({ length: 101 }, () => 0) }), { outputSchema: true }));
  try {
    assert.equal((await m.request()).status, 500);
  }
  finally {
    m.fixture.close();
  }
});
test('document size limit applies to aggregate valid static metadata', () => {
  const method = { summary: 'List', description: 'x'.repeat(2000), effect: 'read', inputSchema: object, outputSchema: { type: 'string', description: 'x'.repeat(2000) }, handler: () => '' };
  assert.throws(() => defineAppApi({ apiVersion: '1', title: 'Bounded', methods: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`m${i}`, method])) }));
});
test('JWKS rejects redirect status and bodies beyond 64 KiB before running a handler', async () => {
  const original = globalThis.fetch;
  const f = manifest();
  let calls = 0;
  try {
    for (const response of [() => new Response(null, { status: 302, headers: { location: 'https://attacker.invalid' } }), () => new Response('x'.repeat(65537))]) {
      globalThis.fetch = async () => response();
      const api = registry(() => { calls++; return { ok: true }; }), app = api.router({ appId, apiUrl: 'https://core.invalid/__iskra', manifestPath: f.manifestPath });
      const result = await app.request('/__iskra_app_api/methods/clients.list', { method: 'POST', headers: { authorization: `Bearer ${await token(api)}` }, body: '{}' });
      assert.equal(result.status, 401);
    }
    assert.equal(calls, 0);
  }
  finally {
    globalThis.fetch = original;
    f.close();
  }
});
test('CORE JWKS body fetch aborts within its bounded deadline over real HTTP', async () => {
  const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'application/json' }); response.write('{"keys":['); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const f = manifest();
  let calls = 0;
  try {
    const api = registry(() => { calls++; return { ok: true }; });
    const app = api.router({ appId, apiUrl: `http://127.0.0.1:${server.address().port}/__iskra`, manifestPath: f.manifestPath });
    const start = performance.now();
    const response = await app.request('/__iskra_app_api/methods/clients.list', { method: 'POST', headers: { authorization: `Bearer ${await token(api)}` }, body: '{}' });
    assert.equal(response.status, 401);
    assert.equal(calls, 0);
    assert.ok(performance.now() - start < 5000);
  }
  finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    f.close();
  }
});

test('JS registry maps reject malformed containers and retain optional and plain records', () => {
  const method = { summary: 'Read', description: 'Static', effect: 'read', inputSchema: object, outputSchema: { type: 'null' }, handler: () => null };
  const definition = { apiVersion: '1', title: 'JS registry', methods: { read: method } };
  const malformed = [null, [], Object.setPrototypeOf([], null), true, false, 1, 1n, Symbol('registry'), () => ({}), 'not a record', new Map(), new Date(), Object.create({ inherited: true })];
  for (const [index, schemas] of malformed.entries()) {
    assert.throws(() => defineAppApi({ ...definition, schemas }), /registry does not match/, `schemas case ${index}`);
  }
  for (const [index, methods] of [...malformed, Object.assign([], { read: method })].entries()) {
    assert.throws(() => defineAppApi({ ...definition, methods }), /registry does not match/, `methods case ${index}`);
  }
  for (const [index, errors] of malformed.entries()) {
    assert.throws(() => defineAppApi({ ...definition, methods: { read: { ...method, errors } } }), /registry does not match/, `errors case ${index}`);
  }
  for (const schemas of [undefined, {}, Object.create(null), JSON.parse('{"__proto__":{"type":"string"},"constructor":{"type":"integer"}}')]) {
    for (const errors of [undefined, {}, Object.assign(Object.create(null), { '409': 'Revision conflict' })]) {
      const api = defineAppApi({ ...definition, schemas, methods: Object.assign(Object.create(null), { read: { ...method, errors } }) });
      const document = JSON.parse(api.documentBytes);
      assert.deepEqual(document.components.schemas, schemas === undefined ? {} : JSON.parse(JSON.stringify(schemas)));
      assert.equal(document.paths['/__iskra_app_api/methods/read'].post.responses[200].content['application/json'].schema.type, 'null');
      if (errors?.[409]) assert.equal(document.paths['/__iskra_app_api/methods/read'].post.responses[409].description, errors[409]);
    }
  }
});

test('invalid public author error fields fall back to a bounded safe HTTP problem', async () => {
  const { AppApiError } = await import('../dist/app-api.js');
  for (const error of [new AppApiError('PRIVATE bad code', 409), new AppApiError('valid_code', 700), new AppApiError('valid_code', 399), new AppApiError('valid_code', 400.5), new AppApiError('valid_code', 409, 'PRIVATE'.repeat(100)), new Error('PRIVATE ordinary error')]) {
    const m = mounted(registry(() => { throw error; }));
    try {
      const response = await m.request();
      assert.equal(response.status, 500);
      assert.equal(response.headers.get('content-type'), 'application/problem+json');
      const body = await response.text();
      assert.equal(JSON.parse(body).code, 'operation_failed');
      assert.ok(!body.includes('PRIVATE'));
    } finally { m.fixture.close(); }
  }
});

test('Go publication and SDK registration share output-list page bounds', async t => {
  const fixtures = JSON.parse(readFileSync(new URL('../../internal/appapi/testdata/output-list-cases.json', import.meta.url), 'utf8'));
  for (const fixture of fixtures) {
    await t.test(fixture.name, () => {
      const register = () => defineAppApi({ apiVersion: '1', title: 'Output pages', schemas: fixture.models, methods: { 'clients.list': { summary: 'List', description: 'Bounded output pages.', effect: 'read', inputSchema: object, outputSchema: fixture.schema, handler: () => null } } });
      if (fixture.valid) assert.doesNotThrow(register, fixture.name);
      else assert.throws(register, undefined, fixture.name);
    });
  }
  assert.doesNotThrow(() => registry(() => null, { inputSchema: { type: 'object', properties: { rows: { type: 'array', maxItems: 101 }, other: { type: 'array' } } }, outputSchema: { type: 'null' } }));
});
