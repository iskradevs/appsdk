import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { buildApp, packProject, packProjectPair, packProjectSource } from "../dist/cli-core.js";

const exec = promisify(execFile);

async function fixture(t, { metadata, parentMetadata, modules, server }) {
  const root = await mkdtemp(join(tmpdir(), "iskra-source-build-contract-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const parent = join(root, "author-environment");
  const project = join(parent, "project");
  await mkdir(join(project, "src"), { recursive: true });
  await writeFile(join(project, "app.json"), JSON.stringify({ name: "notes", version: "0.1.0", entry: "server.js", health: true, access: "private", storage: { kind: "sqlite" } }));
  for (const [name, value] of Object.entries(metadata ?? {})) await writeFile(join(project, name), JSON.stringify(value));
  for (const [name, value] of Object.entries(parentMetadata ?? {})) await writeFile(join(parent, name), JSON.stringify(value));
  for (const [name, value] of Object.entries({ "src/server.ts": server, ...modules })) {
    await mkdir(dirname(join(project, name)), { recursive: true });
    await writeFile(join(project, name), value);
  }
  return { root, project, runtime: join(root, "original.zip"), source: join(root, "source.zip") };
}

async function output(path) {
  const { stdout: server } = await exec("unzip", ["-p", path, "server.js"]);
  return (await exec(process.execPath, ["--input-type=module", "--eval", server])).stdout;
}

async function restoredOutput(f) {
  const restored = join(f.root, "restored");
  await exec("unzip", ["-q", f.source, "-d", restored]);
  // Restoration runs without the original project or its ambient metadata.
  await rm(dirname(f.project), { recursive: true });
  const runtime = join(f.root, "restored.zip");
  await packProject(restored, runtime, { closedDependencies: true });
  return output(runtime);
}

for (const parent of [false, true]) {
  for (const operation of ["buildApp", "packProject"]) {
    test(`open ${operation} uses ${parent ? "parent" : "root"} tsconfig paths and transforms`, async (t) => {
      const f = await fixture(t, {
        [parent ? "parentMetadata" : "metadata"]: {
          "tsconfig.json": {
            compilerOptions: {
              baseUrl: parent ? "./project" : ".",
              paths: { "@author/*": ["src/*"] },
              useDefineForClassFields: false,
            },
          },
        },
        server: 'import { value } from "@author/value"; const events = []; class Base { set field(value) { events.push(value); } } class Child extends Base { field = value; } new Child(); console.log(JSON.stringify(events));',
        modules: { "src/value.ts": "export const value = 42;" },
      });
      if (operation === "buildApp") {
        const build = await buildApp(f.project);
        const server = await readFile(join(build, "server.js"), "utf8");
        assert.equal((await exec(process.execPath, ["--input-type=module", "--eval", server])).stdout, "[42]\n");
      } else {
        await packProject(f.project, f.runtime);
        assert.equal(await output(f.runtime), "[42]\n");
      }
    });
  }

  test(`closed pair and source-pack ignore ${parent ? "parent" : "root"} tsconfig class-field settings when restoring`, async (t) => {
    const f = await fixture(t, {
      [parent ? "parentMetadata" : "metadata"]: { "tsconfig.json": { compilerOptions: { useDefineForClassFields: false } } },
      server: 'const events = []; class Base { set field(value) { events.push(value); } } class Child extends Base { field = 123; } new Child(); console.log(JSON.stringify(events));',
    });
    await packProjectPair(f.project, f.runtime, f.source, { closedDependencies: true });
    const original = await output(f.runtime);
    await packProjectSource(f.project, f.source);
    const restored = await restoredOutput(f);
    assert.equal(original, "[]\n");
    assert.equal(restored, original);
  });

  test(`closed pair preserves entry semantics and side effects despite ${parent ? "parent" : "root"} package metadata`, async (t) => {
    const f = await fixture(t, {
      [parent ? "parentMetadata" : "metadata"]: { "package.json": { type: "module", sideEffects: false } },
      server: 'import "./hook.js"; import answer from "./dep.cjs"; console.log(JSON.stringify(answer), this === undefined);',
      modules: {
        "src/hook.ts": 'console.log("hook");',
        "src/dep.cjs": 'exports.__esModule = true; exports.default = "value";',
      },
    });
    await packProjectPair(f.project, f.runtime, f.source, { closedDependencies: true });
    const original = await output(f.runtime);
    assert.equal(original, 'hook\n"value" false\n');
    assert.equal(await restoredOutput(f), original);
  });

  for (const extension of ["ts", "js", "mts", "cts", "mjs", "cjs"]) {
    test(`closed restore ignores ${parent ? "parent" : "root"} package type for author .${extension}`, async (t) => {
      const f = await fixture(t, {
        [parent ? "parentMetadata" : "metadata"]: { "package.json": { type: "module" } },
        server: `import "./module.${extension}";`,
        modules: {
          [`src/module.${extension}`]: 'import answer from "./dep.cjs"; console.log(JSON.stringify(answer), this === undefined);',
          "src/dep.cjs": 'exports.__esModule = true; exports.default = "value";',
        },
      });
      await packProjectPair(f.project, f.runtime, f.source, { closedDependencies: true });
      const original = await output(f.runtime);
      const expected = ["mjs", "mts"].includes(extension) ? '{"__esModule":true,"default":"value"} true\n' : '"value" false\n';
      assert.equal(original, expected);
      assert.equal(await restoredOutput(f), original);
    });
  }
}


for (const target of ["project root", "excluded directory", "root symlink"]) {
  test(`source closure rejects unarchived resolution metadata through ${target}`, async (t) => {
    const f = await fixture(t, {
      metadata: target === "project root" ? { "package.json": { main: "src/helper.ts" } } : {},
      server: `import { label } from ${JSON.stringify(target === "project root" ? "../" : target === "root symlink" ? "../alias" : "./.iskra-build")}; console.log(label);`,
      modules: { "src/helper.ts": 'export const label = "author";' },
    });
    if (target === "excluded directory") {
      await mkdir(join(f.project, "src/.iskra-build"));
      await writeFile(join(f.project, "src/.iskra-build/package.json"), '{"main":"../helper.ts"}');
    }
    if (target === "root symlink") await symlink(join(f.project, "src/helper.ts"), join(f.project, "alias.ts"));
    for (const prepare of [
      () => packProjectPair(f.project, f.runtime, f.source, { closedDependencies: true }),
      () => packProjectSource(f.project, f.source),
    ]) await assert.rejects(prepare(), /source_project_incomplete/);
  });
}

test("source closure restores directory package metadata that is included in src", async (t) => {
  const f = await fixture(t, {
    server: 'import { label } from "./library"; console.log(label);',
    modules: {
      "src/library/package.json": '{"main":"entry.ts"}',
      "src/library/entry.ts": 'export const label = "archived directory metadata";',
    },
  });
  await packProjectPair(f.project, f.runtime, f.source, { closedDependencies: true });
  const original = await output(f.runtime);
  assert.equal(original, "archived directory metadata\n");
  assert.equal(await restoredOutput(f), original);
});
