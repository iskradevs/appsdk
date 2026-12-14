import { constants, DatabaseSync } from 'node:sqlite';
import { appApiProfile as p } from './app-api-profile.generated.js';
import { type VerifiedAppApiInvocation, appApiHash, requireAppApiDeadline } from './app-api-invocation.js';
import { AppApiError } from './app-api-schema.js';
type SQLInputValue = null | number | bigint | string | ArrayBufferView;
type SQLOutputValue = null | number | bigint | string | Uint8Array;
type SQLRow = Record<string, SQLOutputValue>;
interface SQLChanges {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}
interface AppApiStatement {
  all(...parameters: SQLInputValue[]): SQLRow[];
  all(namedParameters: Record<string, SQLInputValue>, ...parameters: SQLInputValue[]): SQLRow[];
  get(...parameters: SQLInputValue[]): SQLRow | undefined;
  get(namedParameters: Record<string, SQLInputValue>, ...parameters: SQLInputValue[]): SQLRow | undefined;
  run(...parameters: SQLInputValue[]): SQLChanges;
  run(namedParameters: Record<string, SQLInputValue>, ...parameters: SQLInputValue[]): SQLChanges;
}
/** Constructor settings for an open connection whose statements return named object rows. */
interface AppApiDatabaseOptions {
  open?: true;
  returnArrays?: false;
  enableForeignKeyConstraints?: boolean;
  enableDoubleQuotedStringLiterals?: boolean;
  readOnly?: boolean;
  timeout?: number;
  readBigInts?: boolean;
  allowBareNamedParameters?: boolean;
  allowUnknownNamedParameters?: boolean;
  defensive?: boolean;
  limits?: Partial<Record<'length' | 'sqlLength' | 'column' | 'exprDepth' | 'compoundSelect' | 'vdbeOp' | 'functionArg' | 'attach' | 'likePatternLength' | 'variableNumber' | 'triggerDepth', number>>;
}
/** Same native connection for author SQL and the action ledger. The SDK owns its transaction authorizer. */
export interface AppApiDatabase {
  exec(sql: string): void;
  prepare(sql: string): AppApiStatement;
  close(): void;
  readonly isTransaction: boolean;
}
interface Guard {
  active: boolean;
  violation: boolean;
  refresh: () => void;
}
const owned = new WeakMap<AppApiDatabase, Guard>();
/** Open the persistent business database once; use this exact instance for CRUD and App API writes.
 * Its authorizer belongs to the SDK transaction guard; authorizer replacement/composition is unsupported. */
export function openAppApiDatabase(path: string | Uint8Array | URL, options?: AppApiDatabaseOptions): AppApiDatabase {
  const database = new DatabaseSync(path instanceof Uint8Array ? Buffer.from(path) : path, options ?? {});
  const guard: Guard = { active: false, violation: false, refresh: () => database.setAuthorizer(authorize) };
  const authorize = (action: number) => {
    if (guard.active && (action === constants.SQLITE_TRANSACTION || action === constants.SQLITE_SAVEPOINT)) {
      guard.violation = true;
      return constants.SQLITE_DENY;
    }
    return constants.SQLITE_OK;
  };
  database.setAuthorizer(authorize);
  owned.set(database, guard);
  return database;
}
export function prepareAppApiDatabase(database: AppApiDatabase): void {
  if (!owned.has(database))
    throw new Error('database must be created by openAppApiDatabase; its authorizer is reserved for atomic App API writes');
  if (database.isTransaction)
    throw new Error('database has an active transaction');
  database.exec(`CREATE TABLE IF NOT EXISTS __iskra_api_actions (
  actor_kind TEXT NOT NULL,actor_ref TEXT NOT NULL,owner_profile_id TEXT NOT NULL,
  api_version TEXT NOT NULL,operation_id TEXT NOT NULL,action_key TEXT NOT NULL,
  body_hash TEXT NOT NULL,contract_hash TEXT NOT NULL,result_json TEXT NOT NULL,
  PRIMARY KEY(actor_kind,actor_ref,owner_profile_id,api_version,operation_id,action_key)
  ) STRICT`);
}
/** Internal dispatch helper: no await, callbacks are synchronous, external effects are outside this transaction. */
export function runAppApiWrite(database: AppApiDatabase, invocation: VerifiedAppApiInvocation, mutate: () => unknown, serialize: (value: unknown) => string, isAsync: boolean): string {
  const guard = owned.get(database);
  if (!guard || guard.active || database.isTransaction)
    throw new AppApiError('invalid_transaction', 500);
  requireAppApiDeadline(invocation.context.deadlineAt);
  const c = invocation.context;
  const key = [c.actor.kind, c.actor.ref, c.ownerProfileId, c.apiVersion, c.operationId, c.actionKey!];
  // Keep the action key shared across sources and bind the receipt to its source.
  // Legacy SDKs can still replay their writes and reject receipts from API-key calls.
  const bodyHash = c.sourceKind === 'api_key' ? appApiHash(`api_key:${invocation.bodyHash}`) : invocation.bodyHash;
  database.exec('BEGIN IMMEDIATE');
  try {
    const previous = database.prepare('SELECT body_hash,result_json FROM __iskra_api_actions WHERE actor_kind=? AND actor_ref=? AND owner_profile_id=? AND api_version=? AND operation_id=? AND action_key=?').get(...key);
    if (previous) {
      if (previous.body_hash !== bodyHash)
        throw new AppApiError('action_conflict', 409);
      requireAppApiDeadline(c.deadlineAt);
      database.exec('COMMIT');
      return String(previous.result_json);
    }
    if (isAsync)
      throw new AppApiError('async_write_handler', 500);
    // Reinstall our owned callback to expire SQL prepared before this write. SQLite authorizes at prepare time.
    guard.refresh();
    guard.active = true;
    guard.violation = false;
    let result: unknown;
    try {
      result = mutate();
    }
    finally {
      guard.active = false;
    }
    if (guard.violation || !database.isTransaction)
      throw new AppApiError('invalid_transaction', 500);
    if (result !== null && (typeof result === 'object' || typeof result === 'function') && typeof (result as {
      then?: unknown;
    }).then === 'function') {
      // Observe rejected author promises; the transaction is still rolled back synchronously.
      void Promise.resolve(result).catch(() => { });
      throw new AppApiError('async_write_handler', 500);
    }
    const raw = serialize(result);
    if (Buffer.byteLength(raw) > p.max_result_bytes)
      throw new AppApiError('invalid_result', 500);
    database.prepare('INSERT INTO __iskra_api_actions(actor_kind,actor_ref,owner_profile_id,api_version,operation_id,action_key,body_hash,contract_hash,result_json) VALUES(?,?,?,?,?,?,?,?,?)').run(...key, bodyHash, invocation.contractHash, raw);
    requireAppApiDeadline(c.deadlineAt);
    database.exec('COMMIT');
    return raw;
  }
  catch (error) {
    guard.active = false;
    if (database.isTransaction)
      database.exec('ROLLBACK');
    throw error;
  }
}
