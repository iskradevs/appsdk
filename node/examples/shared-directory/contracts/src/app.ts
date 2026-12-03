import { APP_CSP, APP_STYLESHEET_PATH, AppApiError, appBasePath, appPage, appStylesheetResponse, appTitle, defineAppApi, type AppApiDatabase, type AppApiMountOptions, type IskraClient } from '@iskra/apps';
import { Hono } from 'hono';

type Client = { id: string; name: string; revision: number };
type ClientPage = { items: Client[]; next_cursor?: string };

export function createContracts(database: AppApiDatabase, client: IskraClient, crmAppId: string) {
  database.exec('CREATE TABLE IF NOT EXISTS contracts (client_id TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0), currency TEXT NOT NULL) STRICT');
  database.exec('BEGIN IMMEDIATE');
  try {
    if (Number(database.prepare('SELECT count(*) AS n FROM contracts').get()!.n) === 0) {
      const insert = database.prepare('INSERT INTO contracts(client_id,amount_minor,currency) VALUES(?,?,?)');
      insert.run('cl_001', 10000, 'RUB');
      insert.run('cl_101', 25000, 'RUB');
      insert.run('cl_205', 5000, 'RUB');
    }
    database.exec('COMMIT');
  } catch (error) { database.exec('ROLLBACK'); throw error; }

  const crm = client.apps(crmAppId, { apiVersion: '1' });
  return defineAppApi({
    apiVersion: '1', title: 'Договоры с общим справочником клиентов',
    methods: {
      'contracts.report': {
        summary: 'Договоры и актуальные имена', description: 'Читает все страницы CRM заново и соединяет справочник со своими договорами по client_id.', effect: 'read',
        inputSchema: { type: 'object', additionalProperties: false },
        outputSchema: {
          type: 'object', additionalProperties: false, required: ['contracts', 'totals', 'client_count'],
          properties: {
            client_count: { type: 'integer', minimum: 0 },
            contracts: { type: 'array', maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['client_id', 'client_name', 'amount_minor', 'currency'], properties: { client_id: { type: 'string' }, client_name: { type: 'string' }, amount_minor: { type: 'integer', minimum: 0 }, currency: { type: 'string' } } } },
            totals: { type: 'array', maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['currency', 'amount_minor'], properties: { currency: { type: 'string' }, amount_minor: { type: 'integer', minimum: 0 } } } },
          },
        },
        errors: { '502': 'CRM недоступна или вернула неполный справочник' },
        async handler(_args: Record<string, never>, context) {
          const signal = AbortSignal.timeout(Math.max(1, context.deadlineAt - Date.now()));
          const clients = new Map<string, Client>();
          const cursors = new Set<string>();
          let cursor: string | undefined;
          try {
            do {
              const page = await crm.method('clients.list').call<ClientPage>({ limit: 100, ...(cursor === undefined ? {} : { cursor }) }, { signal });
              for (const item of page.items) clients.set(item.id, item);
              cursor = page.next_cursor;
              if (cursor !== undefined && cursors.has(cursor)) throw new Error('Повтор курсора CRM');
              if (cursor !== undefined) cursors.add(cursor);
            } while (cursor !== undefined);
          } catch { throw new AppApiError('crm_unavailable', 502); }
          const amounts = new Map<string, number>();
          const contracts = database.prepare('SELECT client_id,amount_minor,currency FROM contracts ORDER BY client_id').all().map(row => {
            const id = String(row.client_id), client = clients.get(id);
            if (!client) throw new AppApiError('crm_incomplete', 502);
            const amount = Number(row.amount_minor), currency = String(row.currency);
            amounts.set(currency, (amounts.get(currency) ?? 0) + amount);
            return { client_id: id, client_name: client.name, amount_minor: amount, currency };
          });
          return { contracts, totals: [...amounts].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount_minor]) => ({ currency, amount_minor })), client_count: clients.size };
        },
      },
    },
  });
}

export function createContractsApp(database: AppApiDatabase, client: IskraClient, crmAppId: string, options: AppApiMountOptions = {}, basePath = appBasePath()) {
  const api = createContracts(database, client, crmAppId);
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
    title: appTitle(context.req.raw, 'Договоры с общим справочником'), request: context.req.raw,
    body: '<section class="card"><p>Три договора используют общий справочник CRM. Вызов contracts.report в приватной беседе Искры получает актуальные имена клиентов и итоговую сумму.</p></section>',
  })));
  app.route(basePath, page);
  api.mount(app, { ...options, database });
  return { app, api };
}
