import { readFile, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export const TIERS = ["quick", "balanced", "deep"] as const;
export type Tier = (typeof TIERS)[number];

export interface ModelReference {
  provider: string;
  id: string;
}

export interface RouterConfiguration {
  version: 1;
  models: Record<Tier, ModelReference>;
}

export interface ModelCandidate extends ModelReference {
  api: string;
  reasoning?: boolean;
  contextWindow?: number;
  cost?: { input: number; output: number };
}

export interface ConfigurationStore {
  load(): Promise<RouterConfiguration | undefined>;
  save(configuration: RouterConfiguration): Promise<void>;
}

function isReference(value: unknown): value is ModelReference {
  if (!value || typeof value !== "object") return false;
  const reference = value as Partial<ModelReference>;
  return typeof reference.provider === "string" && reference.provider.length > 0 &&
    typeof reference.id === "string" && reference.id.length > 0;
}

export function parseConfiguration(value: unknown): RouterConfiguration {
  if (!value || typeof value !== "object") throw new Error("Invalid router configuration.");
  const configuration = value as Partial<RouterConfiguration>;
  if (configuration.version !== 1 || !configuration.models ||
      !TIERS.every(tier => isReference(configuration.models?.[tier]))) {
    throw new Error("Invalid router configuration or unsupported version.");
  }
  return configuration as RouterConfiguration;
}

export function createFileConfigurationStore(path: string): ConfigurationStore {
  return {
    async load() {
      try {
        return parseConfiguration(JSON.parse(await readFile(path, "utf8")));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
    },
    async save(configuration) {
      const validated = parseConfiguration(configuration);
      await mkdir(dirname(path), { recursive: true });
      const temporaryPath = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporaryPath, `${JSON.stringify(validated, null, 2)}\n`, { mode: 0o600 });
        await rename(temporaryPath, path);
      } finally {
        const { unlink } = await import("node:fs/promises");
        await unlink(temporaryPath).catch(() => {});
      }
    },
  };
}

export function modelKey(model: ModelReference): string {
  return JSON.stringify([model.provider, model.id]);
}

export function physicalModels<T extends ModelCandidate>(models: readonly T[]): T[] {
  return models.filter(model => model.api !== "pi-virtual");
}
