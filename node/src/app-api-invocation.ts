import { createHash, timingSafeEqual } from 'node:crypto';
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JSONWebKeySet } from 'jose';
import { appApiProfile as p } from './app-api-profile.generated.js';
import { AppApiError, parseAppApiJSON } from './app-api-schema.js';
export interface AppApiContext {
  readonly actor: {
    readonly kind: 'app' | 'profile';
    readonly ref: string;
  };
  /** Target App owner authorized by CORE, independently from the calling actor. */
  readonly ownerProfileId: string;
  readonly sourceKind: 'runtime_app' | 'private_chat' | 'api_key';
  readonly requestId: string;
  readonly actionKey?: string;
  readonly deadlineAt: number;
  readonly readOnly: boolean;
  readonly apiVersion: '1';
  readonly operationId: string;
}
export interface VerifiedAppApiInvocation {
  readonly context: AppApiContext;
  readonly bodyHash: string;
  readonly contractHash: string;
}
export interface AppApiInvocationOptions {
  readonly appId: string;
  readonly appVersion: string;
  readonly apiUrl?: string;
  /** Fixture/offline key set. Production uses the fixed CORE JWKS endpoint. */
  readonly jwks?: JSONWebKeySet;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[a-f0-9]{64}$/;
export function appApiHash(raw: string | Uint8Array): string { return createHash('sha256').update(raw).digest('hex'); }
function reject(): never { throw new AppApiError('invalid_invocation', 401); }
export function requireAppApiDeadline(deadlineAt: number): void {
  if (Date.now() >= deadlineAt)
    throw new AppApiError('deadline_exceeded', 408);
}
/** The token never chooses a key URL. No network access occurs until a signed dispatch is attempted. */
export function createAppApiInvocationVerifier(options: AppApiInvocationOptions): (authorization: string | undefined, body: Uint8Array, operationId: string, effect: 'read' | 'write', contractHash: string) => Promise<VerifiedAppApiInvocation> {
  if (!uuid.test(options.appId))
    throw new Error('appId must be a canonical UUID');
  const local = options.jwks ? createLocalJWKSet(options.jwks) : undefined;
  let remote: ReturnType<typeof createLocalJWKSet> | undefined;
  let fetchedAt = 0, pending: Promise<ReturnType<typeof createLocalJWKSet>> | undefined;
  const load = async () => {
    if (local)
      return local;
    if (remote && Date.now() - fetchedAt < 30000)
      return remote;
    if (pending)
      return pending;
    pending = (async () => {
      if (!options.apiUrl)
        reject();
      const url = new URL(`${options.apiUrl.replace(/\/+$/, '')}/api/apps/jwks`);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
        reject();
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(2000), headers: { accept: 'application/json' } });
      if (!response.ok || !response.body)
        reject();
      const reader = response.body.getReader(), chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done)
            break;
          size += value.byteLength;
          if (size > 65536)
            reject();
          chunks.push(value);
        }
      }
      finally {
        await reader.cancel().catch(() => { });
      }
      const value = parseAppApiJSON(Buffer.concat(chunks), 65536) as JSONWebKeySet;
      if (!value || !Array.isArray(value.keys) || value.keys.length > 64)
        reject();
      remote = createLocalJWKSet(value);
      fetchedAt = Date.now();
      return remote;
    })();
    try {
      return await pending;
    }
    finally {
      pending = undefined;
    }
  };
  return async (authorization, body, operationId, effect, contractHash) => {
    try {
      if (!authorization?.startsWith('Bearer ') || body.length > p.max_args_bytes)
        reject();
      const token = authorization.slice(7);
      if (!token || Buffer.byteLength(token) > p.max_token_bytes || /\s/.test(token))
        reject();
      const header = decodeProtectedHeader(token);
      if (Object.keys(header).sort().join(',') !== 'alg,kid,typ' || header.alg !== 'EdDSA' || header.typ !== p.token_type || typeof header.kid !== 'string' || !header.kid || header.kid.length > 128)
        reject();
      const { payload: c } = await jwtVerify(token, await load(), { algorithms: ['EdDSA'], issuer: p.issuer, audience: options.appId, typ: p.token_type, clockTolerance: p.clock_skew_ms / 1000, currentDate: new Date(Date.now()), requiredClaims: ['iat', 'exp', 'sub', 'aud'] });
      if (!Array.isArray(c.aud) || c.aud.length !== 1 || c.aud[0] !== options.appId || typeof c.sub !== 'string' || !uuid.test(c.sub) || typeof c.owner_profile_id !== 'string' || !uuid.test(c.owner_profile_id) || typeof c.request_id !== 'string' || !uuid.test(c.request_id))
        reject();
      if (!Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || c.exp! <= c.iat! || c.exp! - c.iat! > p.token_ttl_ms / 1000 || c.iat! * 1000 > Date.now() + p.clock_skew_ms)
        reject();
      if (c.app_version !== options.appVersion || c.api_version !== p.api_version || c.operation_id !== operationId || c.effect !== effect || c.contract_hash !== contractHash || typeof c.body_hash !== 'string' || !digest.test(c.body_hash) || !digest.test(contractHash))
        reject();
      if (!timingSafeEqual(Buffer.from(c.body_hash), Buffer.from(appApiHash(body))))
        reject();
      if (c.actor_kind === 'app') {
        if (c.source_kind !== 'runtime_app')
          reject();
      }
      else if (c.actor_kind === 'profile') {
        if (c.source_kind !== 'private_chat' && c.source_kind !== 'api_key')
          reject();
      }
      else
        reject();
      if (c.action_key !== undefined && (typeof c.action_key !== 'string' || c.action_key.length > p.max_action_key_bytes || !/^[!-~]*$/.test(c.action_key)))
        reject();
      if (effect === 'write' && (typeof c.action_key !== 'string' || c.action_key.length === 0))
        reject();
      if (!Number.isSafeInteger(c.deadline_at) || Number(c.deadline_at) <= c.iat! * 1000 || Number(c.deadline_at) > c.iat! * 1000 + p.call_timeout_ms || Number(c.deadline_at) <= Date.now())
        reject();
      const context: AppApiContext = Object.freeze({ actor: Object.freeze({ kind: c.actor_kind, ref: c.sub }), ownerProfileId: c.owner_profile_id, sourceKind: c.source_kind, requestId: c.request_id, ...typeof c.action_key === 'string' ? { actionKey: c.action_key } : {}, deadlineAt: Number(c.deadline_at), readOnly: effect === 'read', apiVersion: '1', operationId });
      return Object.freeze({ context, bodyHash: c.body_hash, contractHash });
    }
    catch {
      reject();
    }
  };
}
