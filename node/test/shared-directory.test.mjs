import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const sdkRoot = fileURLToPath(new URL('..', import.meta.url));

// Настоящий Node-процесс, Hono и SQLite; CORE не нужен для HTML и OpenAPI probe.
async function target(t, mode, basePath) {
  const data = await mkdtemp(join(tmpdir(), 'shared-directory-page-'));
  const config = {
    appId: '22222222-2222-4222-8222-222222222222', apiUrl: 'http://core.invalid/__iskra',
    dbPath: join(data, 'business.sqlite'), manifestPath: join(sdkRoot, 'examples/shared-directory', mode, 'app.json'),
    mode, basePath, crmAppId: '11111111-1111-4111-8111-111111111111', runtimeToken: 'fixture-runtime',
  };
  const child = spawn(process.execPath, [join(sdkRoot, 'test/fixtures/shared-api-target.mjs'), JSON.stringify(config)], { stdio: ['ignore', 'pipe', 'pipe'] });
  const stopped = once(child, 'exit');
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  const lines = createInterface({ input: child.stdout });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await stopped;
    lines.close();
    await rm(data, { recursive: true, force: true });
  });
  const ready = await Promise.race([
    once(lines, 'line').then(([line]) => JSON.parse(line)),
    stopped.then(() => { throw new Error(`App завершился до готовности: ${errors}`); }),
  ]);
  return ready;
}

test('shared-directory Apps serve publishable HTML and fixed OpenAPI in both routing modes', { timeout: 15000 }, async t => {
  for (const mode of ['crm', 'contracts']) {
    for (const basePath of ['/', '/shared-directory']) {
      await t.test(`${mode} ${basePath}`, async t => {
        const fixture = await target(t, mode, basePath);
        const pageURL = `${fixture.url}${basePath === '/' ? '/' : `${basePath}/`}`;
        const response = await fetch(pageURL);
        assert.equal(response.status, 200);
        assert.match(response.headers.get('content-type'), /text\/html/);
        const html = await response.text();
        assert.match(html, /<!doctype html>/i);
        assert.match(html, /<title>.+<\/title>/);
        const stylesheet = html.match(/<link rel="stylesheet" href="([^"]+)"/)[1];
        const css = await fetch(new URL(stylesheet, pageURL));
        assert.equal(css.status, 200);
        assert.match(css.headers.get('content-type'), /text\/css/);
        assert.ok((await css.text()).length > 100);
        const document = await fetch(`${fixture.url}/__iskra_app_api/openapi.json`);
        assert.equal(document.status, 200);
        assert.equal(await document.text(), fixture.document);
        if (basePath !== '/') assert.equal((await fetch(`${fixture.url}${basePath}/__iskra_app_api/openapi.json`)).status, 404);
      });
    }
  }
});
