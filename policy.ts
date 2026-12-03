import type { Api, Message, Model } from "@earendil-works/pi-ai";
import type { ModelRoute, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { modelKey, physicalModels, type RouterConfiguration, type Tier } from "./configuration.ts";

export interface RouterState {
  tier: Tier;
  why: string;
  excluded: string[];
}

export interface RoutingContext {
  modelRegistry: { getAvailable(): Model<Api>[] };
  getContextUsage(): { tokens: number | null } | undefined;
}

export interface Assessment {
  tier: Tier;
  why: string;
}

type RoutingRequest = ModelRouteRequest<RouterState>;

const RISK_PATTERN = /\b(arquitetura|architecture|seguranca|security|vulnerab\w*|race condition|deadlock|concorrencia|distributed|distribuid\w*|criptograf\w*|cryptograph\w*|root cause|causa raiz|producao|production|migra\w*|refator\w*|refactor\w*)\b/;
const CORRECTION_PATTERN = /\b(nao funcionou|ainda (falha|quebra|nao)|tente (de novo|novamente)|regressao|still (fails|broken)|try again)\b/;
const COMPLEX_PATTERN = /\b(multiplos arquivos|varios arquivos|multi.file|end.to.end|trade.?offs|plano detalhado|analise profunda|deep review)\b/;
const FOLLOW_UP_PATTERN = /^(sim|ok|pode|continue|continua|prossiga|faca isso|yes|go ahead|do it)[.!\s]*$/;
const GREETING_PATTERN = /^(oi|ola|bom dia|boa tarde|boa noite|hello|hi|obrigad[oa]|valeu|thanks)[!.,\s]*$/;
const SIMPLE_PATTERN = /^(traduza|translate|resuma|summarize|o que (e|significa)|what is|qual (e|o comando)|explique brevemente)\b/;
const RETRY_PATTERN = /429|rate.?limit|overload|capacity|503|502|504|temporar|timeout|timed out|model.*(unavailable|not found)|context.*(exceed|overflow|long)|too many tokens|prompt.*too long/i;

function normalizeText(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

export function assess(text: string, level: string, previousTier?: Tier): Assessment {
  const normalized = normalizeText(text);
  if (level === "high") return { tier: "deep", why: "perfil de qualidade escolhido em /thinking" };
  if (previousTier && FOLLOW_UP_PATTERN.test(normalized)) {
    return { tier: previousTier, why: "continuation of the previous task" };
  }
  if (CORRECTION_PATTERN.test(normalized)) return { tier: "deep", why: "correction after a previous attempt" };
  if (RISK_PATTERN.test(normalized) || COMPLEX_PATTERN.test(normalized) || text.length > 6000) {
    return { tier: "deep", why: "complexidade, risco ou pedido extenso" };
  }
  if (level === "low") return { tier: "quick", why: "perfil econômico" };
  if (text.length < 1200 && (GREETING_PATTERN.test(normalized) || SIMPLE_PATTERN.test(normalized))) {
    return { tier: "quick", why: "simple conversation or text transformation request" };
  }
  return { tier: "balanced", why: "standard task" };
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

function assessmentForRequest(request: RoutingRequest): Assessment {
  if (request.reason === "direct") return { tier: "balanced", why: "internal request" };
  if (request.reason === "retry" && request.state) {
    return { tier: request.state.tier, why: "fallback after recoverable failure" };
  }
  return assess(lastUserText(request.messages), request.thinkingLevel, request.state?.tier);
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

export function chooseRoute(
  request: RoutingRequest,
  context: RoutingContext,
  configuration: RouterConfiguration,
): ModelRoute<RouterState> {
  request.signal?.throwIfAborted();
  const available = availableModels(configuration, context);
  if (!available.length) throw new Error("hecate/auto: no configured models are available. Run /hecate setup or /login.");
  const sticky = request.failed ?? request.previous;
  const recoverable = request.reason === "retry" && RETRY_PATTERN.test(request.failed?.message.errorMessage ?? "");
  const stickyAvailable = sticky && available.some(model => modelKey(model) === modelKey(sticky.model));
  if (request.reason !== "user" && sticky && stickyAvailable && !recoverable) {
    return { model: sticky.model, thinkingLevel: sticky.thinkingLevel ?? "medium", state: request.state };
  }
  const assessment = assessmentForRequest(request);
  const excluded = excludedModels(request, recoverable);
  const compatible = compatibleModels(available, request, excluded, context.getContextUsage()?.tokens ?? 0);
  const selection = selectCandidate(compatible.candidates, configuration, assessment.tier, request.previous?.model);
  const why = assessment.why + (compatible.contextFiltered ? "; verificou janela de contexto" : "") +
    (selection.warm ? "; reaproveita modelo anterior" : "");
  const thinkingLevel = selection.tier === "quick" ? "low" : selection.tier === "deep" ? "high" : "medium";
  return { model: selection.model, thinkingLevel, state: { tier: selection.tier, why, excluded } };
}
