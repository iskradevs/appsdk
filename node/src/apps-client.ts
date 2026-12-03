import { randomUUID } from 'node:crypto';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { IskraAPIError, type IskraAPIErrorMetadata } from './errors.js';
import { appApiProfile as p } from './app-api-profile.generated.js';
import { assertAppApiJSON, parseAppApiJSON, safeAppApiErrorPath, type AppApiSchema } from './app-api-schema.js';
export interface AppsTargetOptions {
  readonly apiVersion: '1';
}
export interface AppsListOptions {
  readonly cursor?: string;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}
export interface AppsRetryOptions {
  readonly signal?: AbortSignal;
}
export interface AppsCallOptions extends AppsRetryOptions {
  readonly idempotencyKey?: string;
}
export interface AppsAPIMethod {
  readonly operation_id: string;
  readonly summary: string;
  readonly description: string;
  readonly effect: 'read' | 'write';
  readonly arguments_schema: AppApiSchema;
  readonly result_schema: AppApiSchema;
  readonly schemas?: Readonly<Record<string, AppApiSchema>>;
  /** Static HTTP error descriptions from the registered API contract. */
  readonly errors?: Readonly<Record<string, string>>;
}
export interface AppsAPIConnection {
  readonly source_app_id: string;
  readonly target_app_id: string;
  readonly api_version: '1';
  readonly contract_hash: string;
  readonly methods: readonly {
    readonly operation_id: string;
    readonly effect: 'read' | 'write';
  }[];
}
export interface AppsAPICatalog {
  readonly apps: readonly {
    readonly app_id: string;
    readonly title: string;
    readonly openapi_url: string;
    readonly runtime_available: boolean;
    readonly api_version?: '1';
    readonly app_version?: string;
  }[];
  readonly methods: readonly AppsAPIMethod[];
  readonly app_id?: string;
  readonly api_version?: '1';
  readonly app_version?: string;
  readonly contract_hash?: string;
  readonly connection?: AppsAPIConnection;
  readonly next_cursor?: string;
}
export interface AppsMethodClient {
  describe(options?: AppsRetryOptions): Promise<AppsAPIMethod>;
  call<TResult = unknown>(args: Readonly<Record<string, unknown>>, options?: AppsCallOptions): Promise<TResult>;
}
export interface AppsClient {
  readonly methods: {
    list(options?: AppsListOptions): Promise<AppsAPICatalog>;
  };
  method(name: string): AppsMethodClient;
}
/** Explicit retries re-authorize at ingress and reuse the private exact request body. */
export class AppsAPIError extends IskraAPIError {
  readonly idempotencyKey: string | undefined;
  readonly #retry: (options?: AppsRetryOptions) => Promise<unknown>;
  constructor(failure: IskraAPIError, idempotencyKey: string | undefined, retry: (options?: AppsRetryOptions) => Promise<unknown>) {
    super(failure.status, failure.code, failure.message, failure);
    this.name = 'AppsAPIError';
    this.idempotencyKey = idempotencyKey;
    this.#retry = retry;
  }
  retry<TResult = unknown>(options: AppsRetryOptions = {}): Promise<TResult> { return this.#retry(options) as Promise<TResult>; }
}
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const operationPattern = new RegExp(p.operation_pattern);
const uuidSchema = { type: 'string', pattern: uuidPattern.source };
const versionSchema = { type: 'string', const: '1' };
const hashSchema = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const operationSchema = { type: 'string', pattern: p.operation_pattern, maxLength: p.max_operation_length };
const effectSchema = { type: 'string', enum: ['read', 'write'] };
const businessSchema = { type: ['object', 'boolean'] };
const methodSchema = { type: 'object', additionalProperties: false, required: ['operation_id', 'summary', 'description', 'effect', 'arguments_schema', 'result_schema'], properties: { operation_id: operationSchema, summary: { type: 'string', maxLength: p.max_summary_length }, description: { type: 'string', maxLength: p.max_description_length }, effect: effectSchema, arguments_schema: businessSchema, result_schema: businessSchema, schemas: { type: 'object', additionalProperties: businessSchema }, errors: { type: 'object', propertyNames: { pattern: '^[45][0-9]{2}$' }, additionalProperties: { type: 'string', minLength: 1, maxLength: p.max_description_length } } } };
const catalogSchema = { type: 'object', additionalProperties: false, required: ['apps', 'methods'], properties: {
    apps: { type: 'array', maxItems: p.max_page_size, items: { type: 'object', additionalProperties: false, required: ['app_id', 'title', 'openapi_url', 'runtime_available'], properties: { app_id: uuidSchema, title: { type: 'string' }, openapi_url: { type: 'string', minLength: 1 }, runtime_available: { type: 'boolean' }, api_version: versionSchema, app_version: { type: 'string', minLength: 1 } } } },
    methods: { type: 'array', maxItems: p.max_methods, items: methodSchema }, app_id: uuidSchema, api_version: versionSchema, app_version: { type: 'string', minLength: 1 }, contract_hash: hashSchema, next_cursor: { type: 'string', minLength: 1, maxLength: 2048 },
    connection: { type: 'object', additionalProperties: false, required: ['source_app_id', 'target_app_id', 'api_version', 'contract_hash', 'methods'], properties: { source_app_id: uuidSchema, target_app_id: uuidSchema, api_version: versionSchema, contract_hash: hashSchema, methods: { type: 'array', minItems: 1, maxItems: p.max_methods, items: { type: 'object', additionalProperties: false, required: ['operation_id', 'effect'], properties: { operation_id: operationSchema, effect: effectSchema } } } } }
  } };
const validateCatalog = new Ajv2020({ strict: true, strictTypes: false, ownProperties: true, coerceTypes: false, useDefaults: false, removeAdditional: false }).compile<AppsAPICatalog>(catalogSchema);
function fail(code: string, status = 400): never { throw new IskraAPIError(status, code, `Apps API: ${code}`); }
function operation(value: unknown): value is string { return typeof value === 'string' && value.length <= p.max_operation_length && operationPattern.test(value); }
function object(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function argsObject(value: unknown): void {
  if (!object(value)) fail('invalid_args');
  try { assertAppApiJSON(value); }
  catch { fail('invalid_args'); }
}
function metadata(response: Response): IskraAPIErrorMetadata {
  const requestId = response.headers.get('x-request-id');
  const retryAfter = response.headers.get('retry-after');
  return { ...(requestId && /^[!-~]{1,256}$/.test(requestId) ? { requestId } : {}), ...(retryAfter && /^[ -~]{1,256}$/.test(retryAfter) ? { retryAfter } : {}) };
}
async function readResponse(response: Response): Promise<Uint8Array> {
  if (Number(response.headers.get('content-length')) > p.max_result_bytes)
    fail('response_too_large', 502);
  if (!response.body)
    fail('invalid_response', 502);
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done)
        break;
      size += value.byteLength;
      if (size > p.max_result_bytes)
        fail('response_too_large', 502);
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }
  finally {
    void reader.cancel().catch(() => { });
  }
}
function catalog(value: unknown, appId: string): AppsAPICatalog {
  if (!validateCatalog(value) || value.app_id !== undefined && value.app_id !== appId)
    fail('invalid_catalog', 502);
  return value;
}
/** Internal factory; credentials come only from IskraClient's separate runtime slot. */
export function createAppsClient(apiUrl: string, runtimeToken: string | undefined, fetcher: typeof globalThis.fetch, appId: string, options: AppsTargetOptions): AppsClient {
  if (typeof runtimeToken !== 'string' || !runtimeToken)
    fail('runtime_credential_required', 401);
  if (typeof appId !== 'string' || !uuidPattern.test(appId) || !options || options.apiVersion !== '1')
    fail('invalid_target');
  let origin: string;
  try {
    const url = new URL(apiUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      fail('invalid_api_url');
    origin = url.origin;
  }
  catch {
    fail('invalid_api_url');
  }
  const endpoint = `${origin}${p.service_path}`;
  const encode = (envelope: Record<string, unknown>): string => {
    try {
      const body = JSON.stringify(envelope);
      if (Buffer.byteLength(body) > p.max_envelope_bytes)
        fail('envelope_too_large');
      return body;
    }
    catch (error) {
      if (error instanceof IskraAPIError)
        throw error;
      fail('invalid_args');
    }
  };
  const send = <TResult>(body: string, key: string | undefined, initialSignal: AbortSignal | undefined, decode: (value: unknown) => TResult): Promise<TResult> => {
    const attempt = async (signal?: AbortSignal): Promise<TResult> => {
      if (signal?.aborted)
        throw new AppsAPIError(new IskraAPIError(0, 'request_aborted', 'Apps API request aborted'), key, (retryOptions = {}) => attempt(retryOptions.signal));
      const controller = new AbortController();
      let timedOut = false, aborted = false, timer: ReturnType<typeof setTimeout> | undefined;
      let onAbort: () => void = () => { };
      const interrupted = new Promise<never>((_, reject) => {
        onAbort = () => { aborted = true; controller.abort(); reject(new Error('aborted')); };
        signal?.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new Error('timeout')); }, p.call_timeout_ms);
      });
      try {
        const request = (async () => {
          const response = await fetcher(endpoint, { method: 'POST', headers: { authorization: `Bearer ${runtimeToken}`, 'content-type': 'application/json' }, credentials: 'omit', redirect: 'error', body, signal: controller.signal });
          const bytes = await readResponse(response);
          let value: unknown;
          try {
            value = parseAppApiJSON(bytes, p.max_result_bytes);
          }
          catch {
            if (response.ok)
              fail('invalid_response', 502);
          }
          if (!response.ok) {
            const code = object(value) && typeof value.code === 'string' && /^[a-z][a-z0-9_]{0,95}$/.test(value.code) ? value.code : 'request_failed';
            const path = response.status === 400 && code === 'invalid_args' && object(value) && object(value.params) ? safeAppApiErrorPath(value.params.path) : undefined;
            throw new IskraAPIError(response.status, code, `Apps API request failed (HTTP ${response.status})`, { ...metadata(response), ...path === undefined ? {} : { path } });
          }
          return decode(value);
        })();
        return await Promise.race([request, interrupted]);
      }
      catch (error) {
        const failure = aborted ? new IskraAPIError(0, 'request_aborted', 'Apps API request aborted') : timedOut ? new IskraAPIError(0, 'deadline_exceeded', 'Apps API request deadline exceeded') : error instanceof IskraAPIError ? error : new IskraAPIError(0, 'network_error', 'Apps API request outcome is unknown');
        throw new AppsAPIError(failure, key, (retryOptions = {}) => attempt(retryOptions.signal));
      }
      finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        controller.abort();
      }
    };
    return attempt(initialSignal);
  };
  const describe = <TResult>(method: string | undefined, list: AppsListOptions, select: (value: AppsAPICatalog) => TResult): Promise<TResult> => {
    if (list.cursor !== undefined && (typeof list.cursor !== 'string' || !list.cursor.length || list.cursor.length > 2048) || list.limit !== undefined && (!Number.isInteger(list.limit) || list.limit < 1 || list.limit > p.max_page_size))
      return Promise.reject(new IskraAPIError(400, 'invalid_pagination', 'Apps API: invalid_pagination'));
    const body = encode({ action: 'describe', target_app_id: appId, api_version: '1', ...method ? { method } : {}, ...list.cursor !== undefined ? { cursor: list.cursor } : {}, ...list.limit !== undefined ? { limit: list.limit } : {} });
    return send(body, undefined, list.signal, value => select(catalog(value, appId)));
  };
  return Object.freeze({ methods: Object.freeze({ list: (list: AppsListOptions = {}) => describe(undefined, list, value => value) }), method: (name: string): AppsMethodClient => {
      if (!operation(name))
        fail('invalid_method');
      return Object.freeze({ describe: (retryOptions: AppsRetryOptions = {}) => describe(name, retryOptions, result => { if (result.methods.length !== 1 || result.methods[0]!.operation_id !== name)
          fail('invalid_catalog', 502); return result.methods[0]!; }), call: async <TResult = unknown>(args: Readonly<Record<string, unknown>>, callOptions: AppsCallOptions = {}): Promise<TResult> => {
          argsObject(args);
          const key = callOptions.idempotencyKey;
          if (key !== undefined && (typeof key !== 'string' || !key.length || key.length > p.max_action_key_bytes || !/^[!-~]+$/.test(key)))
            fail('invalid_action_key');
          // args is last: the validated scalar prefix cannot contain this unescaped delimiter.
          // Serialize only this whole envelope once. Retries retain it without visiting author args again.
          const body = encode({ action: 'call', target_app_id: appId, api_version: '1', method: name, request_id: randomUUID(), ...key !== undefined ? { action_key: key } : {}, args });
          const marker = ',"args":', start = body.indexOf(marker);
          if (start < 0)
            fail('invalid_args');
          try {
            const actual = parseAppApiJSON(Buffer.from(body.slice(start + marker.length, -1)), p.max_args_bytes);
            argsObject(actual);
          }
          catch {
            fail('invalid_args');
          }
          return send(body, key, callOptions.signal, value => value as TResult);
        } });
    } });
}
