import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import { mkdtemp } from "node:fs/promises";
import test from "node:test";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";

import {
  buildApp,
  packApp,
  PublicationFailedError,
  publishApp as publishWithSource,
  scaffoldApp,
} from "../dist/cli-core.js";
import { APP_LAYOUTS } from "../dist/starter.js";
import { authoringExample } from "./fixtures/authoring-example.mjs";

import { publicationFixture, sourceContract } from "./fixtures/publication-contract.mjs";
const publishApp = publicationFixture(publishWithSource);

const sdkRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const execFileAsync = promisify(execFile);

const layoutExamples = APP_LAYOUTS.map((id) => join("layouts", id));

// Inspect the builder's actual artifacts; authoringExample recompiles raw sources.
async function builtApp(project, builder = buildApp, knownServerText = "/healthz") {
  const manifest = JSON.parse(await readFile(join(project, "app.json"), "utf8"));
  const expectedOutput = join(project, ".iskra-build");
  const output = await builder(project, { closedDependencies: true });
  assert.equal(output, expectedOutput);
  assert.deepEqual(JSON.parse(await readFile(join(expectedOutput, "app.json"), "utf8")), manifest);
  const server = await readFile(join(expectedOutput, "server.js"), "utf8");
  assert.ok(server.length > 0, "build must emit nonempty server.js");
  assert.ok(server.includes(knownServerText), `built server must retain known source text ${knownServerText}`);
  return output;
}

test("authoring examples are complete closed-set apps", async (t) => {
  for (const name of ["minimal", "interactive", "stateful", ...layoutExamples]) {
    const root = await mkdtemp(join(tmpdir(), `iskra-sdk-example-${name.replaceAll(sep, "-")}-`));
    t.after(() => rm(root, { recursive: true, force: true }));
    await cp(join(sdkRoot, "examples", name), root, { recursive: true });
    await builtApp(root);
  }
});

test("init --layout copies the layout example under the new name and style", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-layout-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await scaffoldApp(root, { name: "crm", layout: "table", style: "strict" });
  const manifest = JSON.parse(await readFile(join(root, "app.json"), "utf8"));
  assert.equal(manifest.name, "crm");
  await builtApp(root);
  const fixture = await authoringExample(t, root);
  const response = await fixture.request();
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /<title>crm<\/title>/);
  assert.match(html, /data-style="strict"/);
});

test("init without layout keeps the minimal scaffold wired to the viewer request", async (t) => {
  const plain = await mkdtemp(join(tmpdir(), "iskra-sdk-plain-"));
  const showcase = await mkdtemp(join(tmpdir(), "iskra-sdk-showcase-"));
  t.after(() => rm(plain, { recursive: true, force: true }));
  t.after(() => rm(showcase, { recursive: true, force: true }));
  await scaffoldApp(plain, { name: "plain" });
  const plainFixture = await authoringExample(t, plain);
  const plainHTML = await (
    await plainFixture.request("", {
      headers: { "x-iskra-app-title": encodeURIComponent("Владелец") },
    })
  ).text();
  assert.match(plainHTML, /<title>Владелец<\/title>/);
  assert.doesNotMatch(plainHTML, /data-style=/);
  await scaffoldApp(showcase, { name: "shiny", style: "showcase" });
  const showcaseFixture = await authoringExample(t, showcase);
  assert.match(await (await showcaseFixture.request()).text(), /data-style="showcase"/);
  await builtApp(showcase);
});

test("init rejects an unknown layout or style with the allowed list", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-unknown-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(
    () => scaffoldApp(join(root, "a"), { name: "a", layout: "kanban" }),
    /kanban[^]*form, table, dashboard, master-detail, sidebar, wizard/,
  );
  await assert.rejects(
    () => scaffoldApp(join(root, "b"), { name: "b", style: "neon" }),
    /neon[^]*iskra, strict, showcase/,
  );
});

test("init CLI rejects an empty layout or style instead of the minimal scaffold", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-empty-flag-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cli = join(sdkRoot, "dist/cli.js");
  for (const [flag, dir] of [
    ["--layout", "a"],
    ["--style", "b"],
  ]) {
    await assert.rejects(
      () =>
        execFileAsync(process.execPath, [
          cli,
          "init",
          "--name",
          "x",
          "--path",
          join(root, dir),
          flag,
          "",
        ]),
      (error) => {
        assert.match(error.stderr, /допустимы/);
        return true;
      },
    );
    await assert.rejects(() => readFile(join(root, dir, "src/server.ts")), { code: "ENOENT" });
  }
});

