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

test("setup limits suggestions to the chosen provider and saves only after confirmation", async () => {
  const context = setupContext([candidate("a", "flash"), candidate("a", "pro"), candidate("b", "opus")], [0, 1, 0, 0, 0]);
  const store = memoryStore();
  await runSetup(context, store);
  const saved = await store.load();
  assert.equal(saved.models.quick.provider, "a");
  assert.equal(saved.models.deep.provider, "a");
  assert.ok(context.prompts.slice(2, 5).every(prompt => prompt.options.every(option => option.startsWith("a/"))));
  assert.match(context.prompts.at(-1).message, /history/);
});

test("canceling selection or confirmation leaves configuration unchanged", async () => {
  const candidates = [candidate("a", "flash")];
  const store = memoryStore();
  await runSetup(setupContext(candidates, [undefined]), store);
  assert.equal(await store.load(), undefined);
  await runSetup(setupContext(candidates, [0], false), store);
  assert.equal(await store.load(), undefined);
});

test("setup accepts a suggestion in one step", async () => {
  const store = memoryStore();
  const context = setupContext([candidate("a", "flash"), candidate("a", "opus")], [0]);
  await runSetup(context, store);
  assert.equal((await store.load()).models.deep.id, "opus");
  assert.equal(context.prompts.length, 2);
});

test("setup rejects missing UI or physical models", async () => {
  const store = memoryStore();
  await assert.rejects(runSetup({ hasUI: false }, store), /interactive/);
  await assert.rejects(runSetup(setupContext([{ ...candidate("v", "auto"), api: "pi-virtual" }], []), store), /No authenticated physical models/);
});
