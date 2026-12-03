import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { defineAppApi } from '../dist/app-api.js';
export const appId = '11111111-1111-4111-8111-111111111111';
export const actorRef = '22222222-2222-4222-8222-222222222222';
export const ownerProfileId = '33333333-3333-4333-8333-333333333333';
export const otherId = '44444444-4444-4444-8444-444444444444';
export const { privateKey, publicKey } = generateKeyPairSync('ed25519');
export const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'EdDSA', use: 'sig' }] };
export const object = { type: 'object', additionalProperties: false };
export const hash = raw => createHash('sha256').update(raw).digest('hex');
export function manifest(version = '1.0.0') {
  const dir = mkdtempSync(join(tmpdir(), 'app-api-'));
  const manifestPath = join(dir, 'app.json');
  writeFileSync(manifestPath, JSON.stringify({ name: 'fixture', version, entry: 'server.js', health: true, access: 'private', storage: { kind: 'sqlite' }, api: { kind: 'openapi-3.1' } }));
  return { dir, manifestPath, close: () => rmSync(dir, { recursive: true, force: true }) };
}
export function registry(handler = () => ({ ok: true }), extra = {}) {
  return defineAppApi({ apiVersion: '1', title: 'Static author contract', methods: { 'clients.list': { summary: 'List clients', description: 'Returns a bounded page.', effect: 'read', inputSchema: object, outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false }, handler, ...extra } } });
}
export async function token(api, raw = '{}', overrides = {}, header = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return new SignJWT({ app_version: '1.0.0', api_version: '1', operation_id: 'clients.list', effect: 'read', actor_kind: 'app', source_kind: 'runtime_app', owner_profile_id: ownerProfileId, contract_hash: api.contractHash, body_hash: hash(raw), request_id: randomUUID(), deadline_at: iat * 1000 + 10000, iss: 'iskra-app-api', sub: actorRef, aud: [appId], iat, exp: iat + 15, ...overrides })
    .setProtectedHeader({ alg: 'EdDSA', typ: 'iskra-app-api+jwt', kid: 'test', ...header }).sign(privateKey, header.crit ? { crit: Object.fromEntries(header.crit.map(name => [name, true])) } : {});
}
export function mounted(api, options = {}) {
  const fixture = manifest(options.version);
  const app = new Hono();
  api.mount(app, { appId, jwks, manifestPath: fixture.manifestPath, ...options });
  return { app, fixture, request: async (raw = '{}', overrides = {}, header = {}) => app.request('/__iskra_app_api/methods/clients.list', { method: 'POST', headers: { authorization: `Bearer ${await token(api, raw, overrides, header)}`, 'content-type': 'application/json' }, body: raw }) };
}
export function staticRegistry() {
  return defineAppApi({ apiVersion: '1', title: 'Static author contract', schemas: { Client: { type: 'string' } }, methods: { 'clients.list': { summary: 'List clients', description: 'Returns a bounded page.', effect: 'read', inputSchema: object, outputSchema: { type: 'array', items: { $ref: '#/components/schemas/Client' }, maxItems: 100 }, handler: () => [process.env.APP_TITLE ?? readFileSync(new URL(import.meta.url), 'utf8')] } } });
}
if (process.argv[2] === 'snapshot') {
  const api = staticRegistry(), fixture = manifest();
  try {
    const app = api.router({ appId, manifestPath: fixture.manifestPath });
    const response = await app.request('/__iskra_app_api/openapi.json');
    if (response.status !== 200)
      throw Error('probe failed');
    process.stdout.write(JSON.stringify({ documentBytes: await response.text(), contractHash: api.contractHash }));
  }
  finally {
    fixture.close();
  }
}
