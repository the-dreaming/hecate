import type { Api, Message, Model } from "@earendil-works/pi-ai";
import type { ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { modelKey, physicalModels, type RouterConfiguration, type Tier } from "./configuration.ts";
import type { Decider } from "./decider.ts";

export interface RouterState {
  tier: Tier;
  why: string;
  decisionMs?: number;
  excluded: string[];
}

export interface RoutingContext {
  modelRegistry: { getAvailable(): Model<Api>[] };
  getContextUsage(): { tokens: number | null } | undefined;
}

export interface Assessment {
  tier: Tier;
  why: string;
  decisionMs?: number;
}

type RoutingRequest = ModelRouteRequest<RouterState>;

const RETRY_PATTERN = /429|rate.?limit|overload|capacity|503|502|504|temporar|timeout|timed out|model.*(unavailable|not found)|context.*(exceed|overflow|long)|too many tokens|prompt.*too long/i;

export async function assess(text: string, decider: Decider, signal?: AbortSignal): Promise<Assessment> {
  signal?.throwIfAborted();
  if (!text.trim()) return { tier: "balanced", why: "no text to classify", decisionMs: 0 };
  const started = performance.now();
  const result = await decider.decide(text, signal);
  const decisionMs = Math.round(performance.now() - started);
  signal?.throwIfAborted();
  if ("tooLong" in result) return { tier: "deep", why: "request exceeds Hecate's input limit", decisionMs };
  if (result.highImpact) return { tier: "deep", why: "Hecate identified a high-impact task", decisionMs };
  return { tier: result.tier, why: "Hecate classified the workload", decisionMs };
}

function lastUserText(messages: readonly Message[]): string {
  const content = messages.filter(message => message.role === "user").at(-1)?.content ?? "";
  return typeof content === "string"
    ? content
    : content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n");
}

function containsImages(messages: readonly Message[]): boolean {
  return messages.some(message => Array.isArray(message.content) &&
    message.content.some(block => block.type === "image"));
}

function tierOrder(tier: Tier): Tier[] {
  if (tier === "quick") return ["quick", "balanced", "deep"];
  if (tier === "deep") return ["deep", "balanced", "quick"];
  return ["balanced", "deep", "quick"];
}

async function assessmentForRequest(request: RoutingRequest, decider: Decider): Promise<Assessment> {
  if (request.reason === "direct") return { tier: "balanced", why: "internal request" };
  if (request.reason === "retry" && request.state) {
    return { tier: request.state.tier, why: "fallback after recoverable failure" };
  }
  return assess(lastUserText(request.messages), decider, request.signal);
}

function availableModels(configuration: RouterConfiguration, context: RoutingContext): Model<Api>[] {
  const configured = new Set(Object.values(configuration.models).map(modelKey));
  return physicalModels(context.modelRegistry.getAvailable()).filter(model => configured.has(modelKey(model)));
}

function excludedModels(request: RoutingRequest, recoverable: boolean): string[] {
  const excluded = request.reason === "retry" ? [...(request.state?.excluded ?? [])] : [];
  if (recoverable && request.failed) {
    const failedKey = modelKey(request.failed.model);
    if (!excluded.includes(failedKey)) excluded.push(failedKey);
  }
  return excluded;
}

function selectCandidate(
  candidates: Model<Api>[],
  configuration: RouterConfiguration,
  tier: Tier,
  previous?: Model<Api>,
): { model: Model<Api>; tier: Tier; warm: boolean } {
  for (const candidateTier of tierOrder(tier)) {
    const reference = configuration.models[candidateTier];
    const model = candidates.find(candidate => modelKey(candidate) === modelKey(reference));
    if (model) return { model, tier: candidateTier, warm: !!previous && modelKey(previous) === modelKey(model) };
  }
  throw new Error("hecate/auto: no configured compatible alternatives. Run /hecate setup or select another model.");
}

function compatibleModels(
  candidates: Model<Api>[],
  request: RoutingRequest,
  excluded: string[],
  tokens: number,
): { candidates: Model<Api>[]; contextFiltered: boolean } {
  let compatible = candidates.filter(model => !excluded.includes(modelKey(model)));
  if (containsImages(request.messages)) compatible = compatible.filter(model => model.input.includes("image"));
  const fitting = compatible.filter(model => model.contextWindow >= tokens * 1.15 + 16_000);
  return fitting.length ? { candidates: fitting, contextFiltered: fitting.length < compatible.length }
    : { candidates: compatible, contextFiltered: false };
}

export async function chooseRoute(
  request: RoutingRequest,
  context: RoutingContext,
  configuration: RouterConfiguration,
  decider: Decider,
): Promise<ModelRoute<RouterState>> {
  request.signal?.throwIfAborted();
  const available = availableModels(configuration, context);
  if (!available.length) throw new Error("hecate/auto: no configured models are available. Run /hecate setup or /login.");
  const sticky = request.failed ?? request.previous;
  const recoverable = request.reason === "retry" && RETRY_PATTERN.test(request.failed?.message.errorMessage ?? "");
  const stickyAvailable = sticky && available.some(model => modelKey(model) === modelKey(sticky.model) &&
    (!containsImages(request.messages) || model.input.includes("image")));
  if (request.reason !== "user" && sticky && stickyAvailable && !recoverable) {
    return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? "medium", state: request.state };
  }
  const excluded = excludedModels(request, recoverable);
  const compatible = compatibleModels(available, request, excluded, context.getContextUsage()?.tokens ?? 0);
  if (!compatible.candidates.length) throw new Error("hecate/auto: no configured compatible alternatives. Run /hecate setup or select another model.");
  const assessment = await assessmentForRequest(request, decider);
  const selection = selectCandidate(compatible.candidates, configuration, assessment.tier, request.previous?.model);
  const why = assessment.why + (compatible.contextFiltered ? "; checked context window" : "") +
    (selection.warm ? "; reusing the previous model" : "");
  const thinkingLevel = selection.tier === "quick" ? "low" : selection.tier === "deep" ? "high" : "medium";
  return {
    model: selection.model,
    thinkingLevel,
    state: { tier: selection.tier, why, decisionMs: assessment.decisionMs, excluded },
  };
}
