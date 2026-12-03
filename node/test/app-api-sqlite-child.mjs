import { DatabaseSync } from 'node:sqlite';
import { defineAppApi } from '../dist/app-api.js';
import { openAppApiDatabase } from '../dist/app-api-sqlite.js';
import { mounted } from './app-api-fixture.mjs';
const db = openAppApiDatabase(process.argv[2]);
db.exec('CREATE TABLE IF NOT EXISTS counter (value INTEGER NOT NULL); INSERT INTO counter SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM counter)');
const api = defineAppApi({ apiVersion: '1', title: 'Counter', methods: { 'clients.list': { summary: 'Increment', description: 'Atomically increment', effect: 'write', inputSchema: { type: 'object', additionalProperties: false }, outputSchema: { type: 'integer' }, handler: () => { db.exec('UPDATE counter SET value=value+1'); return db.prepare('SELECT value FROM counter').get().value; } } } });
const m = mounted(api, { database: db });
try {
  const response = await m.request('{}', { effect: 'write', action_key: 'lost-response' });
  if (response.status !== 200)
    throw Error(await response.text());
  if (process.argv[3] === 'lose') {
    m.fixture.close();
    process.exit(0);
  }
  process.stdout.write(await response.text());
}
finally {
  m.fixture.close();
  db.close();
}
