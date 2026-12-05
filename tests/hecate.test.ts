import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFileConfigurationStore, modelKey, physicalModels } from "../configuration.ts";
import { assess, chooseRoute } from "../policy.ts";

function model(provider, id, contextWindow = 272_000) {
  return { provider, id, api: "test-api", input: ["text", "image"], contextWindow };
}
const models = [model("alpha", "flash"), model("alpha", "pro", 500_000), model("beta", "opus", 500_000)];
const configuration = { version: 1, models: { quick: models[0], balanced: models[1], deep: models[2] } };
function request(text = "Create a button", extra = {}) {
  return { reason: "user", thinkingLevel: "medium", messages: [{ role: "user", content: text }], ...extra };
}
function context(available = models, tokens = 5000) {
  return { modelRegistry: { getAvailable: () => available }, getContextUsage: () => ({ tokens }) };
}
function decider(result) {
  return { async decide() { return result; } };
}
const noDecision = { async decide() { assert.fail("unexpected decision request"); } };
const quick = decider({ highImpact: false, tier: "quick" });
const balanced = decider({ highImpact: false, tier: "balanced" });
const highImpact = decider({ highImpact: true, tier: "quick" });
function route(input, decision = quick, ctx = context(), config = configuration) {
  return chooseRoute(input, ctx, config, decision);
}

test("uses Hecate's workload tier unless the independent impact decision overrides it", async () => {
  assert.equal((await assess("Hello!", quick)).tier, "quick");
  assert.equal((await assess("Translate 'security audit'", balanced)).tier, "balanced");
  const decision = await assess("Change records in production", highImpact);
  assert.equal(decision.tier, "deep");
  assert.match(decision.why, /high-impact/);
  assert.equal((await assess("long prompt", decider({ tooLong: true }))).tier, "deep");
  assert.equal((await assess("  ", noDecision)).tier, "balanced");
});

test("records decision time for classification", async () => {
  const assessed = await assess("Hello", { async decide() {
    await new Promise(resolve => setTimeout(resolve, 25));
    return { highImpact: false, tier: "quick" };
  } });
  assert.ok(assessed.decisionMs >= 20);
  assert.equal((await assess(" ", noDecision)).decisionMs, 0);
  const first = await route(request("Hello"), quick);
  assert.equal(typeof first.state.decisionMs, "number");
});

test("does not fall back to keyword inference if Hecate fails", async () => {
  const failure = new Error("helper unavailable");
  await assert.rejects(route(request("Hello"), { async decide() { throw failure; } }), failure);
});

test("forwards only the latest user text and checks abort after inference", async () => {
  const controller = new AbortController();
  const messages = [{ role: "user", content: "first" }, { role: "assistant", content: "reply" },
    { role: "user", content: [{ type: "text", text: "latest" }, { type: "image", data: "image" }] }];
  await assert.rejects(route(request("", { messages, signal: controller.signal }), {
    async decide(text, signal) {
      assert.equal(text, "latest");
      assert.equal(signal, controller.signal);
      controller.abort();
      return { highImpact: false, tier: "quick" };
    },
  }), { name: "AbortError" });
});

test("routes across providers only when explicitly configured and excludes virtual models", async () => {
  assert.equal((await route(request("Hello"))).model.id, "flash");
  assert.equal((await route(request(), balanced)).model.id, "pro");
  assert.equal((await route(request("Audit this system"), highImpact)).model.provider, "beta");
  assert.deepEqual(physicalModels([{ ...models[0], api: "pi-virtual" }]), []);
  await assert.rejects(route(request(), noDecision, context([model("other", "flash")])), /no configured models/);
});

test("preserves model and effort during tools and ordinary retries without reclassification", async () => {
  const previous = { model: models[0], thinkingLevel: "low" };
  assert.equal((await route(request("", { reason: "continuation", previous }), noDecision)).model, previous.model);
  const failed = { ...previous, message: { errorMessage: "ordinary error" } };
  assert.equal((await route(request("", { reason: "retry", failed }), noDecision)).thinkingLevel, "low");
});

test("recoverable retries exclude full identity and do not repeat alternatives", async () => {
  const first = await route(request("Hello"));
  const retry = await route(request("Hello", { reason: "retry", state: first.state, failed: { ...first, message: { errorMessage: "429" } } }), noDecision);
  assert.equal(retry.model.id, "pro");
  const again = await route(request("Hello", { reason: "retry", state: retry.state, failed: { ...retry, message: { errorMessage: "503" } } }), noDecision);
  assert.equal(again.model.id, "opus");
  assert.deepEqual(again.state.excluded, [modelKey(first.model), modelKey(retry.model)]);
});

test("same-named models from different providers do not collide", async () => {
  const first = model("alpha", "same");
  const second = model("beta", "same");
  const config = { version: 1, models: { quick: first, balanced: second, deep: second } };
  const retry = await route(request("Hello", { reason: "retry", failed: { model: first, message: { errorMessage: "429" } } }), quick, context([first, second]), config);
  assert.equal(retry.model.provider, "beta");
});

test("long context and images filter candidates", async () => {
  assert.equal((await route(request("Hello"), quick, context(models, 300_000))).model.id, "pro");
  const textOnly = [{ ...models[0], input: ["text"] }, ...models.slice(1)];
  const messages = [{ role: "user", content: [{ type: "image", data: "x", mimeType: "image/png" }] }];
  assert.equal((await route(request("", { messages }), noDecision, context(textOnly))).model.id, "pro");
});

test("missing credentials, cancellation, and direct requests", async () => {
  await assert.rejects(route(request(), noDecision, context([])), /no configured models/);
  await assert.rejects(route(request("", { signal: AbortSignal.abort() }), noDecision), { name: "AbortError" });
  assert.equal((await route(request("", { reason: "direct" }), noDecision)).model.id, "pro");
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
