import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileConfigurationStore, modelKey, physicalModels, suggestConfiguration } from "../configuration.ts";
import { assess, chooseRoute } from "../policy.ts";

function model(provider, id, contextWindow = 272_000) {
  return { provider, id, api: "test-api", name: id, input: ["text", "image"], reasoning: true,
    contextWindow, cost: { input: 0, output: 0 } };
}
const models = [model("alpha", "flash"), model("alpha", "pro", 500_000), model("beta", "opus", 500_000)];
const configuration = { version: 1, models: { quick: models[0], balanced: models[1], deep: models[2] } };
function request(text = "Create a button", extra = {}) {
  return { reason: "user", thinkingLevel: "medium", messages: [{ role: "user", content: text }], ...extra };
}
function context(available = models, tokens = 5000) {
  return { modelRegistry: { getAvailable: () => available }, getContextUsage: () => ({ tokens }) };
}
function route(input, ctx = context(), config = configuration) {
  return chooseRoute(input, ctx, config);
}

test("classifies tasks and preserves risk at low effort", () => {
  assert.equal(assess("Hello!", "medium").tier, "quick");
  assert.equal(assess("Create a button", "medium").tier, "balanced");
  for (const text of ["Review security", "Refactor the architecture", "It still fails", "Fix race condition", "Database migration"]) {
    assert.equal(assess(text, "low").tier, "deep", text);
  }
  assert.equal(assess("Hello", "high").tier, "deep");
  assert.equal(assess("Continue", "medium", "deep").tier, "deep");
});

test("suggests physical models without depending on a provider", () => {
  const virtual = { ...model("virtual", "opus"), api: "pi-virtual" };
  const suggestion = suggestConfiguration([...models, virtual]);
  assert.equal(suggestion.models.quick.id, "flash");
  assert.equal(suggestion.models.balanced.id, "pro");
  assert.equal(suggestion.models.deep.id, "opus");
  assert.equal(physicalModels([virtual]).length, 0);
  assert.throws(() => suggestConfiguration([virtual]), /No authenticated physical models/);
});

test("a single model can serve all tiers", () => {
  const suggestion = suggestConfiguration([models[0]]);
  assert.deepEqual(suggestion.models.quick, suggestion.models.deep);
});

test("routes across providers only when explicitly configured", () => {
  assert.equal(route(request("Hello")).model.id, "flash");
  assert.equal(route(request()).model.id, "pro");
  assert.equal(route(request("Analyze the architecture")).model.provider, "beta");
  assert.throws(() => route(request(), context([model("other", "flash")])), /no configured models/);
});

test("preserves model and effort during tools and ordinary retries", () => {
  const previous = { model: models[0], thinkingLevel: "low" };
  assert.equal(route(request("", { reason: "continuation", previous })).model, previous.model);
  const failed = { ...previous, message: { errorMessage: "ordinary error" } };
  assert.equal(route(request("", { reason: "retry", failed })).thinkingLevel, "low");
});

test("recoverable retries exclude full identity and do not repeat alternatives", () => {
  const first = route(request("Hello"));
  const retry = route(request("Hello", { reason: "retry", state: first.state, failed: { ...first, message: { errorMessage: "429" } } }));
  assert.equal(retry.model.id, "pro");
  const again = route(request("Hello", { reason: "retry", state: retry.state, failed: { ...retry, message: { errorMessage: "503" } } }));
  assert.equal(again.model.id, "opus");
  assert.deepEqual(again.state.excluded, [modelKey(first.model), modelKey(retry.model)]);
});

test("same-named models from different providers do not collide", () => {
  const first = model("alpha", "same");
  const second = model("beta", "same");
  const config = { version: 1, models: { quick: first, balanced: second, deep: second } };
  const retry = route(request("Hello", { reason: "retry", failed: { model: first, message: { errorMessage: "429" } } }), context([first, second]), config);
  assert.equal(retry.model.provider, "beta");
});

test("long context and images filter candidates", () => {
  assert.equal(route(request("Hello"), context(models, 300_000)).model.id, "pro");
  const textOnly = [{ ...models[0], input: ["text"] }, ...models.slice(1)];
  const messages = [{ role: "user", content: [{ type: "image", data: "x", mimeType: "image/png" }] }];
  assert.equal(route(request("", { messages }), context(textOnly)).model.id, "pro");
});

test("missing credentials, cancellation, and direct requests", () => {
  assert.throws(() => route(request(), context([])), /no configured models/);
  assert.throws(() => route(request("", { signal: AbortSignal.abort() })));
  assert.equal(route(request("", { reason: "direct" })).model.id, "pro");
});

test("configuration is persisted, validated, and independent of the project directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hecate-"));
  const path = join(directory, "config.json");
  const store = createFileConfigurationStore(path);
  try {
    assert.equal(await store.load(), undefined);
    await store.save(configuration);
    assert.deepEqual(await store.load(), configuration);
    assert.equal(JSON.parse(await readFile(path, "utf8")).version, 1);
    await writeFile(path, JSON.stringify({ version: 999 }));
    await assert.rejects(store.load(), /Invalid/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
