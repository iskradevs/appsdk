export function sourceContract() {
  return {
    openapi: "3.0.3",
    paths: Object.fromEntries(["/api/v1/apps", "/api/v1/apps/{id}/versions"].map((path) => [path, { post: { requestBody: { $ref: "#/components/requestBodies/Publish" } } }])),
    components: {
      requestBodies: { Publish: { content: { "multipart/form-data": { schema: { $ref: "#/components/schemas/Pair" } } } } },
      schemas: { Pair: { type: "object", required: ["bundle", "source"], properties: { bundle: { type: "string", format: "binary" }, source: { type: "string", format: "binary" } } } },
    },
  };
}
export function sourceContractFetch(fetcher) {
  return (url, init) => String(url).endsWith("/api/openapi.json") ? Promise.resolve(Response.json(sourceContract())) : fetcher(url, init);
}

// Existing publication tests focus on POST/poll behavior. Their server fixture
// independently supplies the newly required discovery route.
export function publicationFixture(publish) {
  return (bundle, options) => publish(bundle, new Blob(["author source"]), {
    ...options,
    ...(options.fetch ? { fetch: sourceContractFetch(options.fetch) } : {}),
  });
}