test("Stage F scenario fixture has two healthy versions and one exact failed probe", async (t) => {
  const fixtureRoot = join(sdkRoot, "examples", "stage-f-scenario");
  const buildsRoot = await mkdtemp(join(tmpdir(), "iskra-sdk-stage-f-"));
  t.after(() => rm(buildsRoot, { recursive: true, force: true }));
  const versions = ["1.0.0", "1.1.0", "9.9.9-bad"];

  for (const version of versions) {
    const sourceProject = join(fixtureRoot, version);
    const manifest = JSON.parse(await readFile(join(sourceProject, "app.json"), "utf8"));
    assert.equal(manifest.name, "stage-f-demo");
    assert.equal(manifest.version, version);
    assert.equal(manifest.access, "private");
    const project = join(buildsRoot, version);
    await cp(sourceProject, project, { recursive: true });
    await builtApp(project);

    const fixture = await authoringExample(t, project);
    const health = await fixture.health();
    assert.equal(health.status, version === "9.9.9-bad" ? 503 : 200);
    const response = await fixture.request();
    assert.equal(response.status, 200);
    const html = await response.text();
    const nonce = "0123456789abcdef0123456789abcdef";
    const returnOrigin = "https://platform.example.test";
    const validURL = `https://apps.example.test/stage-f-demo/?iskra_stage_f_nonce=${nonce}&iskra_stage_f_return_origin=${encodeURIComponent(returnOrigin)}`;
    const observed = stageFMessages(html, validURL);
    if (version === "9.9.9-bad") {
      assert.deepEqual(observed.messages, []);
      assert.equal(observed.frames.length, 0);
      continue;
    }
    assert.deepEqual(observed.messages, [], "сообщение ожидает кадра отрисовки");
    assert.equal(observed.frames.length, 1);
    observed.frames[0]();
    assert.deepEqual(JSON.parse(JSON.stringify(observed.messages)), [
      {
        data: { type: "iskra-apps-stage-f-result", value: "ISKRA_APPS_STAGE_F_OK", nonce },
        origin: returnOrigin,
      },
    ]);
    for (const query of [
      "",
      `?iskra_stage_f_nonce=bad&iskra_stage_f_return_origin=${encodeURIComponent(returnOrigin)}`,
      `?iskra_stage_f_nonce=${nonce}&iskra_stage_f_return_origin=${encodeURIComponent(`${returnOrigin}/path`)}`,
      `?iskra_stage_f_nonce=${nonce}&iskra_stage_f_return_origin=${encodeURIComponent("javascript:alert(1)")}`,
    ]) {
      const rejected = stageFMessages(html, `https://apps.example.test/stage-f-demo/${query}`);
      for (const frame of rejected.frames) frame();
      assert.deepEqual(rejected.messages, [], `небезопасные параметры: ${query}`);
    }
    const hidden = stageFMessages(html, validURL, false);
    for (const frame of hidden.frames) frame();
    assert.deepEqual(hidden.messages, [], "fixture без прямоугольников не отправляет подтверждение");
    const noOpener = stageFMessages(html, validURL, true, false);
    for (const frame of noOpener.frames) frame();
    assert.deepEqual(noOpener.messages, [], "закрытый opener не получает подтверждение");
  }
});

// Исполняется inline-скрипт из ответа реального Hono handler; DOM и следующий
// animation frame заданы границей fixture, чтобы наблюдать postMessage.
function stageFMessages(html, href, visible = true, hasOpener = true) {
  const marker = /<p id="stage-f-marker">([^<]*)<\/p>/.exec(html);
  const messages = [];
  const frames = [];
  const context = {
    URL,
    document: {
      querySelector: () =>
        marker
          ? {
              textContent: marker[1],
              getClientRects: () => (visible ? [{}] : []),
            }
          : null,
    },
    window: {
      location: { href },
      opener: hasOpener ? { postMessage: (data, origin) => messages.push({ data, origin }) } : null,
    },
    requestAnimationFrame: (callback) => frames.push(callback),
  };
  for (const [, script] of html.matchAll(/<script>([^]*?)<\/script>/g))
    runInNewContext(script, context);
  return { messages, frames };
}

test("core scaffolds, builds and packs known deterministic app bytes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-cli-"));
  const project = join(root, "notes");
  await scaffoldApp(project, { name: "notes" });
  t.after(() => rm(root, { recursive: true, force: true }));
  const manifest = JSON.parse(await readFile(join(project, "app.json"), "utf8"));
  assert.equal(manifest.entry, "server.js");
  const fixture = await authoringExample(t, project);
  assert.deepEqual(await (await fixture.health()).json(), { ok: true });
  const page = await fixture.request();
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>notes<\/title>/);
  const stylesheet = await fixture.request("iskra.css");
  assert.equal(stylesheet.status, 200);
  assert.match(stylesheet.headers.get("content-type"), /text\/css/);
  const buildDir = await builtApp(project);
  const first = join(root, "first.zip");
  const second = join(root, "second.zip");
  await packApp(buildDir, first);
  await packApp(buildDir, second);
  assert.deepEqual(await readFile(first), await readFile(second));
  await execFileAsync("unzip", ["-t", first]);
  const entries = (await execFileAsync("unzip", ["-Z1", first])).stdout.trim().split("\n");
  for (const name of ["app.json", "server.js"])
    assert.equal(entries.filter((entry) => entry === name).length, 1, `runtime ZIP must contain one ${name}`);
  const packedManifest = (await execFileAsync("unzip", ["-p", first, "app.json"])).stdout;
  assert.ok(packedManifest.length > 0, "runtime ZIP must retain known app.json bytes");
  assert.equal(packedManifest, await readFile(join(buildDir, "app.json"), "utf8"));
  const packedApp = JSON.parse(packedManifest);
  assert.equal(packedApp.name, "notes");
  assert.equal(packedApp.version, "0.1.0");
  assert.equal(packedApp.entry, "server.js");
  const packedServer = (await execFileAsync("unzip", ["-p", first, "server.js"], { encoding: "buffer" })).stdout;
  assert.ok(packedServer.byteLength > 0, "runtime ZIP must retain generated server bytes");
  assert.deepEqual(packedServer, await readFile(join(buildDir, "server.js")));
});

