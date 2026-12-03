import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  physicalModels,
  TIERS,
  type ConfigurationStore,
  type ModelCandidate,
  type ModelReference,
  type RouterConfiguration,
  type Tier,
} from "./configuration.ts";

export interface SetupDecider {
  prepare(): Promise<boolean>;
  recommend(models: readonly ModelCandidate[]): Promise<Record<Tier, ModelReference>>;
}

const TIER_LABELS: Record<Tier, string> = {
  quick: "quick",
  balanced: "balanced",
  deep: "complex",
};

function formatModel(model: ModelReference): string {
  return `${model.provider}/${model.id}`;
}

export function describeConfiguration(configuration: RouterConfiguration): string {
  return TIERS.map(tier => `${tier}: ${formatModel(configuration.models[tier])}`).join("\n");
}

async function selectProvider(context: ExtensionContext, models: ModelCandidate[]): Promise<string | undefined> {
  const providers = [...new Set(models.map(model => model.provider))].sort();
  if (providers.length === 1) return providers[0];
  return context.ui.select("Choose the authorized provider for Hecate", providers);
}

async function selectModel(
  context: ExtensionContext,
  tier: Tier,
  models: ModelCandidate[],
): Promise<ModelReference | undefined> {
  const ordered = [...models].sort((left, right) => formatModel(left).localeCompare(formatModel(right)));
  const labels = ordered.map(formatModel);
  const selected = await context.ui.select(`Model for ${TIER_LABELS[tier]} work`, labels);
  const index = selected === undefined ? -1 : labels.indexOf(selected);
  return index < 0 ? undefined : { provider: ordered[index].provider, id: ordered[index].id };
}

async function manualSelection(context: ExtensionContext, models: ModelCandidate[]): Promise<RouterConfiguration | undefined> {
  const selected = {} as Record<Tier, ModelReference>;
  for (const tier of TIERS) {
    const model = await selectModel(context, tier, models);
    if (!model) return undefined;
    selected[tier] = model;
  }
  return { version: 1, models: selected };
}

async function configureModels(context: ExtensionContext, models: ModelCandidate[], decider: SetupDecider): Promise<RouterConfiguration | undefined> {
  if (models.length === 1) {
    const { provider, id } = models[0];
    const model = { provider, id };
    return { version: 1, models: { quick: model, balanced: model, deep: model } };
  }
  const manual = "Choose models manually";
  let suggestion: RouterConfiguration;
  try {
    context.ui.notify("Asking Hecate to suggest a model for each tier…", "info");
    suggestion = { version: 1, models: await decider.recommend(models) };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    const reason = error instanceof Error ? error.message : String(error);
    context.ui.notify(`Hecate could not suggest models: ${reason}`, "warning");
    const action = await context.ui.select("Model suggestions unavailable", [manual, "Cancel setup"]);
    return action === manual ? manualSelection(context, models) : undefined;
  }
  const action = await context.ui.select(`Hecate's suggestions:\n${describeConfiguration(suggestion)}`, ["Use suggestions", manual]);
  if (action === "Use suggestions") return suggestion;
  return action === manual ? manualSelection(context, models) : undefined;
}

export async function runSetup(context: ExtensionContext, store: ConfigurationStore, decider: SetupDecider): Promise<void> {
  if (!context.hasUI) throw new Error("/hecate setup requires an interactive UI.");
  const available = physicalModels(context.modelRegistry.getAvailable());
  if (!available.length) throw new Error("No authenticated physical models available. Use /login.");
  if (!await decider.prepare()) return;
  const provider = await selectProvider(context, available);
  if (!provider) return;
  const candidates = available.filter(model => model.provider === provider);
  const configuration = await configureModels(context, candidates, decider);
  if (!configuration) return;
  const confirmed = await context.ui.confirm(
    "Save global Hecate configuration?",
    `${describeConfiguration(configuration)}\n\nThese models may receive the conversation history.`,
  );
  if (!confirmed) return;
  await store.save(configuration);
  context.ui.notify("Hecate configured. Run /hecate on to activate it.", "info");
}
