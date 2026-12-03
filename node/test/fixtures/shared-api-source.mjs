import { IskraAPIError, IskraClient } from '../../dist/index.js';

try {
  let input = process.argv[2];
  if (input === undefined) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    input = Buffer.concat(chunks).toString('utf8');
  }
  const config = JSON.parse(input);
  if (config.runtimeToken !== undefined) process.env.ISKRA_APP_TOKEN = config.runtimeToken;
  const client = new IskraClient({ apiUrl: config.apiUrl });
  const target = client.apps(config.targetAppId, { apiVersion: '1' });
  let result;
  switch (config.action ?? 'call') {
    case 'list_methods': result = await target.methods.list({ ...(config.cursor === undefined ? {} : { cursor: config.cursor }), ...(config.limit === undefined ? {} : { limit: config.limit }) }); break;
    case 'describe': result = await target.method(config.operationId).describe(); break;
    case 'call': result = await target.method(config.operationId).call(config.args, { ...(config.idempotencyKey === undefined ? {} : { idempotencyKey: config.idempotencyKey }) }); break;
    default: throw new Error('Неизвестное действие shared-api fixture');
  }
  process.stdout.write(JSON.stringify({ ok: true, result }) + '\n');
} catch (error) {
  if (error instanceof IskraAPIError) {
    process.stdout.write(JSON.stringify({ ok: false, status: error.status, code: error.code, ...(error.path === undefined ? {} : { path: error.path }) }) + '\n');
  } else {
    process.stderr.write('Не удалось подготовить shared-api source fixture\n');
    process.exitCode = 1;
  }
}