test("closed build rejects undeclared left-pad import", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-closed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await scaffoldApp(root, { name: "closed" });
  await writeFile(
    join(root, "src/server.ts"),
    'import leftPad from "left-pad"; console.log(leftPad);',
  );
  await assert.rejects(
    () => buildApp(root, { closedDependencies: true }),
    /закрытый набор зависимостей/,
  );
});

test("closed build keeps the Node 24 builtin contract on both supported Node lines", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-closed-builtins-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await scaffoldApp(root, { name: "closed-builtins" });
  const entry = join(root, "src/server.ts");
  await writeFile(entry, 'import "node:sqlite";');
  await builtApp(root, buildApp, "node:sqlite");

  await writeFile(entry, 'import "node:ffi";');
  await assert.rejects(() => buildApp(root, { closedDependencies: true }), /закрытый набор зависимостей/);
});

test("closed build rejects an absolute import outside the project", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-closed-absolute-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await scaffoldApp(root, { name: "closed-absolute" });
  const forbidden = join(sdkRoot, "node_modules", "ajv", "dist", "ajv.js");
  await writeFile(join(root, "src/server.ts"), `import ${JSON.stringify(forbidden)};`);
  await assert.rejects(
    () => buildApp(root, { closedDependencies: true }),
    /absolute|закрытый набор|вне проекта/,
  );
});

test("closed build rejects a relative import escaping the project", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-closed-relative-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await scaffoldApp(root, { name: "closed-relative" });
  const forbidden = join(sdkRoot, "node_modules", "ajv", "dist", "ajv.js");
  let escaped = relative(join(root, "src"), forbidden).split(sep).join("/");
  if (!escaped.startsWith(".")) escaped = `./${escaped}`;
  await writeFile(join(root, "src/server.ts"), `import ${JSON.stringify(escaped)};`);
  await assert.rejects(
    () => buildApp(root, { closedDependencies: true }),
    /закрытый набор|вне проекта/,
  );
});

test("closed build never treats a project inside SDK dist as trusted toolchain", async (t) => {
  const root = await mkdtemp(join(sdkRoot, "dist", "iskra-sdk-user-project-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await scaffoldApp(root, { name: "closed-nested" });
  await writeFile(join(root, "src/server.ts"), 'import Ajv from "ajv"; console.log(Ajv);');
  await assert.rejects(
    () => buildApp(root, { closedDependencies: true }),
    /закрытый набор зависимостей/,
  );
});

test("closed build accepts a project directory reached through a symlink", async (t) => {
  const parent = await mkdtemp(join(tmpdir(), "iskra-sdk-project-link-"));
  const project = join(parent, "real-project");
  const projectLink = join(parent, "project-link");
  t.after(() => rm(parent, { recursive: true, force: true }));
  await scaffoldApp(project, { name: "linked-project" });
  await symlink(project, projectLink, "dir");
  await builtApp(projectLink);
});

for (const variant of ["extensionless", "directory-index", "directory-main", "node-modules-link"]) {
  test(`closed build checks the resolved source boundary for ${variant}`, async (t) => {
    const parent = await mkdtemp(join(tmpdir(), "iskra-sdk-resolved-boundary-"));
    t.after(() => rm(parent, { recursive: true, force: true }));
    const project = join(parent, "project");
    await scaffoldApp(project, { name: "closed-boundary" });
    const outside =
      variant === "node-modules-link"
        ? join(project, "node_modules", "unapproved", "payload.ts")
        : join(parent, "payload.ts");
    await mkdir(dirname(outside), { recursive: true });
    await writeFile(outside, 'export const payload = "outside source root";');
    if (variant === "directory-index" || variant === "directory-main") {
      await mkdir(join(project, "src", "payload"));
      await symlink(outside, join(project, "src", "payload", "index.ts"));
      if (variant === "directory-main") {
        await writeFile(
          join(project, "src", "payload", "package.json"),
          JSON.stringify({ main: "index.ts" }),
        );
      }
    } else {
      await symlink(outside, join(project, "src", "payload.ts"));
    }
    await writeFile(
      join(project, "src", "server.ts"),
      'import { payload } from "./payload"; console.log(payload);',
    );
    await assert.rejects(
      () => buildApp(project, { closedDependencies: true }),
      /вне проекта|node_modules/,
    );
  });
}

test("closed build accepts extensionless and directory imports within source root", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "iskra-sdk-resolved-allowed-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await scaffoldApp(project, { name: "closed-allowed" });
  await mkdir(join(project, "src", "folder"));
  await writeFile(join(project, "src", "value.ts"), 'export const value = "allowed";');
  await writeFile(join(project, "src", "folder", "index.ts"), 'export { value } from "../value";');
  await writeFile(
    join(project, "src", "server.ts"),
    'import { value } from "./folder"; console.log(value);',
  );
  await builtApp(project, buildApp, "allowed");
  assert.match(await readFile(join(project, ".iskra-build", "server.js"), "utf8"), /allowed/);
});

test("SDK installed from a release tarball keeps user imports closed", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-packed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify({ name: "packed-sdk-test", private: true, type: "module" })}\n`,
  );
  const packed = await execFileAsync(
    "npm",
    ["pack", "--ignore-scripts", "--json", "--pack-destination", root],
    { cwd: sdkRoot },
  );
  const { filename } = JSON.parse(packed.stdout)["@iskra/apps"];
  const archive = await readFile(join(root, filename));
  let releaseRequests = 0;
  const release = createServer((_request, response) => {
    releaseRequests++;
    response.writeHead(200, { "content-type": "application/octet-stream" });
    response.end(archive);
  });
  await new Promise((resolve) => release.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    release.closeAllConnections();
    release.close();
  });
  const releaseURL = `http://127.0.0.1:${release.address().port}/${filename}`;
  await assert.rejects(
    () => execFileAsync("npm", ["install", "--ignore-scripts", "--no-audit", releaseURL], { cwd: root }),
    (error) => error.code === 1 && /EALLOWREMOTE/.test(error.stderr),
  );
  assert.equal(releaseRequests, 0);
  await execFileAsync("npm", ["config", "set", "--location=project", "allow-remote=root"], { cwd: root });
  // prefer-offline, а не offline: установка собранного пакета разрешает его
  // зависимости, то есть просит у реестра метаданные. Их не кладёт в кеш npm ci
  // — он берёт адреса из lock и качает только тарболы, — поэтому на раннере с
  // кешем от npm ci строгий offline падает с ENOTCACHED. Кеш по-прежнему
  // используется, в сеть уходит только то, чего в нём нет.
  await execFileAsync(
    "npm",
    [
      "install",
      "--ignore-scripts",
      "--prefer-offline",
      "--no-audit",
      "--no-fund",
      releaseURL,
    ],
    { cwd: root },
  );
  assert.ok(releaseRequests > 0);
  await execFileAsync(
    "npm",
    ["ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"],
    { cwd: root },
  );
  const installedCore = await import(
    pathToFileURL(join(root, "node_modules/@iskra/apps/dist/cli-core.js")).href
  );
  await installedCore.scaffoldApp(root, { name: "packed-sdk" });
  await builtApp(root, installedCore.buildApp);
  // Макеты читаются из examples установленного пакета: путь от dist/cli-core.js.
  const layoutProject = join(root, "layout-project");
  await installedCore.scaffoldApp(layoutProject, { name: "packed-layout", layout: "wizard" });
  await builtApp(layoutProject, installedCore.buildApp);
  const installedFixture = await authoringExample(t, layoutProject);
  assert.match(await (await installedFixture.request()).text(), /<title>packed-layout<\/title>/);

  await writeFile(join(root, "src/server.ts"), 'import Ajv from "ajv"; console.log(Ajv);');
  await assert.rejects(
    () => installedCore.buildApp(root, { closedDependencies: true }),
    /закрытый набор зависимостей/,
  );

  await writeFile(
    join(root, "src/server.ts"),
    'import "../node_modules/jose/dist/webapi/index.js";',
  );
  await assert.rejects(
    () => installedCore.buildApp(root, { closedDependencies: true }),
    /закрытый набор|node_modules|вне проекта/,
  );

  await symlink(join(root, "node_modules/jose"), join(root, "src/jose-link"), "dir");
  await writeFile(join(root, "src/server.ts"), 'import "./jose-link/dist/webapi/index.js";');
  await assert.rejects(
    () => installedCore.buildApp(root, { closedDependencies: true }),
    /закрытый набор|node_modules|через ссылку/,
  );

  const forbiddenEntry = join(root, "node_modules/forbidden/index.js");
  await mkdir(dirname(forbiddenEntry), { recursive: true });
  await writeFile(join(root, "node_modules/forbidden/package.json"), '{"name":"forbidden"}');
  await writeFile(forbiddenEntry, 'console.log("forbidden entry");');
  await rm(join(root, "src/server.ts"));
  await symlink(forbiddenEntry, join(root, "src/server.ts"));
  await assert.rejects(
    () => installedCore.buildApp(root, { closedDependencies: true }),
    /entry|node_modules|absolute/,
  );
});

