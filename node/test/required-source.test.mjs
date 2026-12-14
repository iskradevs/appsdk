import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { publishApp } from "../dist/cli-core.js";
import { sourceContract } from "./fixtures/publication-contract.mjs";

const exec = promisify(execFile);
const cli = join(dirname(dirname(fileURLToPath(import.meta.url))), "dist/cli.js");
const key = "isk_source_test";
const accepted = () => Response.json({ id: "notes", version: "0.1.0", state: "ready", activated: true }, { status: 201 });
const options = (fetch, extra = {}) => ({ apiUrl: "https://configured.test", apiKey: key, fetch, ...extra });

test("helper requires source at runtime before network", async () => {
  let calls = 0;
  for (const source of [undefined, null, "", new Blob([]), new Uint8Array()])
    await assert.rejects(publishApp(new Blob(["runtime"]), source, options(async () => { calls++; return accepted(); })), { code: "source_required" });
  assert.equal(calls, 0);
});

for (const appId of [undefined, "notes"]) {
  test(`helper preflights selected ${appId ? "version" : "create"} operation then sends exact pair to configured destination`, async () => {
    const calls = [];
    const runtime = new Uint8Array([0, 1, 255]);
    const source = new Uint8Array([2, 0, 254]);
    await publishApp(runtime, source, options(async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/api/openapi.json")) {
        const contract = sourceContract();
        delete contract.paths[appId ? "/api/v1/apps" : "/api/v1/apps/{id}/versions"];
        return Response.json({ ...contract, servers: [{ url: "https://untrusted.test" }] });
      }
      return accepted();
    }, appId ? { appId } : {}));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].init.method, "GET");
    assert.equal(calls[1].url, `https://configured.test/api/v1/apps${appId ? "/notes/versions" : ""}?activate=true`);
    assert.equal(calls[1].init.headers.authorization, `Bearer ${key}`);
    assert.deepEqual([...calls[1].init.body.keys()].sort(), ["bundle", "source"]);
    assert.deepEqual(new Uint8Array(await calls[1].init.body.get("bundle").arrayBuffer()), runtime);
    assert.deepEqual(new Uint8Array(await calls[1].init.body.get("source").arrayBuffer()), source);
  });
}

const incompatible = {
  "old contract": () => { const d = sourceContract(); d.components.schemas.Pair.required = ["bundle"]; return Response.json(d); },
  "unknown operation": () => Response.json({ paths: {} }),
  "external ref": () => { const d = sourceContract(); d.paths["/api/v1/apps"].post.requestBody.$ref = "https://other.test/body"; return Response.json(d); },
  "missing local ref": () => { const d = sourceContract(); d.components.schemas.Pair.properties.source = { $ref: "#/missing" }; return Response.json(d); },
  "cyclic ref": () => { const d = sourceContract(); d.components.schemas.Pair.properties.source = { $ref: "#/components/schemas/Pair/properties/source" }; return Response.json(d); },
  "nonbinary source": () => { const d = sourceContract(); d.components.schemas.Pair.properties.source = { type: "string" }; return Response.json(d); },
  "nonobject schema": () => { const d = sourceContract(); d.components.schemas.Pair.type = "array"; return Response.json(d); },
  "404": () => new Response("missing", { status: 404 }),
  "invalid JSON": () => new Response("{invalid"),
  "unavailable": () => { throw new TypeError("unavailable"); },
};
for (const [name, reply] of Object.entries(incompatible)) {
  test(`discovery ${name} fails closed with no mutation`, async () => {
    let posts = 0;
    await assert.rejects(publishApp(new Blob(["r"]), new Blob(["s"]), options(async (_url, init) => {
      if (init.method === "POST") posts++;
      return reply();
    })), { code: "source_contract_unavailable" });
    assert.equal(posts, 0);
  });
}

test("each publication rechecks discovery and a stalled discovery body aborts before POST", async () => {
  let discovery = 0;
  const fetch = async (url, init) => {
    if (url.endsWith("/api/openapi.json")) { discovery++; return Response.json(sourceContract()); }
    return accepted();
  };
  for (let i = 0; i < 2; i++) await publishApp(new Blob(["r"]), new Blob(["s"]), options(fetch));
  assert.equal(discovery, 2);
  let posts = 0;
  await assert.rejects(publishApp(new Blob(["r"]), new Blob(["s"]), options(async (_url, init) => {
    if (init.method === "POST") posts++;
    return new Response(new ReadableStream({ start() {} }));
  }, { timeoutMs: 20 })), { code: "source_contract_unavailable" });
  assert.equal(posts, 0);
});

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), "iskra-required-source-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "project");
  const temporary = join(root, "temporary");
  await mkdir(join(path, "src"), { recursive: true });
  await mkdir(temporary);
  await writeFile(join(path, "app.json"), JSON.stringify({ name: "notes", version: "0.1.0", entry: "server.js", health: true, access: "private", storage: { kind: "sqlite" } }));
  await writeFile(join(path, "src/server.ts"), 'console.log("notes");');
  const run = (args, env = {}) => exec(process.execPath, [cli, ...args], { timeout: 30000, env: { ...process.env, TMPDIR: temporary, ISKRA_API_URL: "https://unused.invalid", ISKRA_API_KEY: key, ...env } });
  return { root, path, temporary, run };
}

