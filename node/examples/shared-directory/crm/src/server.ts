import { serve } from '@hono/node-server';
import { appDataPath, openAppApiDatabase } from '@iskra/apps';
import { createCRMApp } from './app.js';

const database = openAppApiDatabase(appDataPath('crm.sqlite'));
const { app } = createCRMApp(database);
serve({ fetch: app.fetch, port: 8080 });