test("publication core sends paired bytes and API key over HTTP and polls renderer result", async (t) => {
  const requests = [];
  let polls = 0;
  let multipart;
  let multipartError;
  const server = createServer(async (request, response) => {
    if (request.url === "/api/openapi.json") { response.end(JSON.stringify(sourceContract())); return; }
    requests.push({
      method: request.method,
      url: request.url,
      authorization: request.headers.authorization,
    });
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (request.method === "POST") {
      try {
        const form = await new Response(Buffer.concat(chunks), {
          headers: { "content-type": request.headers["content-type"] },
        }).formData();
        multipart = {
          names: [...form.keys()].sort(),
          bundle: await form.get("bundle").text(),
          source: await form.get("source").text(),
        };
      } catch (error) {
        multipartError = error;
      }
    }
    response.setHeader("content-type", "application/json");
    if (request.method === "POST") {
      response.statusCode = 202;
      response.end(JSON.stringify({ id: "app-1", version: "1.0.0", state: "probing" }));
      return;
    }
    polls += 1;
    response.end(
      JSON.stringify(
        polls === 1
          ? { publication: { version: "1.0.0", state: "pending", activate_on_ready: true } }
          : {
              current_version: "1.0.0",
              publication: {
                version: "1.0.0",
                state: "ready",
                activate_on_ready: true,
                outcome: "activated",
              },
            },
      ),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address();

  const bundle = new Blob(["bundle"]);
  const result = await publishApp(bundle, {
    apiUrl: `http://127.0.0.1:${address.port}`,
    apiKey: "isk_secret",
    pollIntervalMs: 1,
    timeoutMs: 1000,
  });
  assert.equal(result.state, "ready");
  assert.equal(result.appId, "app-1");
  assert.equal(result.version, "1.0.0");
  assert.equal(result.activated, true);
  assert.equal(multipartError, undefined, "known paired multipart must parse over HTTP");
  assert.deepEqual(multipart, { names: ["bundle", "source"], bundle: "bundle", source: "author source" });
  const posts = requests.filter((request) => request.method === "POST");
  assert.equal(posts.length, 1, "accepted publication is sent once");
  const statusReads = requests.filter((request) => request.method === "GET");
  assert.ok(statusReads.length >= 2, "pending publication must reach the later terminal response");
  assert.ok(statusReads.every((request) => request.url === "/api/v1/apps/app-1?version=1.0.0"));
  assert.equal(requests[0].url, "/api/v1/apps?activate=true");
  assert.ok(requests.every((request) => request.authorization === "Bearer isk_secret"));
});

test("CLI preserves --no-activate intent when creating an app", async () => {
  let requestedURL = "";
  const fetch = async (url) => {
    requestedURL = String(url);
    return Response.json(
      { id: "app-new", version: "1.0.0", state: "ready", activated: false },
      { status: 201 },
    );
  };
  const result = await publishApp(new Blob(["bundle"]), {
    apiUrl: "http://iskra.invalid",
    apiKey: "isk_secret",
    activate: false,
    fetch,
  });
  assert.equal(requestedURL, "http://iskra.invalid/api/v1/apps?activate=false");
  assert.equal(result.activated, false);
  assert.equal(result.state, "ready");
});

test("CLI reports a ready version whose requested public activation was denied", async () => {
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return Response.json({ id: "app-1", version: "2.0.0", state: "probing" }, { status: 202 });
    }
    return Response.json({
      access: "public",
      current_version: "1.0.0",
      publication: {
        version: "2.0.0",
        state: "ready",
        activate_on_ready: true,
        outcome: "not_activated",
      },
    });
  };

  const result = await publishApp(new Blob(["bundle"]), {
    apiUrl: "http://iskra.invalid",
    apiKey: "isk_secret",
    appId: "app-1",
    pollIntervalMs: 1,
    timeoutMs: 1000,
    fetch,
  });
  assert.deepEqual(result, {
    appId: "app-1",
    version: "2.0.0",
    state: "ready_not_active",
    currentVersion: "1.0.0",
    activated: false,
  });
});

for (const [state, currentVersion] of [
  ["ready", "2.0.0"],
  ["pruned", "12.0.0"],
]) {
  test(`CLI preserves not_activated outcome after later changes to ${state} version`, async () => {
    let calls = 0;
    const fetch = async () => {
      calls += 1;
      if (calls === 1)
        return Response.json(
          { id: "app-history", version: "2.0.0", state: "probing" },
          { status: 202 },
        );
      return Response.json({
        current_version: currentVersion,
        publication: {
          version: "2.0.0",
          state,
          activate_on_ready: false,
          outcome: "not_activated",
        },
      });
    };
    const result = await publishApp(new Blob(["bundle"]), {
      apiUrl: "http://iskra.invalid",
      apiKey: "isk_secret",
      appId: "app-history",
      pollIntervalMs: 1,
      timeoutMs: 1000,
      fetch,
    });
    assert.equal(result.state, "ready_not_active");
    assert.equal(result.activated, false);
    assert.equal(result.currentVersion, currentVersion);
  });
}

test("CLI retains caller activation intent for a legacy null outcome", async () => {
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    if (calls === 1)
      return Response.json(
        { id: "app-legacy", version: "2.0.0", state: "probing" },
        { status: 202 },
      );
    return Response.json({
      current_version: "1.0.0",
      publication: { version: "2.0.0", state: "ready", activate_on_ready: false },
    });
  };
  const result = await publishApp(new Blob(["bundle"]), {
    apiUrl: "http://iskra.invalid",
    apiKey: "isk_secret",
    appId: "app-legacy",
    pollIntervalMs: 1,
    timeoutMs: 1000,
    fetch,
  });
  assert.equal(result.state, "ready_not_active");
  assert.equal(result.activated, false);
});

