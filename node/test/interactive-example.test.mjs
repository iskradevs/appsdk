import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { authoringExample } from "./fixtures/authoring-example.mjs";

const sdkRoot = dirname(dirname(fileURLToPath(import.meta.url)));

// Server paths execute actual Hono routes and the built SDK with real HTTP.
// Only the server bind is replaced by the shared authoring fixture. The submit
// controller uses existing narrow form/UI terminals in a VM; it does not prove
// browser DOM selectors, FormData, physical input, styles or rendering.
async function exampleFixture(
  t,
  result = {
    conversation_id: "conversation-1",
    status: "completed",
    answer: "ok",
    usage: { input_tokens: 1, output_tokens: 1 },
  },
) {
  const calls = [];
  const upstream = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: Buffer.concat(chunks).toString(),
    });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(result));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const fixture = await authoringExample(t, join(sdkRoot, "examples/interactive"), {
    env: {
      ISKRA_APP_TOKEN: undefined,
      ISKRA_API_URL: `http://127.0.0.1:${upstream.address().port}`,
      APP_BASE_PATH: "/interactive",
    },
  });
  const request = fixture.request;
  const post = (body) =>
    request("run", {
      method: "POST",
      headers: { "content-type": "application/json", "X-Iskra-Identity": "viewer.jwt" },
      body,
    });
  return {
    calls,
    post,
    async screen(fetch) {
      const asset = await request("screen.js");
      assert.equal(asset.status, 200);
      return screenFixture(await asset.text(), fetch);
    },
  };
}

function screenFixture(script, fetch) {
  let submit;
  const classes = new Set();
  const button = {
    disabled: false,
    classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) },
  };
  const status = { className: "", textContent: "" };
  const output = { textContent: "" };
  const input = { value: "Проверь" };
  const form = {
    addEventListener: (event, listener) => {
      assert.equal(event, "submit");
      submit = listener;
    },
    querySelector: () => button,
  };
  runInNewContext(script, {
    document: {
      querySelector: (selector) =>
        ({ "#ask": form, "#status": status, "#result": output })[selector],
    },
    FormData: class {
      get() {
        return input.value;
      }
    },
    crypto: webcrypto,
    TypeError,
    fetch: (url, init) => {
      const request = new Request(new URL(url, "http://example.test/interactive/"), init);
      assert.equal(request.url, "http://example.test/interactive/run");
      assert.equal(request.method, "POST");
      assert.equal(request.headers.get("content-type")?.split(";")[0], "application/json");
      return fetch(url, init);
    },
  });
  return {
    input,
    classes,
    button,
    status,
    output,
    submit: () => submit({ preventDefault() {}, currentTarget: form }),
  };
}

test("interactive submit controller retries a lost response with the same action key and captured payload", async (t) => {
  const fixture = await exampleFixture(t);
  const screen = await fixture.screen(async (_url, init) => {
    assert.equal(screen.button.disabled, true);
    assert.equal(screen.classes.has("is-busy"), true);
    const response = await fixture.post(init.body);
    if (fixture.calls.length === 1) {
      await response.text(); // Upstream завершился; потерян только ответ браузеру.
      screen.input.value = "Другая задача";
      throw new TypeError("connection lost");
    }
    return response;
  });
  await screen.submit();
  assert.equal(fixture.calls.length, 2);
  const [first, retry] = fixture.calls;
  assert.ok(first.headers["idempotency-key"]);
  assert.equal(retry.headers["idempotency-key"], first.headers["idempotency-key"]);
  assert.equal(retry.body, first.body);
  assert.equal(JSON.parse(first.body).message, "Проверь");
  assert.equal(JSON.parse(screen.output.textContent).status, "completed");
  assert.equal(screen.button.disabled, false);
  assert.equal(screen.classes.has("is-busy"), false);
  assert.ok(screen.status.className.split(/\s+/).includes("status--ok"));
});

test("interactive submit controller starts a new action on every submit after interaction_required", async (t) => {
  const fixture = await exampleFixture(t, {
    status: "interaction_required",
    conversation_id: "conversation-1",
    usage: { input_tokens: 1, output_tokens: 1 },
    interaction: {
      tool_call_id: "tool-1",
      inputs: [{ name: "city", label: "Город", type: "text", required: true }],
    },
  });
  const screen = await fixture.screen((_url, init) => fixture.post(init.body));
  await screen.submit();
  const shown = JSON.parse(screen.output.textContent);
  assert.equal(shown.status, "interaction_required");
  assert.equal(shown.conversation_id, "conversation-1");
  assert.equal(shown.interaction.tool_call_id, "tool-1");
  assert.deepEqual(shown.interaction.inputs, [{ name: "city", label: "Город", type: "text", required: true }]);
  await screen.submit();
  assert.equal(fixture.calls.length, 2);
  const keys = fixture.calls.map((call) => call.headers["idempotency-key"]);
  assert.ok(keys.every(Boolean));
  assert.notEqual(keys[0], keys[1]);
  assert.equal(fixture.calls[0].body, fixture.calls[1].body);
  assert.equal(screen.button.disabled, false);
  assert.equal(screen.classes.has("is-busy"), false);
});

test("interactive submit controller bounds transport retries and does not retry an HTTP refusal", async () => {
  const script = await readFile(join(sdkRoot, "examples/interactive/static/screen.js"), "utf8");
  let transportCalls = 0;
  const broken = screenFixture(script, async () => {
    transportCalls++;
    throw new TypeError("offline");
  });
  await broken.submit();
  assert.equal(transportCalls, 2);
  assert.equal(broken.button.disabled, false);
  assert.ok(broken.status.className.split(/\s+/).includes("status--error"));
  assert.equal(broken.classes.has("is-busy"), false);
  assert.match(broken.status.textContent, /offline/);
  let refusedCalls = 0;
  const refused = screenFixture(script, async () => {
    refusedCalls++;
    return Response.json({ error: "denied" }, { status: 503 });
  });
  await refused.submit();
  assert.equal(refusedCalls, 1);
  assert.equal(refused.button.disabled, false);
  assert.ok(refused.status.className.split(/\s+/).includes("status--error"));
  assert.equal(refused.classes.has("is-busy"), false);
});

test("interactive run routes preserve continuation and reject invalid keys", async (t) => {
  const fixture = await exampleFixture(t);
  await t.test("passes continuation inputs and caller action keys to the SDK", async () => {
    for (const idempotency_key of ["action-1", "continuation-2", "continuation-2"]) {
      const response = await fixture.post(
        JSON.stringify({
          message: "Продолжи",
          conversation_id: "conversation-1",
          inputs: { city: "Омск" },
          idempotency_key,
        }),
      );
      assert.equal(response.status, 200);
      await response.text();
    }
    assert.deepEqual(
      fixture.calls.map((call) => call.headers["idempotency-key"]),
      ["action-1", "continuation-2", "continuation-2"],
    );
    for (const call of fixture.calls) {
      assert.equal(call.method, "POST");
      assert.equal(call.url, "/api/v1/chat");
      assert.equal(call.headers.authorization, "Bearer viewer.jwt");
      assert.deepEqual(JSON.parse(call.body), {
        message: "Продолжи",
        conversation_id: "conversation-1",
        policy: { inputs: { city: "Омск" } },
      });
    }
  });
  await t.test("rejects missing or empty keys before an upstream request", async () => {
    const before = fixture.calls.length;
    for (const idempotency_key of [undefined, "", "   "]) {
      const response = await fixture.post(JSON.stringify({ message: "Проверь", idempotency_key }));
      assert.equal(response.status, 400);
    }
    assert.equal(fixture.calls.length, before);
  });
});
