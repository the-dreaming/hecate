import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  modelKey,
  physicalModels,
  suggestConfiguration,
  TIERS,
  type ConfigurationStore,
  type ModelCandidate,
  type ModelReference,
  type RouterConfiguration,
  type Tier,
} from "./configuration.ts";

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
  suggested: ModelReference,
): Promise<ModelReference | undefined> {
  const ordered = [...models].sort((left, right) => {
    const leftSuggested = modelKey(left) === modelKey(suggested);
    const rightSuggested = modelKey(right) === modelKey(suggested);
    return Number(rightSuggested) - Number(leftSuggested) || formatModel(left).localeCompare(formatModel(right));
  });
  const labels = ordered.map(model => `${formatModel(model)}${modelKey(model) === modelKey(suggested) ? " (suggested)" : ""}`);
  const selected = await context.ui.select(`Model for ${TIER_LABELS[tier]} work`, labels);
  const index = selected === undefined ? -1 : labels.indexOf(selected);
  return index < 0 ? undefined : { provider: ordered[index].provider, id: ordered[index].id };
}

async function configureModels(context: ExtensionContext, models: ModelCandidate[]): Promise<RouterConfiguration | undefined> {
  const suggestion = suggestConfiguration(models);
  const action = await context.ui.select(
    `Automatic suggestion:\n${describeConfiguration(suggestion)}`,
    ["Use suggestion", "Choose models manually"],
  );
  if (action === "Use suggestion") return suggestion;
  if (action !== "Choose models manually") return undefined;
  const configuration: RouterConfiguration = { version: 1, models: { ...suggestion.models } };
  for (const tier of TIERS) {
    const selected = await selectModel(context, tier, models, suggestion.models[tier]);
    if (!selected) return undefined;
    configuration.models[tier] = selected;
  }
  return configuration;
}

export async function runSetup(context: ExtensionContext, store: ConfigurationStore): Promise<void> {
  if (!context.hasUI) throw new Error("/hecate setup requires an interactive UI.");
  const available = physicalModels(context.modelRegistry.getAvailable());
  if (!available.length) throw new Error("No authenticated physical models available. Use /login.");
  const provider = await selectProvider(context, available);
  if (!provider) return;
  const configuration = await configureModels(context, available.filter(model => model.provider === provider));
  if (!configuration) return;
  const confirmed = await context.ui.confirm(
    "Save global Hecate configuration?",
    `${describeConfiguration(configuration)}\n\nThese models may receive the conversation history.`,
  );
  if (!confirmed) return;
  await store.save(configuration);
  context.ui.notify("Hecate configured. Run /hecate on to activate it.", "info");
}