test("CLI timeout after acceptance returns durable probing identifiers", async () => {
  let calls = 0;
  let pollSignal;
  let pollAborted = false;
  const fetch = async (_url, init) => {
    calls += 1;
    if (calls === 1) {
      return Response.json(
        { id: "app-durable", version: "3.0.0", state: "probing" },
        { status: 202 },
      );
    }
    pollSignal = init.signal;
    assert.ok(pollSignal instanceof AbortSignal);
    return await new Promise((_resolve, reject) => {
      pollSignal.addEventListener("abort", () => {
        pollAborted = true;
        reject(pollSignal.reason);
      }, { once: true });
    });
  };

  const keepAlive = setTimeout(() => {}, 1000);
  let result;
  try {
    result = await publishApp(new Blob(["bundle"]), {
      apiUrl: "http://iskra.invalid",
      apiKey: "isk_secret",
      pollIntervalMs: 1,
      timeoutMs: 100,
      fetch,
    });
  } finally {
    clearTimeout(keepAlive);
  }
  assert.equal(pollAborted, true, "accepted publication reached an aborted poll");
  assert.equal(pollSignal.aborted, true);
  assert.deepEqual(result, {
    appId: "app-durable",
    version: "3.0.0",
    state: "probing",
    activated: false,
  });
});

