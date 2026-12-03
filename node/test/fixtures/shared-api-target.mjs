import { createServer } from 'node:http';
import { once } from 'node:events';
import { getRequestListener } from '@hono/node-server';
import { IskraClient, openAppApiDatabase } from '../../dist/index.js';
import { createCRMApp } from '../../examples/shared-directory/crm/src/app.ts';
import { createContractsApp } from '../../examples/shared-directory/contracts/src/app.ts';

const config = JSON.parse(process.argv[2]);
if (!['crm', 'contracts'].includes(config.mode)) throw new Error('Неизвестный режим shared-api fixture');
const database = openAppApiDatabase(config.dbPath);
if (config.runtimeToken !== undefined) process.env.ISKRA_APP_TOKEN = config.runtimeToken;
const options = { appId: config.appId, apiUrl: config.apiUrl, manifestPath: config.manifestPath };
const { app, api } = config.mode === 'crm'
  ? createCRMApp(database, options, config.basePath ?? '/')
  : createContractsApp(database, new IskraClient({ apiUrl: config.apiUrl }), config.crmAppId, options, config.basePath ?? '/');
const server = createServer(getRequestListener(app.fetch));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
process.stdout.write(JSON.stringify({ url: `http://127.0.0.1:${server.address().port}`, document: api.documentBytes }) + '\n');
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  server.closeAllConnections();
  server.close(() => { database.close(); });
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
