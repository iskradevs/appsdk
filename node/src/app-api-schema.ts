import { Ajv2020 } from 'ajv/dist/2020.js';
import { appApiProfile as p } from './app-api-profile.generated.js';
export type AppApiSchema = boolean | Readonly<Record<string, unknown>>;
export interface AppApiValidation {
  readonly ok: boolean;
  readonly path?: string;
}
const localPrefix = '#/components/schemas/';
const modelName = /^[A-Za-z_][A-Za-z_0-9]*$/;
const ajv = new Ajv2020({ strict: true, strictTypes: false, strictRequired: false, allowUnionTypes: true, ownProperties: true, allErrors: false, coerceTypes: false, useDefaults: false, removeAdditional: false });
const validateNode = ajv.compile(p.schema_node_schema);
export class AppApiError extends Error {
  constructor(readonly code: string, readonly status: number, readonly path?: string) { super(code); }
}
/** Bounded JSON Pointer shared by target validation and consumer diagnostics. */
export function safeAppApiErrorPath(value: unknown): string | undefined {
  return typeof value === 'string' && value.startsWith('/') && [...value].length <= p.max_error_path_length
    && !/[\p{Cc}\p{Cs}]/u.test(value) && !/~(?:[^01]|$)/u.test(value) ? value : undefined;
}
function invalid(): never { throw new AppApiError('invalid_schema', 400); }
/** Accept only JSON values. In particular JSON.stringify may not silently invoke author code or discard fields. */
export function assertAppApiJSON(value: unknown, depth = 0, seen = new Set<object>()): void {
  if (depth > 2 * p.max_schema_depth + 16)
    throw new AppApiError('invalid_json', 400);
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return;
  if (typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)))
    return;
  if (typeof value !== 'object' || seen.has(value))
    throw new AppApiError('invalid_json', 400);
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null)
    throw new AppApiError('invalid_json', 400);
  seen.add(value);
  const keys = Reflect.ownKeys(value);
  for (const key of keys) {
    if (Array.isArray(value) && key === 'length')
      continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (typeof key !== 'string' || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value'))
      throw new AppApiError('invalid_json', 400);
    assertAppApiJSON(descriptor.value, depth + 1, seen);
  }
  if (Array.isArray(value)) {
    if (keys.length !== value.length + 1 || keys.some(key => key !== 'length' && (typeof key !== 'string' || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)))
      throw new AppApiError('invalid_json', 400);
  }
  seen.delete(value);
}
export function parseAppApiJSON(raw: Uint8Array, limit: number): unknown {
  if (!raw.length || raw.length > limit)
    throw new AppApiError('invalid_json', 400);
  // Bound nesting before JSON.parse, including invalid deeply nested documents.
  let depth = 0, quoted = false, escaped = false;
  for (const byte of raw) {
    if (quoted) {
      if (escaped)
        escaped = false;
      else if (byte === 92)
        escaped = true;
      else if (byte === 34)
        quoted = false;
      continue;
    }
    if (byte === 34)
      quoted = true;
    else if (byte === 123 || byte === 91) {
      if (++depth > 2 * p.max_schema_depth + 16)
        throw new AppApiError('invalid_json', 400);
    }
    else if (byte === 125 || byte === 93)
      depth--;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  }
  catch {
    throw new AppApiError('invalid_json', 400);
  }
  assertAppApiJSON(value);
  return value;
}
/** Sorting applies to the static description, never to invocation body bytes. */
export function canonicalAppApiJSON(value: unknown): string {
  assertAppApiJSON(value);
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v))
      return v.map(sort);
    if (v !== null && typeof v === 'object')
      return Object.fromEntries(Object.keys(v).sort().map(key => [key, sort((v as Record<string, unknown>)[key])]));
    return v;
  };
  return JSON.stringify(sort(value));
}
export function copyAppApiJSON<T>(value: T): T { return JSON.parse(canonicalAppApiJSON(value)) as T; }
export function freezeAppApiJSON<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value))
      freezeAppApiJSON(child);
    Object.freeze(value);
  }
  return value;
}
interface Cost {
  nodes: number;
  depth: number;
  booleanRoot: boolean;
}
/** Compile the shared bounded profile with AJV 2020; refs remain a DAG, without expanded objects. */
export function compileAppApiSchema(schema: AppApiSchema, models: Readonly<Record<string, AppApiSchema>> = {}): (value: unknown) => AppApiValidation {
  const root = copyAppApiJSON(schema), defs = copyAppApiJSON(models);
  if (Buffer.byteLength(JSON.stringify(root)) + Buffer.byteLength(JSON.stringify(defs)) > p.max_document_bytes)
    invalid();
  const memo = new Map<string, Cost>(), visiting = new Set<string>();
  let visited = 0;
  const modelCost = (name: string, nesting: number): Cost => {
    if (!modelName.test(name) || name.length > p.max_operation_length || !Object.hasOwn(defs, name) || visiting.has(name))
      invalid();
    const prior = memo.get(name);
    if (prior)
      return prior;
    visiting.add(name);
    const result = cost(defs[name]!, nesting);
    visiting.delete(name);
    memo.set(name, result);
    return result;
  };
  const cost = (node: AppApiSchema, nesting: number): Cost => {
    if (++visited > p.max_schema_nodes || nesting >= p.max_schema_depth)
      invalid();
    if (typeof node === 'boolean')
      return { nodes: 1, depth: 1, booleanRoot: true };
    if (!validateNode(node))
      invalid();
    for (const name of ['title', 'description'])
      if (typeof node[name] === 'string' && [...node[name]].length > p.max_description_length)
        invalid();
    if (Array.isArray(node.type) && !node.type.includes('null'))
      invalid();
    const result: Cost = { nodes: 1, depth: 1, booleanRoot: false };
    const add = (child: Cost) => {
      result.nodes += child.nodes;
      result.depth = Math.max(result.depth, 1 + child.depth);
      if (result.nodes > p.max_schema_nodes || result.depth > p.max_schema_depth)
        invalid();
    };
    if (Object.hasOwn(node, '$ref')) {
      if (typeof node.$ref !== 'string' || !node.$ref.startsWith(localPrefix))
        invalid();
      const target = modelCost(node.$ref.slice(localPrefix.length), nesting + 1);
      // OpenAPI kernel CORE поддерживает boolean refs без соседних ключей.
      if (target.booleanRoot && Object.keys(node).length > 1)
        invalid();
      result.booleanRoot = target.booleanRoot;
      add(target);
    }
    if (Object.hasOwn(node, 'properties'))
      for (const child of Object.values(node.properties as Record<string, AppApiSchema>))
        add(cost(child, nesting + 1));
    for (const key of ['items', 'additionalProperties'])
      if (Object.hasOwn(node, key))
        add(cost(node[key] as AppApiSchema, nesting + 1));
    return result;
  };
  cost(root, 0);
  for (const name of Object.keys(defs))
    modelCost(name, 0);
  const rewrite = (node: AppApiSchema): AppApiSchema => {
    if (typeof node === 'boolean')
      return node;
    const output: Record<string, unknown> = Object.create(null);
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref') {
        output[key] = `#/$defs/${String(value).slice(localPrefix.length)}`;
      }
      else if (key === 'properties') {
        output.properties = Object.fromEntries(Object.entries(value as Record<string, AppApiSchema>)
          .map(([name, child]) => [name, rewrite(child)]));
      }
      else if (key === 'items' || key === 'additionalProperties') {
        output[key] = rewrite(value as AppApiSchema);
      }
      else {
        output[key] = value;
      }
    }
    return output;
  };
  let validate;
  try {
    validate = ajv.compile({ $schema: 'https://json-schema.org/draft/2020-12/schema', $defs: Object.fromEntries(Object.entries(defs).map(([name, node]) => [name, rewrite(node)])), allOf: [rewrite(root)] });
  }
  catch {
    invalid();
  }
  return (value: unknown): AppApiValidation => {
    try {
      assertAppApiJSON(value);
    }
    catch {
      return { ok: false, path: '/' };
    }
    if (validate(value))
      return { ok: true };
    const path = safeAppApiErrorPath(validate.errors?.[0]?.instancePath || '/');
    return { ok: false, ...path === undefined ? {} : { path } };
  };
}
export function requireAppApiInputObject(schema: AppApiSchema, models: Readonly<Record<string, AppApiSchema>>): void {
  const seen = new Set<string>();
  let objectPossible = true, otherPossible = true;
  for (let depth = 0; depth < p.max_schema_depth; depth++) {
    if (typeof schema === 'boolean') {
      if (schema && objectPossible && !otherPossible)
        return;
      invalid();
    }
    if (Object.hasOwn(schema, 'type')) {
      const kinds = Array.isArray(schema.type) ? schema.type : [schema.type];
      objectPossible = objectPossible && kinds.includes('object');
      otherPossible = otherPossible && kinds.some(kind => kind !== 'object');
    }
    if (!objectPossible)
      invalid();
    if (!Object.hasOwn(schema, '$ref')) {
      if (!otherPossible)
        return;
      invalid();
    }
    const ref = schema.$ref;
    if (typeof ref !== 'string' || !ref.startsWith(localPrefix) || seen.has(ref) || !Object.hasOwn(models, ref.slice(localPrefix.length)))
      invalid();
    seen.add(ref);
    schema = models[ref.slice(localPrefix.length)]!;
  }
  invalid();
}
/** Every advertised list has a finite page of at most 100 values. */
export function requireAppApiBoundedLists(schema: AppApiSchema, models: Readonly<Record<string, AppApiSchema>>): void {
  const checked = new Set<string>();
  const check = (node: AppApiSchema): void => {
    if (typeof node === 'boolean')
      return;
    if (node.type === 'array' || Array.isArray(node.type) && node.type.includes('array'))
      if (!Number.isInteger(node.maxItems) || Number(node.maxItems) > p.max_page_size)
        invalid();
    if (typeof node.$ref === 'string' && !checked.has(node.$ref)) {
      checked.add(node.$ref);
      check(models[node.$ref.slice(localPrefix.length)]!);
    }
    if (node.properties)
      for (const child of Object.values(node.properties as Record<string, AppApiSchema>))
        check(child);
    for (const key of ['items', 'additionalProperties'])
      if (Object.hasOwn(node, key))
        check(node[key] as AppApiSchema);
  };
  check(schema);
}
/** The transport page bound also covers lists permitted by open object/boolean schemas. */
export function assertAppApiResultPages(value: unknown): void {
  if (value === null || typeof value !== 'object')
    return;
  if (Array.isArray(value) && value.length > p.max_page_size)
    throw new AppApiError('invalid_result', 500);
  for (const child of Object.values(value))
    assertAppApiResultPages(child);
}
