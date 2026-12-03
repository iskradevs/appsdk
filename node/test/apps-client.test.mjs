import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { IskraClient, IskraAPIError } from '../dist/client.js';
import { appApiProfile as profile } from '../dist/app-api-profile.generated.js';
const appId = 'a1111111-1111-4111-8111-111111111111';
const method = { operation_id: 'clients.update', summary: 'Update', description: 'Update client', effect: 'write', arguments_schema: { type: 'object' }, result_schema: { type: 'object' } };
const catalog = { apps: [], methods: [method], app_id: appId, api_version: '1', app_version: '1.0.0', contract_hash: 'a'.repeat(64) };
async function server(t, handle) {
  const calls = [];
  const http = createServer(async (request, response) => { let body = ''; for await (const chunk of request)
    body += chunk; const call = { url: request.url, headers: request.headers, body, request, response }; calls.push(call); await handle(call, calls.length); });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => new Promise(resolve => { http.closeAllConnections(); http.close(resolve); }));
  const origin = `http://127.0.0.1:${http.address().port}`;
  return { calls, origin, client: new IskraClient({ apiUrl: origin + '/__iskra/', runtimeToken: 'app_runtime_secret', token: 'viewer_secret', identityToken: 'identity_secret' }) };
}
function json(response, value, status = 200) { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); }
test('argument validation exposes the same safe path corpus through the consumer SDK', async t => {
  const fixtures = JSON.parse(await readFile(new URL('../../internal/appapi/testdata/error-path-cases.json', import.meta.url), 'utf8'));
  for (const fixture of fixtures) {
    await t.test(fixture.name, async t => {
      const s = await server(t, ({ response }) => json(response, { code: 'invalid_args', params: { path: fixture.path }, detail: 'PRIVATE_DETAIL', stack: 'PRIVATE_STACK' }, 400));
      await assert.rejects(s.client.apps(appId, { apiVersion: '1' }).method('clients.update').call({ limit: 0 }), error => {
        assert.ok(error instanceof IskraAPIError);
        assert.equal(error.status, 400);
        assert.equal(error.code, 'invalid_args');
        assert.equal(error.path, fixture.valid ? fixture.path : undefined);
        assert.ok(!JSON.stringify(error).includes('PRIVATE_'));
        return true;
      });
    });
  }
});
test('consumer SDK omits paths outside argument validation', async t => {
  for (const [code, status] of [['unknown_error', 400], ['invalid_invocation', 401], ['invalid_args', 500]]) {
    const s = await server(t, ({ response }) => json(response, { code, params: { path: '/PRIVATE_PATH' } }, status));
    await assert.rejects(s.client.apps(appId, { apiVersion: '1' }).method('clients.update').call({}), error => {
      assert.equal(error.code, code);
      assert.equal(error.status, status);
      assert.equal(error.path, undefined);
      assert.ok(!JSON.stringify(error).includes('PRIVATE_'));
      return true;
    });
  }
});
test('discovery accepts the required CORE OpenAPI link and rejects a missing link', async (t) => {
  const entry = { app_id: appId, title: 'Clients', runtime_available: false, openapi_url: `/api/v1/apps/${appId}/api/openapi.json?api_version=1` };
  const linked = { ...catalog, apps: [entry] };
  const s = await server(t, ({ response }, number) => json(response, number === 1 ? linked : { ...catalog, apps: [{ app_id: appId, title: 'Clients', runtime_available: false }] }));
  assert.deepEqual(await s.client.apps(appId, { apiVersion: '1' }).methods.list(), linked);
  await assert.rejects(s.client.apps(appId, { apiVersion: '1' }).methods.list(), error => error.code === 'invalid_catalog');
});
test('fluent discovery and calls use the origin endpoint and only runtime authorization over HTTP', async (t) => {
  const s = await server(t, ({ response, body }) => json(response, JSON.parse(body).action === 'describe' ? catalog : { saved: true }));
  assert.equal(typeof s.client.apps, 'function');
  const target = s.client.apps(appId, { apiVersion: '1' });
  assert.deepEqual(await target.methods.list({ cursor: 'next-page', limit: 5 }), catalog);
  assert.deepEqual(await target.method('clients.update').describe(), method);
  assert.deepEqual(await target.method('clients.update').call({ revision: 0 }, { idempotencyKey: 'same-action' }), { saved: true });
  assert.equal(s.calls.length, 3);
  for (const call of s.calls) {
    assert.equal(call.url, '/__iskra_apps_api');
    assert.equal(call.headers.authorization, 'Bearer app_runtime_secret');
    assert.equal(call.headers['x-iskra-identity'], undefined);
    assert.equal(call.headers.cookie, undefined);
    assert.ok(!call.body.includes('viewer_secret'));
    assert.ok(!call.body.includes('identity_secret'));
  }
  const [list, describe, call] = s.calls.map(call => JSON.parse(call.body));
  assert.deepEqual(list, { action: 'describe', target_app_id: appId, api_version: '1', cursor: 'next-page', limit: 5 });
  assert.deepEqual(describe, { action: 'describe', target_app_id: appId, api_version: '1', method: 'clients.update' });
  assert.equal(call.action, 'call');
  assert.equal(call.target_app_id, appId);
  assert.equal(call.api_version, '1');
  assert.equal(call.method, 'clients.update');
  assert.equal(call.action_key, 'same-action');
  assert.match(call.request_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(call.args, { revision: 0 });
});
test('viewer and identity credentials never substitute for a runtime credential', async (t) => {
  const old = process.env.ISKRA_APP_TOKEN;
  delete process.env.ISKRA_APP_TOKEN;
  const s = await server(t, ({ response }) => json(response, {}));
  try {
    for (const options of [{ token: 'viewer_secret' }, { token: 'viewer_secret', identityToken: 'identity_secret' }]) {
      const client = new IskraClient({ apiUrl: s.origin + '/__iskra', ...options });
      assert.throws(() => client.apps(appId, { apiVersion: '1' }), IskraAPIError);
    }
    for (const runtimeToken of [1, { toString: () => 'runtime' }]) { const invalid = new IskraClient({apiUrl:s.origin,runtimeToken}); assert.throws(()=>invalid.apps(appId,{apiVersion:'1'}),IskraAPIError); }
    assert.equal(s.calls.length, 0);
    process.env.ISKRA_APP_TOKEN = 'env_runtime';
    const client = new IskraClient({ apiUrl: s.origin + '/__iskra', token: 'viewer_secret', identityToken: 'identity_secret' });
    await client.apps(appId, { apiVersion: '1' }).method('clients.update').call({});
    assert.equal(s.calls[0].headers.authorization, 'Bearer env_runtime');
    assert.equal(s.calls[0].headers['x-iskra-identity'], undefined);
  }
  finally {
    if (old === undefined)
      delete process.env.ISKRA_APP_TOKEN;
    else
      process.env.ISKRA_APP_TOKEN = old;
  }
});
test('invalid targets, methods, versions, pagination and unsafe args fail before fetch', async () => {
  let calls = 0;
  const client = new IskraClient({ apiUrl: 'http://core.invalid/__iskra', runtimeToken: 'runtime', fetch: async () => { calls++; return Response.json({}); } });
  for (const id of ['slug', '../' + appId, appId.toUpperCase(), appId.replaceAll('-', ''), { toString: () => appId }]) {
    if (id === appId)
      continue;
    assert.throws(() => client.apps(id, { apiVersion: '1' }), IskraAPIError);
  }
  for (const apiVersion of [undefined, '2', 1])
    assert.throws(() => client.apps(appId, { apiVersion }), IskraAPIError);
  const target = client.apps(appId, { apiVersion: '1' });
  for (const name of ['../clients.update', 'Clients.update', 'a'.repeat(97), 'https://evil'])
    assert.throws(() => target.method(name), IskraAPIError);
  for (const options of [{ limit: 101 }, { limit: 0 }, { cursor: '' }])
    await assert.rejects(target.methods.list(options), IskraAPIError);
  const circular = {};
  circular.self = circular;
  for (const args of [null, [], true, 'text', { n: 9007199254740992 }, { n: NaN }, { n: undefined }, { n: 1n }, { toJSON: () => ({}) }, new Proxy({}, { get: (_target, key) => key === 'toJSON' ? () => [] : undefined }), Object.defineProperty({}, 'secret', { enumerable: true, get() { throw Error('PRIVATE_GETTER'); } }), circular, { huge: 'x'.repeat(profile.max_args_bytes) }])
    await assert.rejects(target.method('clients.update').call(args), IskraAPIError);
  await assert.rejects(target.method('clients.update').call({}, { idempotencyKey: 'bad key' }), IskraAPIError);
  assert.equal(calls, 0);
});
test('HTTP failure does not retry automatically and explicit retry preserves privately frozen bytes despite caller mutation', async (t) => {
  const s = await server(t, ({ response }, number) => json(response, number === 1 ? { code: 'temporarily_unavailable', detail: 'SECRET_SERVER_DETAIL' } : number === 2 ? { saved: true } : { code: 'action_conflict' }, number === 1 ? 503 : number === 2 ? 200 : 409));
  let reads = 0;
  const source = { message: ' spaced \n unicode Мир ', n: 1.25, nested: { a: 1 } };
  const args = new Proxy(source, { get(target, key, receiver) { if (key === 'message')
      reads++; return Reflect.get(target, key, receiver); } });
  const call = s.client.apps(appId, { apiVersion: '1' }).method('clients.update');
  let failure;
  await assert.rejects(call.call(args, { idempotencyKey: 'stable-action' }), error => { failure = error; assert.ok(error instanceof IskraAPIError); assert.equal(error.idempotencyKey, 'stable-action'); assert.equal(typeof error.retry, 'function'); assert.ok(!error.message.includes('SECRET_SERVER_DETAIL')); return true; });
  assert.equal(reads, 1);
  assert.equal(s.calls.length, 1);
  source.message = 'CHANGED';
  source.nested.a = 99;
  assert.deepEqual(await failure.retry(), { saved: true });
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].body, s.calls[0].body);
  assert.equal(JSON.parse(s.calls[1].body).args.message, ' spaced \n unicode Мир ');
  assert.equal(JSON.parse(s.calls[1].body).args.nested.a, 1);
  assert.equal(reads, 1);
  assert.ok(!JSON.stringify(failure).includes('app_runtime_secret'));
  assert.ok(!JSON.stringify(failure).includes('spaced'));
  assert.equal(JSON.parse(s.calls[1].body).action_key, 'stable-action');
  await assert.rejects(call.call(source, { idempotencyKey: 'stable-action' }), error => { assert.equal(error.status, 409); assert.equal(error.code, 'action_conflict'); return true; });
  assert.notEqual(s.calls[2].body, s.calls[1].body);
  assert.equal(JSON.parse(s.calls[2].body).action_key, 'stable-action');
});
test('network timeout has a fresh-deadline retry with identical request id, args bytes and action key', async (t) => {
  const s = await server(t, ({ response }, number) => { if (number > 1)
    json(response, { saved: true }); });
  const args = { text: '  keep \t formatting ', n: 1e-7 };
  let failure;
  const start = performance.now();
  await assert.rejects(s.client.apps(appId, { apiVersion: '1' }).method('clients.update').call(args, { idempotencyKey: 'unknown-outcome' }), error => { failure = error; assert.equal(error.code, 'deadline_exceeded'); assert.equal(error.idempotencyKey, 'unknown-outcome'); return true; });
  assert.ok(performance.now() - start >= 9000);
  assert.ok(performance.now() - start < 15000);
  assert.equal(s.calls.length, 1);
  args.text = 'changed';
  assert.deepEqual(await failure.retry(), { saved: true });
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[0].body, s.calls[1].body);
});
test('redirect never delivers a runtime credential to another HTTP receiver', async (t) => {
  const other = await server(t, ({ response }) => json(response, {}));
  const s = await server(t, ({ response }) => { response.writeHead(307, { location: other.origin + '/stolen' }); response.end(); });
  await assert.rejects(s.client.apps(appId, { apiVersion: '1' }).method('clients.update').call({}), IskraAPIError);
  assert.equal(s.calls.length, 1);
  assert.equal(other.calls.length, 0);
});
test('response byte limit, invalid JSON and malformed catalog yield safe errors', async (t) => {
  for (const [status, body, code, finish] of [[200, JSON.stringify({ blob: 'x'.repeat(profile.max_result_bytes) }), 'response_too_large', false], [503, JSON.stringify({ blob: 'x'.repeat(profile.max_result_bytes) }), 'response_too_large', false], [200, 'not JSON', 'invalid_response', true], [200, '{"unsafe":9007199254740992}', 'invalid_response', true], [200, Buffer.from([123, 34, 120, 34, 58, 34, 255, 34, 125]), 'invalid_response', true]]) {
    const s = await server(t, ({ response }) => { response.writeHead(status, { 'content-type': 'application/json' }); for (let i = 0; i < body.length; i += 16384)
      response.write(body.slice(i, i + 16384)); if (finish)
      response.end(); });
    await assert.rejects(s.client.apps(appId, { apiVersion: '1' }).method('clients.update').call({}), error => { assert.ok(error instanceof IskraAPIError); assert.equal(error.code, code); assert.ok(!error.message.includes('9007199254740992')); assert.ok(error.message.length < 256); return true; });
  }
  const s = await server(t, ({ response }) => json(response, { apps: [], methods: [{ ...method, effect: 'unsafe' }] }));
  await assert.rejects(s.client.apps(appId, { apiVersion: '1' }).methods.list(), IskraAPIError);
});
test('caller AbortSignal stops a pending HTTP response and retry can use a new signal', async (t) => {
  const s = await server(t, ({ response }, number) => { if (number > 1)
    json(response, { ok: true }); });
  const abort = new AbortController();
  let failure;
  const pending = s.client.apps(appId, { apiVersion: '1' }).method('clients.update').call({}, { idempotencyKey: 'abort-action', signal: abort.signal });
  while (!s.calls.length)
    await new Promise(resolve => setTimeout(resolve, 5));
  abort.abort(new Error('PRIVATE_ABORT_REASON'));
  await assert.rejects(pending, error => { failure = error; assert.equal(error.code, 'request_aborted'); assert.ok(!error.message.includes('PRIVATE_ABORT_REASON')); return true; });
  assert.deepEqual(await failure.retry({ signal: new AbortController().signal }), { ok: true });
  assert.equal(s.calls[0].body, s.calls[1].body);
});
test('already aborted calls send no HTTP request and reject without unhandled private reasons', async (t) => {
  const s = await server(t, ({ response }) => json(response, { ok: true }));
  const controller = new AbortController();
  controller.abort(new Error('PRIVATE_ALREADY_ABORTED'));
  await assert.rejects(s.client.apps(appId, { apiVersion: '1' }).method('clients.update').call({}, { signal: controller.signal, idempotencyKey: 'already-aborted' }), error => { assert.equal(error.code, 'request_aborted'); assert.equal(typeof error.retry, 'function'); return true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.calls.length, 0);
});
test('legacy error imports and root exports preserve one IskraAPIError class', async () => {
  const root = await import('../dist/index.js'), errors = await import('../dist/errors.js');
  assert.equal(root.IskraAPIError, IskraAPIError);
  assert.equal(errors.IskraAPIError, IskraAPIError);
  assert.ok(new root.AppsAPIError(new IskraAPIError(503, 'busy', 'Busy'), undefined, async () => null) instanceof IskraAPIError);
});

test('HTTP describe preserves optional error descriptions and rejects malformed metadata', async t => {
  let errors;
  const summary = { app_id: appId, title: 'Target', runtime_available: true, openapi_url: `/api/v1/apps/${appId}/api/openapi.json?api_version=1` };
  const s = await server(t, ({ response }) => json(response, { ...catalog, apps: [summary], methods: [{ ...method, errors }] }));
  const target = s.client.apps(appId, { apiVersion: '1' }).method('clients.update');
  for (errors of [undefined, {}, { '409': 'Revision conflict', '503': 'Service temporarily unavailable' }]) {
    const result = await target.describe();
    assert.deepEqual(result.errors, errors);
  }
  for (errors of [null, [], { '409': 1 }, { '200': 'Success is not an error' }, { '4XX': 'Wildcard' }, { '409': '' }, { '409': 'x'.repeat(profile.max_description_length + 1) }]) {
    await assert.rejects(target.describe(), error => { assert.ok(error instanceof IskraAPIError); assert.equal(error.code, 'invalid_catalog'); return true; });
  }
});