test("CLI resumes a terminal outcome from a pruned version tombstone", async () => {
  const requested = [];
  const fetch = async (url) => {
    requested.push(String(url));
    if (requested.length === 1) {
      return Response.json(
        { id: "app-pruned", version: "2.0.0", state: "probing" },
        { status: 202 },
      );
    }
    return Response.json({
      current_version: "12.0.0",
      publication: {
        version: "2.0.0",
        state: "pruned",
        activate_on_ready: false,
        outcome: "not_requested",
      },
    });
  };

  const result = await publishApp(new Blob(["bundle"]), {
    apiUrl: "http://iskra.invalid",
    apiKey: "isk_secret",
    appId: "app-pruned",
    activate: false,
    pollIntervalMs: 1,
    timeoutMs: 1000,
    fetch,
  });
  assert.equal(requested[1], "http://iskra.invalid/api/v1/apps/app-pruned?version=2.0.0");
  assert.deepEqual(result, {
    appId: "app-pruned",
    version: "2.0.0",
    state: "ready",
    currentVersion: "12.0.0",
    activated: false,
  });
});

test("CLI preserves activation outcome after a newer version becomes current", async () => {
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return Response.json(
        { id: "app-history", version: "2.0.0", state: "probing" },
        { status: 202 },
      );
    }
    return Response.json({
      current_version: "3.0.0",
      publication: {
        version: "2.0.0",
        state: "ready",
        activate_on_ready: true,
        outcome: "activated",
      },
    });
  };
  const result = await publishApp(new Blob(["bundle"]), {
    apiUrl: "http://iskra.invalid",
    apiKey: "isk_secret",
    appId: "app-history",
    pollIntervalMs: 1,
    timeoutMs: 1000,
    fetch,
  });
  assert.deepEqual(result, {
    appId: "app-history",
    version: "2.0.0",
    state: "ready",
    currentVersion: "3.0.0",
    activated: true,
  });
});

test("CLI reports top-level problem+json code", async (t) => {
  const server = createServer(async (request, response) => {
    if (request.url === "/api/openapi.json") { response.end(JSON.stringify(sourceContract())); return; }
    for await (const _ of request) {
      /* drain multipart */
    }
    response.statusCode = 403;
    response.setHeader("content-type", "application/problem+json");
    response.end(
      JSON.stringify({ code: "insufficient_scope", title: "insufficient_scope", status: 403 }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const address = server.address();

  await assert.rejects(
    publishApp(new Blob(["bundle"]), {
      apiUrl: `http://127.0.0.1:${address.port}`,
      apiKey: "isk_secret",
    }),
    /insufficient_scope/,
  );
});

test("CLI probe failure raises a typed error with durable app identity", async () => {
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return Response.json(
        { id: "app-probe", version: "1.2.3", state: "probing" },
        { status: 202 },
      );
    }
    return Response.json({
      publication: { version: "1.2.3", state: "pending", probe_error: "healthz вернул 503" },
    });
  };
  await assert.rejects(
    publishApp(new Blob(["bundle"]), {
      apiUrl: "http://iskra.invalid",
      apiKey: "isk_secret",
      pollIntervalMs: 1,
      timeoutMs: 1000,
      fetch,
    }),
    (error) => {
      assert.ok(error instanceof PublicationFailedError);
      assert.equal(error.appId, "app-probe");
      assert.equal(error.version, "1.2.3");
      assert.equal(error.detail, "healthz вернул 503");
      assert.match(error.message, /проверка публикации не пройдена/);
      return true;
    },
  );
});

test("CLI retries transient poll failures and still reaches the terminal state", async () => {
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return Response.json(
        { id: "app-flaky", version: "1.0.0", state: "probing" },
        { status: 202 },
      );
    }
    if (calls === 2) return Response.json({ detail: "bad gateway" }, { status: 502 });
    if (calls === 3) throw new TypeError("fetch failed");
    return Response.json({
      current_version: "1.0.0",
      publication: {
        version: "1.0.0",
        state: "ready",
        activate_on_ready: true,
        outcome: "activated",
      },
    });
  };
  const result = await publishApp(new Blob(["bundle"]), {
    apiUrl: "http://iskra.invalid",
    apiKey: "isk_secret",
    pollIntervalMs: 1,
    timeoutMs: 5000,
    fetch,
  });
  assert.equal(calls, 4);
  assert.deepEqual(result, {
    appId: "app-flaky",
    version: "1.0.0",
    state: "ready",
    currentVersion: "1.0.0",
    activated: true,
  });
});

test("CLI treats a 4xx poll response as fatal without retries", async () => {
  let calls = 0;
  const fetch = async () => {
    calls += 1;
    if (calls === 1) {
      return Response.json(
        { id: "app-denied", version: "2.0.0", state: "probing" },
        { status: 202 },
      );
    }
    return Response.json({ detail: "insufficient_scope" }, { status: 403 });
  };
  await assert.rejects(
    publishApp(new Blob(["bundle"]), {
      apiUrl: "http://iskra.invalid",
      apiKey: "isk_secret",
      pollIntervalMs: 1,
      timeoutMs: 1000,
      fetch,
    }),
    (error) => {
      assert.ok(error instanceof PublicationFailedError);
      assert.equal(error.appId, "app-denied");
      assert.equal(error.version, "2.0.0");
      assert.equal(error.detail, "insufficient_scope");
      assert.match(error.message, /публикация не выполнена/);
      return true;
    },
  );
  assert.equal(calls, 2);
});

