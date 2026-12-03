import { serve } from '@hono/node-server';
import { appDataPath, IskraClient, openAppApiDatabase } from '@iskra/apps';
import { createContractsApp } from './app.js';

// После публикации CRM здесь указывается её app_id из каталога Искры.
const crmAppId = '11111111-1111-4111-8111-111111111111';
const apiUrl = process.env.ISKRA_API_URL;
if (!apiUrl) throw new Error('ISKRA_API_URL обязателен');
const database = openAppApiDatabase(appDataPath('contracts.sqlite'));
const client = new IskraClient({ apiUrl });
const { app } = createContractsApp(database, client, crmAppId);
serve({ fetch: app.fetch, port: 8080 });