for (const module of ["helper.ts", "src/.iskra-build/helper.ts", "src/.env-helper.ts", "data.json"]) {
  test(`source-pack and open/closed publish reject excluded author input ${module}`, async (t) => {
    const f = await project(t);
    await mkdir(dirname(join(f.path, module)), { recursive: true });
    await writeFile(join(f.path, module), module.endsWith("json") ? '{"label":"notes"}' : 'export const label = "notes";');
    const imported = module.startsWith("src/") ? `./${module.slice(4)}` : `../${module}`;
    await writeFile(join(f.path, "src/server.ts"), `import * as helper from ${JSON.stringify(imported)}; console.log(helper);`);
    for (const args of [["source-pack"], ["publish"], ["publish", "--closed"]]) {
      await assert.rejects(f.run([...args, "--path", f.path]), (error) => {
        assert.match(error.stdout + error.stderr, /source_project_incomplete/);
        assert.ok((error.stdout + error.stderr).includes(module));
        return true;
      });
      assert.deepEqual(await readdir(f.temporary), []);
    }
  });
}

test("auto publish sends source and runtime, preserves project and cleans temporaries after refusal", async (t) => {
  const f = await project(t);
  const originalManifest = await readFile(join(f.path, "app.json"), "utf8");
  const originalSource = await readFile(join(f.path, "src/server.ts"), "utf8");
  const requests = [];
  const server = createServer(async (request, response) => {
    if (request.url === "/api/openapi.json") { response.end(JSON.stringify(sourceContract())); return; }
    const parts = [];
    for await (const chunk of request) parts.push(chunk);
    const form = await new Request("http://fixture", { method: "POST", headers: request.headers, body: Buffer.concat(parts) }).formData();
    requests.push(form);
    response.writeHead(403, { "content-type": "application/json" });
    response.end(JSON.stringify({ code: "app_forbidden" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  await assert.rejects(f.run(["publish", "--path", f.path], { ISKRA_API_URL: `http://127.0.0.1:${server.address().port}` }), (error) => {
    const output = JSON.parse(error.stdout);
    assert.equal(output.code, "app_forbidden");
    assert.equal(output.status, 403);
    return true;
  });
  assert.equal(requests.length, 1);
  assert.deepEqual([...requests[0].keys()].sort(), ["bundle", "source"]);
  for (const field of ["bundle", "source"]) {
    const path = join(f.root, `${field}.zip`);
    await writeFile(path, Buffer.from(await requests[0].get(field).arrayBuffer()));
    await exec("unzip", ["-t", path]);
  }
  const source = (await exec("unzip", ["-p", join(f.root, "source.zip"), "src/server.ts"])).stdout;
  assert.equal(source, originalSource);
  assert.deepEqual(JSON.parse((await exec("unzip", ["-p", join(f.root, "source.zip"), "app.json"])).stdout), JSON.parse(originalManifest));
  const { stdout: runtime } = await exec("unzip", ["-p", join(f.root, "bundle.zip"), "server.js"]);
  assert.equal((await exec(process.execPath, ["--input-type=module", "--eval", runtime])).stdout, "notes\n");
  assert.equal(await readFile(join(f.path, "src/server.ts"), "utf8"), originalSource);
  assert.equal(await readFile(join(f.path, "app.json"), "utf8"), originalManifest);
  assert.deepEqual(await readdir(f.path), ["app.json", "src"]);
  assert.deepEqual(await readdir(f.temporary), []);
});

test("manual bundle requires source and path mode rejects explicit source before network", async (t) => {
  const f = await project(t);
  let requests = 0;
  const server = createServer((_request, response) => { requests++; response.end("{}"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const env = { ISKRA_API_URL: `http://127.0.0.1:${server.address().port}` };
  await assert.rejects(f.run(["publish", "--bundle", "runtime.zip"], env), (error) => {
    assert.equal(JSON.parse(error.stdout).code, "source_required");
    return true;
  });
  await assert.rejects(f.run(["publish", "--path", f.path, "--source", "source.zip"], env), (error) => {
    assert.ok(error.stderr.includes("--source") && error.stderr.includes("--bundle"));
    return true;
  });
  assert.equal(requests, 0);
  assert.deepEqual(await readdir(f.temporary), []);
});

test("moving author dependency into src makes source project portable and rebuildable", async (t) => {
  const f = await project(t);
  await writeFile(join(f.path, "src/helper.ts"), 'export const label = "portable source";');
  await writeFile(join(f.path, "src/server.ts"), 'import { label } from "./helper.js"; import { basename } from "node:path"; console.log(basename(label));');
  const output = join(f.root, "source.zip");
  await f.run(["source-pack", "--path", f.path, "--output", output]);
  const restored = join(f.root, "restored");
  await exec("unzip", ["-q", output, "-d", restored]);
  await rm(f.path, { recursive: true });
  const runtime = join(f.root, "restored.zip");
  await f.run(["pack", "--closed", "--path", restored, "--output", runtime]);
  const { stdout: js } = await exec("unzip", ["-p", runtime, "server.js"]);
  assert.equal((await exec(process.execPath, ["--input-type=module", "--eval", js])).stdout, "portable source\n");
  assert.deepEqual(await readdir(f.temporary), []);
});

for (const appId of [undefined, "notes"]) {
  test(`CLI rejects incompatible ${appId ? "version" : "create"} discovery without a mutation and preserves supplied archives`, async (t) => {
    const f = await project(t);
    const runtime = join(f.root, "runtime.zip");
    const source = join(f.root, "source.zip");
    await writeFile(runtime, "supplied runtime");
    await writeFile(source, "supplied source");
    let mutations = 0;
    const server = createServer((request, response) => {
      if (request.method !== "GET") mutations++;
      const contract = sourceContract();
      if (appId) delete contract.paths["/api/v1/apps/{id}/versions"];
      else contract.components.schemas.Pair.required = ["bundle"];
      response.end(JSON.stringify(contract));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    await assert.rejects(f.run(["publish", "--bundle", runtime, "--source", source, ...(appId ? ["--app-id", appId] : [])], { ISKRA_API_URL: `http://127.0.0.1:${server.address().port}` }), (error) => {
      assert.equal(JSON.parse(error.stdout).code, "source_contract_unavailable");
      return true;
    });
    assert.equal(mutations, 0);
    assert.equal(await readFile(runtime, "utf8"), "supplied runtime");
    assert.equal(await readFile(source, "utf8"), "supplied source");
  });
}

test("discovery that consumes the deadline prevents publication", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const start = Date.now();
  let posts = 0;
  let discoveries = 0;
  await assert.rejects(publishApp(new Blob(["r"]), new Blob(["s"]), options(async (url, init) => {
    if (init.method === "POST") { posts++; return accepted(); }
    discoveries++;
    t.mock.timers.setTime(start + 1001);
    return Response.json(sourceContract());
  }, { timeoutMs: 1000 })));
  assert.equal(discoveries, 1);
  assert.equal(posts, 0);
});

test("discovery redirect does not send publication credentials to another destination", async (t) => {
  let redirected = 0;
  const destination = createServer((_request, response) => { redirected++; response.end("{}"); });
  await new Promise((resolve) => destination.listen(0, "127.0.0.1", resolve));
  const origin = createServer((_request, response) => {
    response.writeHead(302, { location: `http://127.0.0.1:${destination.address().port}/api/openapi.json` });
    response.end();
  });
  await new Promise((resolve) => origin.listen(0, "127.0.0.1", resolve));
  t.after(() => { for (const server of [origin, destination]) { server.closeAllConnections(); server.close(); } });
  await assert.rejects(publishApp(new Blob(["r"]), new Blob(["s"]), { apiUrl: `http://127.0.0.1:${origin.address().port}`, apiKey: key }), { code: "source_contract_unavailable" });
  assert.equal(redirected, 0);
});


test("empty optional appId preflights the create route used by publication", async () => {
  const contract = sourceContract();
  delete contract.paths["/api/v1/apps/{id}/versions"];
  const calls = [];
  await publishApp(new Blob(["r"]), new Blob(["s"]), options(async (url, init) => {
    calls.push(url);
    return init.method === "GET" ? Response.json(contract) : accepted();
  }, { appId: "" }));
  assert.equal(calls[1], "https://configured.test/api/v1/apps?activate=true");
});


test("publish forwards the expected base, including an explicit empty version", async () => {
  for (const expectedBaseVersion of ["1.0.0+build", ""]) {
    await publishApp(new Blob(["r"]), new Blob(["s"]), options(async (url, init) => {
      if (init.method === "GET") return Response.json(sourceContract());
      assert.equal(new URL(url).searchParams.get("expected_base_version"), expectedBaseVersion);
      return accepted();
    }, { appId: "notes", expectedBaseVersion }));
  }
});
