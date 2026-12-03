import { IskraClient } from "../../dist/index.js";

const payload = JSON.parse(process.argv[2]);
const batch = Array.isArray(payload);
const wires = [];
for (const { input, idempotencyKey } of batch ? payload : [payload]) {
  // A new SDK client per input preserves independent first/retry construction.
  const client = new IskraClient({
    apiUrl: "http://iskra-api",
    token: "viewer.jwt",
    fetch: async (url, init) => {
      wires.push({ method: init.method, url, headers: init.headers, body: init.body });
      return Response.json({
        conversation_id: "fixture",
        status: "completed",
        usage: { input_tokens: 0, output_tokens: 0 },
      });
    },
  });
  await client.run(input, { idempotencyKey });
}
// Keep the existing single-input fixture interface as well as the batch form.
process.stdout.write(JSON.stringify(batch ? wires : wires[0]));
