import { test } from "node:test";
import assert from "node:assert/strict";
import { runSetup } from "../setup.ts";

function candidate(provider, id) {
  return { provider, id, name: id, api: "test", reasoning: true, contextWindow: 200_000, cost: { input: 0, output: 0 } };
}

function setupContext(models, choices, confirmed = true) {
  const notifications = [];
  const prompts = [];
  return {
    notifications,
    prompts,
    hasUI: true,
    modelRegistry: { getAvailable: () => models },
    ui: {
      async select(title, options) {
        prompts.push({ title, options });
        const choice = choices.shift();
        return typeof choice === "number" ? options[choice] : choice;
      },
      async confirm(title, message) {
        prompts.push({ title, message });
        return confirmed;
      },
      notify(message) { notifications.push(message); },
    },
  };
}

function memoryStore() {
  let saved;
  return { async load() { return saved; }, async save(config) { saved = config; } };
}

const suggestions = {
  quick: { provider: "a", id: "flash" },
  balanced: { provider: "a", id: "pro" },
  deep: { provider: "a", id: "pro" },
};
const available = [candidate("a", "flash"), candidate("a", "pro"), candidate("b", "opus")];
const decider = {
  async prepare() { return true; },
  async recommend() { return suggestions; },
};

test("setup prepares Hecate before requesting recommendations for the chosen provider", async () => {
  const context = setupContext(available, [0, "Use suggestions"]);
  const store = memoryStore();
  let prepared = false;
  await runSetup(context, store, {
    async prepare() {
      assert.deepEqual(context.prompts, []);
      assert.equal(await store.load(), undefined);
      prepared = true;
      return true;
    },
    async recommend(models) {
      assert.equal(prepared, true);
      assert.deepEqual(models, available.slice(0, 2));
      assert.equal(await store.load(), undefined);
      return suggestions;
    },
  });
  assert.match(context.prompts[1].title, /quick: a\/flash/);
  assert.match(context.prompts.at(-1).message, /history/);
  assert.deepEqual((await store.load()).models, suggestions);
});

test("setup allows users to override the suggestions and cancel before saving", async () => {
  const store = memoryStore();
  const context = setupContext(available, [0, "Choose models manually", 1, 0, 0]);
  await runSetup(context, store, decider);
  assert.deepEqual((await store.load()).models.quick, { provider: "a", id: "pro" });
  const original = await store.load();
  await runSetup(setupContext(available, [0, undefined]), store, decider);
  await runSetup(setupContext(available, [0, "Use suggestions"], false), store, decider);
  assert.equal(await store.load(), original);
});

test("declining or failing preparation never requests recommendations or changes configuration", async () => {
  const store = memoryStore();
  await store.save({ version: 1, models: suggestions });
  const original = await store.load();
  const context = setupContext(available, []);
  const recommend = async () => assert.fail("unexpected recommendation");
  await runSetup(context, store, { prepare: async () => false, recommend });
  await assert.rejects(runSetup(context, store, {
    prepare: async () => { throw new Error("download failed"); }, recommend,
  }), /download failed/);
  assert.deepEqual(context.prompts, []);
  assert.equal(await store.load(), original);
});

test("setup offers a manual fallback when Hecate cannot recommend models", async () => {
  const store = memoryStore();
  const context = setupContext(available, [0, "Choose models manually", 1, 0, 1]);
  await runSetup(context, store, {
    ...decider,
    async recommend() { throw new Error("inference failed"); },
  });
  assert.ok(context.notifications.some(message => message.includes("inference failed")));
  assert.deepEqual((await store.load()).models.balanced, { provider: "a", id: "flash" });
});

test("a single model can serve all tiers without a Hecate recommendation", async () => {
  const store = memoryStore();
  await runSetup(setupContext([candidate("a", "flash")], []), store, {
    ...decider,
    async recommend() { assert.fail("unexpected recommendation"); },
  });
  const { models } = await store.load();
  assert.deepEqual(models.quick, models.deep);
});

test("setup rejects missing UI or physical models before preparing Hecate", async () => {
  const store = memoryStore();
  const notNeeded = { ...decider, async prepare() { assert.fail("unexpected Hecate setup"); } };
  await assert.rejects(runSetup({ hasUI: false }, store, notNeeded), /interactive/);
  await assert.rejects(runSetup(setupContext([{ ...candidate("v", "auto"), api: "pi-virtual" }], []), store, notNeeded), /No authenticated physical models/);
});
