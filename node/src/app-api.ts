import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Hono } from 'hono';
import type { JSONWebKeySet } from 'jose';
import { appApiProfile as p } from './app-api-profile.generated.js';
import { type AppApiContext, appApiHash, createAppApiInvocationVerifier, requireAppApiDeadline } from './app-api-invocation.js';
import { type AppApiDatabase, prepareAppApiDatabase, runAppApiWrite } from './app-api-sqlite.js';
import { AppApiError, type AppApiSchema, type AppApiValidation, assertAppApiJSON, assertAppApiResultPages, canonicalAppApiJSON, compileAppApiSchema, copyAppApiJSON, freezeAppApiJSON, parseAppApiJSON, requireAppApiBoundedLists, requireAppApiInputObject, safeAppApiErrorPath } from './app-api-schema.js';
import { parseManifest } from './manifest.js';
export type { AppApiContext } from './app-api-invocation.js';
export type { AppApiSchema } from './app-api-schema.js';
export { AppApiError } from './app-api-schema.js';
export interface AppApiMethod {
  readonly summary: string;
  readonly description: string;
  readonly inputSchema: AppApiSchema;
  readonly outputSchema: AppApiSchema;
  readonly effect: 'read' | 'write';
  /** Write handlers synchronously mutate the shared database and return JSON.
   * Promise/async writes are rejected; arbitrary author code is not sandboxed.
   * HTTP, payments and email remain outside the SQLite transaction. */
  readonly handler: (args: any, context: AppApiContext) => unknown;
  readonly resultDescription?: string;
  /** Optional standard HTTP error descriptions, keyed by a 4xx/5xx status. */
  readonly errors?: Readonly<Record<string, string>>;
}
export interface AppApiDefinition {
  readonly apiVersion: '1';
  /** Static author metadata; runtime title/slug/data are outside the API description. */
  readonly title: string;
  readonly schemas?: Readonly<Record<string, AppApiSchema>>;
  readonly methods: Readonly<Record<string, AppApiMethod>>;
}
export interface AppApiMountOptions {
  /** Defaults to the existing APP_ID runtime variable. */
  readonly appId?: string;
  /** Defaults to the existing ISKRA_API_URL runtime variable. */
  readonly apiUrl?: string;
  /** Fixture key set. Production fetches only the CORE JWKS endpoint. */
  readonly jwks?: JSONWebKeySet;
  /** The runtime app.json is the only source of app_version. */
  readonly manifestPath?: string;
  /** Same SDK-owned openAppApiDatabase instance as business CRUD. Required for writes.
   * Foreign DatabaseSync instances are rejected without changing their authorizer. */
  readonly database?: AppApiDatabase;
}
export interface AppApi {
  /** Exact frozen UTF-8 JSON served to both probe and runtime. */
  readonly documentBytes: string;
  readonly contractHash: string;
  router(options?: AppApiMountOptions): Hono;
  mount(app: Hono, options?: AppApiMountOptions): void;
}
interface RegisteredMethod extends AppApiMethod {
  readonly validateInput: (value: unknown) => AppApiValidation;
  readonly validateOutput: (value: unknown) => AppApiValidation;
  readonly isAsync: boolean;
}
const operationPattern = new RegExp(p.operation_pattern);
const problemSchema = { type: 'object', properties: { type: { type: 'string' }, title: { type: 'string' }, status: { type: 'integer' }, code: { type: 'string' }, path: { type: 'string' } }, required: ['type', 'title', 'status', 'code'], additionalProperties: false };
function registrationError(): never { throw new Error('App API registry does not match the supported profile'); }
function registryRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function text(value: unknown, max: number): value is string { return typeof value === 'string' && /\P{White_Space}/u.test(value) && [...value].length <= max; }
function safeProblem(error: unknown): Response {
  const known = error instanceof AppApiError && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
    && typeof error.code === 'string' && /^[a-z][a-z0-9_]{0,95}$/.test(error.code)
    && (error.path === undefined || error.path === '' || safeAppApiErrorPath(error.path) !== undefined)
    ? error : new AppApiError('operation_failed', 500);
  const title = known.status >= 500 ? 'App API operation failed' : 'App API request rejected';
  return new Response(JSON.stringify({ type: 'about:blank', title, status: known.status, code: known.code, ...known.status === 400 && known.code === 'invalid_args' && known.path ? { path: known.path } : {} }), { status: known.status, headers: { 'content-type': 'application/problem+json' } });
}
async function readBody(request: Request): Promise<Uint8Array> {
  if (Number(request.headers.get('content-length')) > p.max_args_bytes)
    throw new AppApiError('args_too_large', 413);
  if (!request.body)
    return new Uint8Array();
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new AppApiError('deadline_exceeded', 408)), p.call_timeout_ms); });
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), timeout]);
      if (done)
        break;
      size += value.byteLength;
      if (size > p.max_args_bytes)
        throw new AppApiError('args_too_large', 413);
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  }
  finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => { });
  }
}
/** Register once at startup. Functions stay private; validators, document bytes and hash are computed once. */
export function defineAppApi(definition: AppApiDefinition): AppApi {
  if (definition.apiVersion !== p.api_version || !text(definition.title, p.max_description_length) || !registryRecord(definition.methods) || definition.schemas !== undefined && !registryRecord(definition.schemas))
    registrationError();
  const ids = Object.keys(definition.methods).sort();
  if (!ids.length || ids.length > p.max_methods)
    registrationError();
  const schemas = freezeAppApiJSON(copyAppApiJSON(definition.schemas === undefined ? {} : definition.schemas));
  const registered = new Map<string, RegisteredMethod>();
  const paths: Record<string, unknown> = Object.create(null);
  for (const operationId of ids) {
    const source = definition.methods[operationId]!;
    if (!operationPattern.test(operationId) || operationId.length > p.max_operation_length || !source || !text(source.summary, p.max_summary_length) || !text(source.description, p.max_description_length) || !['read', 'write'].includes(source.effect) || typeof source.handler !== 'function' || source.resultDescription !== undefined && !text(source.resultDescription, p.max_description_length) || source.errors !== undefined && !registryRecord(source.errors))
      registrationError();
    const inputSchema = freezeAppApiJSON(copyAppApiJSON(source.inputSchema)), outputSchema = freezeAppApiJSON(copyAppApiJSON(source.outputSchema));
    const validateInput = compileAppApiSchema(inputSchema, schemas), validateOutput = compileAppApiSchema(outputSchema, schemas);
    requireAppApiInputObject(inputSchema, schemas);
    requireAppApiBoundedLists(outputSchema, schemas);
    const responses: Record<string, unknown> = Object.create(null);
    responses['200'] = { description: source.resultDescription ?? 'Успешный результат', content: { 'application/json': { schema: outputSchema } } };
    for (const [status, description] of Object.entries(source.errors === undefined ? {} : copyAppApiJSON(source.errors))) {
      if (!/^[45][0-9]{2}$/.test(status) || !text(description, p.max_description_length))
        registrationError();
      responses[status] = { description, content: { 'application/problem+json': { schema: problemSchema } } };
    }
    paths[`${p.method_prefix}${operationId}`] = { post: { operationId, summary: source.summary, description: source.description, 'x-iskra-effect': source.effect, security: [{ CoreInvocation: [] }], requestBody: { required: true, content: { 'application/json': { schema: inputSchema } } }, responses } };
    registered.set(operationId, Object.freeze({ summary: source.summary, description: source.description, inputSchema, outputSchema, effect: source.effect, handler: source.handler, validateInput, validateOutput, isAsync: source.handler.constructor.name === 'AsyncFunction' }));
  }
  const documentBytes = canonicalAppApiJSON({ openapi: p.openapi_version, info: { title: definition.title, version: definition.apiVersion }, components: { schemas, securitySchemes: { CoreInvocation: { type: 'http', scheme: 'bearer', description: 'Signed CORE invocation bound to the target, operation and exact request body.' } } }, paths });
  if (Buffer.byteLength(documentBytes) > p.max_document_bytes)
    registrationError();
  const contractHash = appApiHash(documentBytes);
  const router = (options: AppApiMountOptions = {}): Hono => {
    const manifest = parseManifest(parseAppApiJSON(readFileSync(options.manifestPath ?? resolve(process.cwd(), 'app.json')), p.max_document_bytes));
    if (manifest.api?.kind !== 'openapi-3.1')
      throw new Error('app.json must declare api.kind openapi-3.1');
    const database = options.database;
    const writes = [...registered.values()].some(method => method.effect === 'write');
    if (writes) {
      if (!database)
        throw new Error('database from openAppApiDatabase is required for write methods');
      prepareAppApiDatabase(database);
    }
    const appId = options.appId ?? process.env.APP_ID;
    if (!appId)
      throw new Error('APP_ID is required');
    const apiUrl = options.apiUrl ?? process.env.ISKRA_API_URL;
    const verify = createAppApiInvocationVerifier({ appId, appVersion: manifest.version, ...apiUrl ? { apiUrl } : {}, ...options.jwks ? { jwks: options.jwks } : {} });
    const app = new Hono();
    app.get(p.document_path, () => new Response(documentBytes, {
      headers: { 'content-type': 'application/json', [p.invocation_sources_header]: 'api_key' },
    }));
    for (const [operationId, method] of registered) {
      app.post(`${p.method_prefix}${operationId}`, async (c) => {
        try {
          const raw = await readBody(c.req.raw);
          const invocation = await verify(c.req.header('authorization'), raw, operationId, method.effect, contractHash);
          const args = parseAppApiJSON(raw, p.max_args_bytes);
          const invoke = () => {
            const input = method.validateInput(args);
            if (!input.ok)
              throw new AppApiError('invalid_args', 400, input.path);
            requireAppApiDeadline(invocation.context.deadlineAt);
            return method.handler(args, invocation.context);
          };
          const serialize = (value: unknown) => {
            try {
              assertAppApiJSON(value);
              assertAppApiResultPages(value);
              const checked = method.validateOutput(value);
              if (!checked.ok)
                throw new Error();
              const result = JSON.stringify(value);
              if (Buffer.byteLength(result) > p.max_result_bytes)
                throw new Error();
              return result;
            }
            catch {
              throw new AppApiError('invalid_result', 500);
            }
          };
          const result = method.effect === 'write' ? runAppApiWrite(database!, invocation, invoke, serialize, method.isAsync) : serialize(await invoke());
          return new Response(result, { headers: { 'content-type': 'application/json' } });
        }
        catch (error) {
          return safeProblem(error);
        }
      });
    }
    return app;
  };
  return Object.freeze({ documentBytes, contractHash, router, mount: (app: Hono, options?: AppApiMountOptions) => { app.route('/', router(options)); } });
}