test("CLI rejects unknown flags on authoring and publishing subcommands", async () => {
  const cli = join(sdkRoot, "dist", "cli.js");
  const cases = [
    ["init", "--nam", "notes"],
    ["check", "--paht", "."],
    ["build", "--close"],
    ["pack", "--outpt", "out.zip"],
    ["source-pack", "--unknown"],
    ["publish", "--appid", "app-1"],
  ];
  for (const [command, ...badArgs] of cases) {
    await assert.rejects(execFileAsync(process.execPath, [cli, command, ...badArgs]), (error) => {
      assert.equal(error.code, 1, `${command}: ожидался ненулевой exit-код`);
      assert.match(error.stderr, /неизвестный аргумент/, `${command}: stderr=${error.stderr}`);
      assert.ok(
        error.stderr.includes(badArgs[0]),
        `${command}: stderr должен назвать ${badArgs[0]}: ${error.stderr}`,
      );
      assert.match(error.stderr, /допустимо/, `${command}: stderr без подсказки`);
      return true;
    });
  }
});

test("CLI publish prints durable identity when the probe fails", async (t) => {
  let publishedURL;
  const server = createServer(async (request, response) => {
    if (request.url === "/api/openapi.json") { response.end(JSON.stringify(sourceContract())); return; }
    for await (const _ of request) {
      /* drain multipart */
    }
    response.setHeader("content-type", "application/json");
    if (request.method === "POST") {
      publishedURL = request.url;
      response.statusCode = 202;
      response.end(JSON.stringify({ id: "app-e2e", version: "0.1.0", state: "probing" }));
      return;
    }
    response.end(
      JSON.stringify({
        publication: { version: "0.1.0", state: "pending", probe_error: "healthz недоступен" },
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();

  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-cli-e2e-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "probe-fail");
  await scaffoldApp(project, { name: "probe-fail" });

  const failure = await execFileAsync(
    process.execPath,
    [
      join(sdkRoot, "dist", "cli.js"), "publish", "--path", project, "--closed",
      "--app-id", "app-e2e", "--expected-base-version", "0.0.1",
    ],
    {
      env: {
        ...process.env,
        ISKRA_API_URL: `http://127.0.0.1:${address.port}`,
        ISKRA_API_KEY: "isk_secret",
      },
    },
  ).then(
    () => assert.fail("publish обязан завершиться ошибкой"),
    (error) => error,
  );
  assert.equal(publishedURL, "/api/v1/apps/app-e2e/versions?activate=true&expected_base_version=0.0.1");
  assert.equal(failure.code, 1);
  assert.match(failure.stderr, /проверка публикации не пройдена/);
  const structured = JSON.parse(failure.stdout.trim().split("\n").at(-1));
  assert.deepEqual(structured, {
    error: "app_publication_failed",
    status: 200,
    app_id: "app-e2e",
    version: "0.1.0",
    detail: "healthz недоступен",
  });
});

test("CLI bounds the initial publication request with the terminal deadline", async () => {
  let receivedSignal = false;
  let aborted = false;
  const hangingFetch = async (_url, init) => {
    receivedSignal = init.signal instanceof AbortSignal;
    return await new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        aborted = true;
        reject(init.signal.reason);
      }, { once: true });
    });
  };

  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(
      publishApp(new Blob(["bundle"]), {
        apiUrl: "http://iskra.invalid",
        apiKey: "isk_secret",
        timeoutMs: 100,
        fetch: hangingFetch,
      }),
      /не завершилась за отведённое время/,
    );
  } finally {
    clearTimeout(keepAlive);
  }
  assert.equal(receivedSignal, true);
  assert.equal(aborted, true, "initial POST reached its native abort signal");
});

