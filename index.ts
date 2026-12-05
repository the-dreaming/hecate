import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { resolveBridgeInstall } from "./bridge-install.ts";
import { createFileConfigurationStore, type ConfigurationStore } from "./configuration.ts";
import { createHecateDecider } from "./decider.ts";
import { assess, chooseRoute, type RouterState } from "./policy.ts";
import { describeConfiguration, runSetup } from "./setup.ts";

const USAGE = "/hecate setup | on | status | models | test <request>";

function notify(context: ExtensionCommandContext, message: string, type: "info" | "error" = "info"): void {
  if (context.hasUI) context.ui.notify(message, type);
  else console.log(message);
}

async function showModels(context: ExtensionCommandContext, store: ConfigurationStore): Promise<void> {
  const configuration = await store.load();
  if (!configuration) throw new Error("Hecate is not configured. Run /hecate setup.");
  const available = context.modelRegistry.getAvailable();
  const lines = describeConfiguration(configuration).split("\n");
  const tiers = ["quick", "balanced", "deep"] as const;
  notify(context, lines.map((line, index) => {
    const reference = configuration.models[tiers[index]];
    const usable = available.some(model => model.api !== "pi-virtual" && model.provider === reference.provider && model.id === reference.id);
    return `${line}${usable ? "" : " (unavailable)"}`;
  }).join("\n"));
}

export default function (pi: ExtensionAPI): void {
  const agentDir = getAgentDir();
  const store = createFileConfigurationStore(join(agentDir, "hecate.json"));
  const packageDir = dirname(fileURLToPath(import.meta.url));
  const dataDir = join(agentDir, "hecate");
  const modelDir = join(dataDir, "models");
  const session = new AbortController();
  const bridge = () => resolveBridgeInstall(packageDir, dataDir);
  const executable = async () => {
    const installation = await bridge();
    if (!await installation.installed()) throw new Error("Hecate helper not installed. Run /hecate setup.");
    return installation.executable;
  };
  const decider = createHecateDecider(executable, modelDir);
  let lastRoute: string | undefined;

  async function prepareDecider(context: ExtensionCommandContext): Promise<boolean> {
    const installation = await bridge();
    const installed = await installation.installed();
    if (!installed && !installation.assetUrl) throw new Error("HECATE_DECIDER_PATH does not point to an executable.");
    const source = installed ? "Reuse the local helper." : `Download the helper from ${installation.assetUrl} and verify its SHA-256 checksum.`;
    const model = "Hecate may download the Laya model (~429 MiB) from Hugging Face and verify its pinned SHA-256 checksum.";
    if (!await context.ui.confirm("Prepare the local Hecate classifier?", `${source}\n\n${model}`)) return false;
    session.signal.throwIfAborted();
    if (!installed) {
      notify(context, "Downloading and verifying the Hecate helper…");
      await installation.install(session.signal);
    }
    await mkdir(modelDir, { recursive: true, mode: 0o700 });
    notify(context, "Preparing the Laya model. The first download may take a few minutes…");
    return true;
  }

  async function configure(context: ExtensionCommandContext): Promise<void> {
    const setupDecider = createHecateDecider(executable, modelDir, true);
    try {
      await runSetup(context, store, {
        async prepare() {
          if (!await prepareDecider(context)) return false;
          await setupDecider.decide("Hello!", session.signal, 15 * 60_000);
          return true;
        },
        recommend: models => setupDecider.recommend(models, session.signal),
      });
    } finally {
      setupDecider.close();
    }
  }

  pi.on("session_shutdown", () => {
    session.abort();
    decider.close();
  });

  async function enable(context: ExtensionCommandContext): Promise<void> {
    if (!await store.load()) throw new Error("Run /hecate setup first.");
    await decider.decide("Hello!", session.signal);
    const model = context.modelRegistry.find("hecate", "auto");
    if (!model || !await pi.setModel(model)) throw new Error("hecate/auto is unavailable. Run /reload.");
    pi.setThinkingLevel("medium");
    notify(context, "hecate/auto enabled. Hecate will classify new requests locally.");
  }

  pi.registerVirtualModel<RouterState>({
    provider: "hecate",
    id: "auto",
    name: "Hecate Auto",
    thinkingLevels: ["medium"],
    input: ["text", "image"],
    async route(request, context) {
      const configuration = await store.load();
      if (!configuration) throw new Error("hecate/auto is not configured. Run /hecate setup.");
      const route = await chooseRoute(request, context, configuration, decider);
      if (request.reason !== "direct") {
        const reason = route.state?.why ?? "continuing with the same model";
        const duration = route.state?.decisionMs === undefined ? "" : ` · ${route.state.decisionMs} ms`;
        lastRoute = `${route.model.provider}/${route.model.id} · ${route.thinkingLevel}${duration}\nReason: ${reason}`;
        if (context.hasUI) context.ui.setStatus("hecate", `hecate: ${route.state?.tier ?? "continuation"}${duration}`);
      }
      return route;
    },
  });

  pi.on("model_select", (_event, context) => {
    if (context.model?.provider !== "hecate" && context.hasUI) context.ui.setStatus("hecate", undefined);
  });

  pi.registerCommand("hecate", {
    description: "Configure and inspect Hecate-backed model routing",
    async handler(args, context) {
      const [action = "status", ...words] = args.trim().split(/\s+/).filter(Boolean);
      try {
        if (action === "setup") return await configure(context);
        if (action === "on") {
          try {
            return await enable(context);
          } catch (error) {
            decider.close();
            throw error;
          }
        }
        if (action === "models") return await showModels(context, store);
        if (action === "test" && words.length) {
          const result = await assess(words.join(" "), decider, session.signal);
          return notify(context, `Preview: ${result.tier}\nReason: ${result.why}\nDecision time: ${result.decisionMs} ms\nNo API call; actual routing also considers configuration, context, and images.`);
        }
        if (action === "status") {
          return notify(context, `Selection: ${context.model?.provider}/${context.model?.id}\n${lastRoute ?? "No routing decisions observed since load."}\n${USAGE}`);
        }
        notify(context, USAGE);
      } catch (error) {
        notify(context, error instanceof Error ? error.message : String(error), "error");
      }
    },
  });
}
