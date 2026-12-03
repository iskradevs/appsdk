import { APP_CSP, APP_STYLESHEET_PATH, AppApiError, appBasePath, appPage, appStylesheetResponse, appTitle, defineAppApi, type AppApiDatabase, type AppApiMountOptions } from '@iskra/apps';
import { Hono } from 'hono';

const clientSchema = {
  type: 'object',
  properties: { id: { type: 'string', maxLength: 32 }, name: { type: 'string', minLength: 1, maxLength: 160 }, revision: { type: 'integer', minimum: 0 } },
  required: ['id', 'name', 'revision'],
  additionalProperties: false,
} as const;

export function createCRM(database: AppApiDatabase) {
  database.exec('CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision >= 0)) STRICT');
  database.exec('BEGIN IMMEDIATE');
  try {
    const insert = database.prepare('INSERT OR IGNORE INTO clients(id,name,revision) VALUES(?,?,0)');
    for (let index = 1; index <= 205; index++) {
      const number = String(index).padStart(3, '0');
      insert.run(`cl_${number}`, `Клиент ${number}`);
    }
    database.exec('COMMIT');
  } catch (error) { database.exec('ROLLBACK'); throw error; }

  return defineAppApi({
    apiVersion: '1', title: 'Справочник клиентов CRM', schemas: { Client: clientSchema },
    methods: {
      'clients.list': {
        summary: 'Страница клиентов', description: 'Клиенты по стабильному id; следующая страница использует next_cursor предыдущей.', effect: 'read',
        inputSchema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100 }, cursor: { type: 'string', minLength: 1, maxLength: 32 } }, required: ['limit'], additionalProperties: false },
        outputSchema: { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/Client' }, maxItems: 100 }, next_cursor: { type: 'string', maxLength: 32 } }, required: ['items'], additionalProperties: false },
        handler(args: { limit: number; cursor?: string }) {
          const rows = database.prepare('SELECT id,name,revision FROM clients WHERE id > ? ORDER BY id LIMIT ?').all(args.cursor ?? '', args.limit + 1);
          const items = rows.slice(0, args.limit).map(row => ({ id: String(row.id), name: String(row.name), revision: Number(row.revision) }));
          return { items, ...(rows.length > args.limit ? { next_cursor: items.at(-1)!.id } : {}) };
        },
      },
      'clients.update': {
        summary: 'Изменить имя клиента', description: 'Изменение требует текущую revision; повтор прежнего action key возвращает сохранённый результат.', effect: 'write',
        inputSchema: { type: 'object', properties: { id: { type: 'string', maxLength: 32 }, name: { type: 'string', minLength: 1, maxLength: 160 }, revision: { type: 'integer', minimum: 0 } }, required: ['id', 'name', 'revision'], additionalProperties: false },
        outputSchema: { $ref: '#/components/schemas/Client' },
        errors: { '404': 'Клиент не найден', '409': 'Ревизия клиента изменилась' },
        handler(args: { id: string; name: string; revision: number }) {
          const previous = database.prepare('SELECT revision FROM clients WHERE id=?').get(args.id);
          if (!previous) throw new AppApiError('client_not_found', 404);
          if (Number(previous.revision) !== args.revision) throw new AppApiError('revision_conflict', 409);
          const revision = args.revision + 1;
          database.prepare('UPDATE clients SET name=?,revision=? WHERE id=?').run(args.name, revision, args.id);
          return { id: args.id, name: args.name, revision };
        },
      },
    },
  });
}

export function createCRMApp(database: AppApiDatabase, options: AppApiMountOptions = {}, basePath = appBasePath()) {
  const api = createCRM(database);
  const app = new Hono({ strict: false });
  app.use('*', async (context, next) => {
    await next();
    context.header('Content-Security-Policy', APP_CSP);
    context.header('X-Content-Type-Options', 'nosniff');
  });
  app.get('/healthz', context => context.json({ ok: true }));
  const page = new Hono();
  page.get(`/${APP_STYLESHEET_PATH}`, context => appStylesheetResponse(context.req.raw));
  page.get('/', context => context.html(appPage({
    title: appTitle(context.req.raw, 'Справочник клиентов CRM'), request: context.req.raw,
    body: '<section class="card"><p>Общий справочник из 205 клиентов. В приватной беседе Искры методы clients.list и clients.update читают и изменяют клиентов.</p></section>',
  })));
  app.route(basePath, page);
  api.mount(app, { ...options, database });
  return { app, api };
}
