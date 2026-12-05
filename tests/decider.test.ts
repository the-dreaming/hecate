import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installVerifiedBinary } from "../bridge-install.ts";
import { createHecateDecider } from "../decider.ts";

const helper = `#!${process.execPath}
const readline = require('node:readline');
let requests = 0;
readline.createInterface({ input: process.stdin }).on('line', line => {
  const { text, operation, models } = JSON.parse(line);
  if (operation === 'recommend') {
    if (models.length !== 2) return console.log(JSON.stringify({ recommendations: { quick: 5 } }));
    if (models[1].contextWindow !== 90000 || models[0].inputCost !== 1) throw Error('missing catalog facts');
    return console.log(JSON.stringify({ recommendations: { quick: 0, balanced: 1, deep: 1 } }));
  }
  if (text === 'wait') return;
  if (text === 'invalid') return console.log(JSON.stringify({ tier: 'unknown', highImpact: false }));
  if (text === 'too long') return console.log(JSON.stringify({ error: 'input_too_long' }));
  console.log(JSON.stringify({ highImpact: ++requests === 2, tier: 'quick' }));
});
`;

test("Hecate client reuses a worker, validates its responses, and can restart after an abort", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hecate-bridge-"));
  const binary = join(directory, "decider.cjs");
  await writeFile(binary, helper, { mode: 0o700 });
  const client = createHecateDecider(async () => binary, directory);
  try {
    assert.deepEqual(await client.decide("first"), { highImpact: false, tier: "quick" });
    assert.deepEqual(await client.decide("second\nline"), { highImpact: true, tier: "quick" });
    assert.deepEqual(await client.decide("too long"), { tooLong: true });
    await assert.rejects(client.decide("wait", AbortSignal.timeout(50)), { name: "TimeoutError" });
    assert.deepEqual(await client.decide("first after abort"), { highImpact: false, tier: "quick" });
    await assert.rejects(client.decide("invalid"), /no valid routing decision/);
  } finally {
    client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Hecate recommendations map only to candidates from the supplied catalog", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hecate-recommend-"));
  const binary = join(directory, "decider.cjs");
  await writeFile(binary, helper, { mode: 0o700 });
  const client = createHecateDecider(async () => binary, directory);
  const quick = { provider: "provider", id: "mini" };
  const deep = { provider: "provider", id: "pro" };
  try {
    assert.deepEqual(await client.recommend([
      { ...quick, api: "test", cost: { input: 1, output: 2 } },
      { ...deep, api: "test", contextWindow: 90000 },
    ]), { quick, balanced: deep, deep });
    await assert.rejects(client.recommend([{ ...quick, api: "test" }]), /no available model/);
  } finally {
    client.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("installs only a binary matching a unique SHA-256 entry", async t => {
  const directory = await mkdtemp(join(tmpdir(), "hecate-binary-"));
  const url = "https://example.invalid/v0.2.0";
  const name = "hecate-decider-darwin-arm64";
  const path = join(directory, name);
  const binary = Buffer.from("release binary");
  const sha256 = createHash("sha256").update(binary).digest("hex");
  let manifest = `${"0".repeat(64)}  ${name}\n`;
  t.mock.method(globalThis, "fetch", async asset => new Response(asset === `${url}/checksums.txt` ? manifest : binary));
  try {
    await assert.rejects(installVerifiedBinary(directory, name, url), /SHA-256 mismatch/);
    await assert.rejects(stat(path), { code: "ENOENT" });
    manifest = `${sha256}  ${name}\n`.repeat(2);
    await assert.rejects(installVerifiedBinary(directory, name, url), /Expected one SHA-256/);
    manifest = `${sha256}  ${name}\n`;
    await installVerifiedBinary(directory, name, url);
    assert.deepEqual(await readFile(path), binary);
    assert.equal((await stat(path)).mode & 0o777, 0o700);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