test("packed SDK public types compile in a bare consumer without Node ambient types", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-bare-types-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const artifacts = join(root, "artifacts");
  const consumer = join(root, "consumer");
  await mkdir(artifacts);
  await mkdir(consumer);
  const { stdout } = await execFileAsync(
    "npm",
    ["pack", "--json", "--ignore-scripts", "--pack-destination", artifacts],
    { cwd: sdkRoot },
  );
  const { filename } = JSON.parse(stdout)["@iskra/apps"];
  await writeFile(
    join(consumer, "package.json"),
    JSON.stringify({
      name: "bare-sdk-type-consumer",
      version: "1.0.0",
      private: true,
      type: "module",
    }),
  );
  await execFileAsync(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", join(artifacts, filename)],
    { cwd: consumer },
  );
  await assert.rejects(readFile(join(consumer, "node_modules/@types/node/package.json")), {
    code: "ENOENT",
  });
  await writeFile(
    join(consumer, "consumer.ts"),
    `
import { IskraAPIError, appBasePath, appDataPath, openAppApiDatabase, type AppApiDatabase, type AppApiMountOptions, type IskraAPIErrorMetadata } from "@iskra/apps";
import { publishApp, type PublishOptions } from "@iskra/apps/deploy";
const deployOptions: PublishOptions = { apiUrl: "https://iskra.test", apiKey: "isk_test" };
const publish: () => Promise<unknown> = () => publishApp(new Blob(["r"]), new Blob(["s"]), deployOptions);
void publish;
const metadata: IskraAPIErrorMetadata = { title: "Busy", detail: "", requestId: "req", retryAfter: "5" };
const old: Error = new IskraAPIError(400, "invalid", "Invalid");
const current = new IskraAPIError(503, "busy", "Busy", metadata);
const requestId: string | undefined = current.requestId;
const env = Object.freeze({ APP_BASE_PATH: "/notes/", DATA_DIR: "/data" });
const basePath: string = appBasePath(env);
const dataPath: string = appDataPath("notes.sqlite", env);
void [old, requestId, basePath, dataPath];
const database: AppApiDatabase = openAppApiDatabase(new TextEncoder().encode(":memory:"), {
  timeout: 1000,
  enableForeignKeyConstraints: true,
  readBigInts: true,
  open: true,
  returnArrays: false,
});
const mountOptions: AppApiMountOptions = { database };
database.exec("CREATE TABLE example (value BLOB)");
const statement = database.prepare("SELECT value FROM example WHERE value = ?");
const first = statement.get(new Uint8Array([1]));
const cell: string | number | bigint | Uint8Array | null | undefined = first?.value;
const rows = statement.all({ value: new DataView(new ArrayBuffer(2)) });
const changes: number | bigint = statement.run({ value: 1n }).changes;
const inTransaction: boolean = database.isTransaction;
database.close();
void [mountOptions, cell, rows, changes, inTransaction];
`,
  );
  await writeFile(
    join(consumer, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        exactOptionalPropertyTypes: true,
        module: "NodeNext",
        moduleResolution: "NodeNext",
        target: "ES2022",
        types: [],
        noEmit: true,
      },
      include: ["*.ts"],
    }),
  );
  await execFileAsync("npx", ["--no-install", "tsc", "--project", "tsconfig.json"], {
    cwd: consumer,
  });
  await writeFile(join(consumer, "consumer.ts"), `
import { publishApp } from "@iskra/apps/deploy";
publishApp(new Blob(["runtime"]), { apiUrl: "https://iskra.test", apiKey: "isk_test" });
`);
  const invalidAppApiTypes = {
    authorizer: 'openAppApiDatabase(":memory:").setAuthorizer(() => 0);',
    bindings: 'openAppApiDatabase(":memory:").prepare("SELECT ?").run({ value: true });',
    output: 'const value: boolean = openAppApiDatabase(":memory:").prepare("SELECT 1 AS value").get()!.value;',
    timeout: 'openAppApiDatabase(":memory:", { timeout: "slow" });',
    arrays: 'const options = { timeout: 100, returnArrays: true }; openAppApiDatabase(":memory:", options);',
    closed: 'const options = { timeout: 100, open: false }; openAppApiDatabase(":memory:", options);',
  };
  for (const [name, source] of Object.entries(invalidAppApiTypes)) {
    await writeFile(join(consumer, `invalid-${name}.ts`), `import { openAppApiDatabase } from "@iskra/apps";\n${source}\n`);
  }
  await assert.rejects(
    execFileAsync("npx", ["--no-install", "tsc", "--project", "tsconfig.json"], { cwd: consumer }),
    (error) => {
      assert.match(error.stdout + error.stderr, /TS2554: Expected 3 arguments, but got 2/);
      for (const name of Object.keys(invalidAppApiTypes)) {
        assert.match(error.stdout + error.stderr, new RegExp(`invalid-${name}\\.ts\\(.*\\): error TS`));
      }
      return true;
    },
  );
});

test("installed tarball exposes deploy helper and runtime import excludes build-only dependencies", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "iskra-sdk-public-deploy-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { stdout } = await execFileAsync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", root], { cwd: sdkRoot });
  const { filename } = JSON.parse(stdout)["@iskra/apps"];
  await writeFile(join(root, "package.json"), '{"name":"sdk-public-deploy-consumer","version":"1.0.0","private":true,"type":"module"}');
  await execFileAsync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", join(root, filename)], { cwd: root });
  await writeFile(join(root, "runtime.mjs"), `
import { registerHooks } from "node:module";
registerHooks({ resolve(specifier, context, next) {
  if (["esbuild", "yazl", "typescript"].includes(specifier)) throw new Error("runtime loaded build dependency: " + specifier);
  return next(specifier, context);
} });
await import("@iskra/apps");
`);
  await execFileAsync(process.execPath, [join(root, "runtime.mjs")]);
  await writeFile(join(root, "deploy.mjs"), `
import assert from "node:assert/strict";
import { publishApp } from "@iskra/apps/deploy";
const schema = ${JSON.stringify(sourceContract())};
const calls = [];
const fetch = async (url, init) => {
  calls.push({ url, init });
  if (url.endsWith("/api/openapi.json")) return Response.json(schema);
  assert.deepEqual([...init.body.keys()], ["bundle", "source"]);
  assert.equal(await init.body.get("bundle").text(), "exact runtime");
  assert.equal(await init.body.get("source").text(), "exact source");
  return Response.json({ id: "notes", version: "1.0.0", state: "ready", activated: true }, { status: 201 });
};
const options = { apiUrl: "https://configured.test", apiKey: "isk_test", fetch };
const result = await publishApp(new Blob(["exact runtime"]), new Blob(["exact source"]), options);
assert.equal(result.appId, "notes");
assert.deepEqual(calls.map(({url}) => url), ["https://configured.test/api/openapi.json", "https://configured.test/api/v1/apps?activate=true"]);
await assert.rejects(publishApp(new Blob(["r"]), undefined, options), { code: "source_required" });
assert.equal(calls.length, 2);
schema.components.schemas.Pair.required = ["bundle"];
await assert.rejects(publishApp(new Blob(["r"]), new Blob(["s"]), options), { code: "source_contract_unavailable" });
assert.equal(calls.length, 3);
assert.equal(calls[2].init.method, "GET");
`);
  await execFileAsync(process.execPath, [join(root, "deploy.mjs")]);
});
