import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { TIERS, type ModelCandidate, type ModelReference, type Tier } from "./configuration.ts";

export type Decision = { highImpact: boolean; tier: Tier } | { tooLong: true };

export interface Decider {
  decide(text: string, signal?: AbortSignal): Promise<Decision>;
}

function parseDecision(line: string): Decision {
  const result = JSON.parse(line) as { highImpact?: unknown; tier?: unknown; error?: unknown } | null;
  if (result?.error === "input_too_long") return { tooLong: true };
  if (typeof result?.highImpact !== "boolean" || !TIERS.some(tier => tier === result.tier)) {
    throw new Error("Hecate returned no valid routing decision. Run /hecate setup or select another model.");
  }
  return { highImpact: result.highImpact, tier: result.tier as Tier };
}

function parseRecommendations(line: string, models: readonly ModelCandidate[]): Record<Tier, ModelReference> {
  const result = JSON.parse(line) as { recommendations?: Partial<Record<Tier, unknown>>; error?: string } | null;
  if (typeof result?.error === "string") throw new Error(result.error);
  const recommendations = {} as Record<Tier, ModelReference>;
  for (const tier of TIERS) {
    const index = result?.recommendations?.[tier];
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= models.length) {
      throw new Error(`Hecate returned no available model for the ${tier} tier.`);
    }
    const { provider, id } = models[index];
    recommendations[tier] = { provider, id };
  }
  return recommendations;
}

export function createHecateDecider(resolveExecutable: () => Promise<string>, modelDirectory: string, allowDownload = false) {
  let worker: ChildProcessWithoutNullStreams | undefined;
  let active: AbortController | undefined;

  function stopWorker() {
    worker?.kill("SIGKILL");
    worker = undefined;
  }

  async function exchange<T>(input: string, parse: (line: string) => T, signal: AbortSignal | undefined, timeout: number): Promise<T> {
    signal?.throwIfAborted();
    if (active) throw new Error("Hecate is already processing a decision.");
    const controller = new AbortController();
    active = controller;
    const deadline = AbortSignal.timeout(timeout);
    const requestSignal = AbortSignal.any(signal ? [controller.signal, deadline, signal] : [controller.signal, deadline]);
    try {
      if (Buffer.byteLength(input) >= 1024 * 1024 - 1) throw new Error("The request exceeds the Hecate helper's message size limit.");
      if (!worker) {
        const executable = await resolveExecutable();
        const directory = await realpath(modelDirectory).catch(() => {
          throw new Error("Laya model directory is unavailable. Run /hecate setup.");
        });
        requestSignal.throwIfAborted();
        const args = allowDownload ? [directory, "--allow-download"] : [directory];
        const child = spawn(executable, args, { cwd: directory });
        worker = child;
        child.stderr.resume();
        child.on("error", () => { if (worker === child) worker = undefined; });
        child.on("exit", () => { if (worker === child) worker = undefined; });
        child.stdin.on("error", () => { if (worker === child) stopWorker(); });
      }
      const child = worker;
      return await new Promise<T>((resolve, reject) => {
        const lines = createInterface({ input: child.stdout });
        const cleanup = () => {
          lines.close();
          child.off("close", onClose);
          requestSignal.removeEventListener("abort", onAbort);
        };
        const onClose = () => {
          cleanup();
          reject(new Error("The Hecate helper exited before returning a decision. Run /hecate setup."));
        };
        const onAbort = () => {
          cleanup();
          if (worker === child) stopWorker();
          reject(requestSignal.reason);
        };
        lines.once("line", line => {
          cleanup();
          try {
            resolve(parse(line));
          } catch (error) {
            if (worker === child) stopWorker();
            reject(error);
          }
        });
        child.once("close", onClose);
        requestSignal.addEventListener("abort", onAbort, { once: true });
        if (requestSignal.aborted) onAbort();
        else child.stdin.write(`${input}\n`);
      });
    } finally {
      active = undefined;
    }
  }

  return {
    async decide(text: string, signal?: AbortSignal, timeout = 90_000): Promise<Decision> {
      signal?.throwIfAborted();
      const input = JSON.stringify({ text });
      if (Buffer.byteLength(input) >= 1024 * 1024 - 1) return { tooLong: true };
      return exchange(input, parseDecision, signal, timeout);
    },
    async recommend(models: readonly ModelCandidate[], signal?: AbortSignal): Promise<Record<Tier, ModelReference>> {
      const catalog = models.map(model => ({
        id: model.id, reasoning: model.reasoning, contextWindow: model.contextWindow,
        inputCost: model.cost?.input, outputCost: model.cost?.output,
      }));
      const input = JSON.stringify({ operation: "recommend", models: catalog });
      return exchange(input, line => parseRecommendations(line, models), signal, 180_000);
    },
    close() {
      active?.abort();
      stopWorker();
    },
  };
}
