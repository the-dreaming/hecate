import { join } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { createFileConfigurationStore, type ConfigurationStore } from "./configuration.ts";
import { assess, chooseRoute, type RouterState } from "./policy.ts";
import { describeConfiguration, runSetup } from "./setup.ts";

const USAGE = "/hecate setup | on | status | models | test <pedido>";

function notify(context: ExtensionCommandContext, message: string, type: "info" | "error" = "info"): void {
  if (context.hasUI) context.ui.notify(message, type);
  else console.log(message);
}

async function activate(pi: ExtensionAPI, context: ExtensionCommandContext, store: ConfigurationStore): Promise<void> {
  if (!await store.load()) throw new Error("Configure primeiro com /hecate setup.");
  const model = context.modelRegistry.find("hecate", "auto");
  if (!model || !await pi.setModel(model)) throw new Error("hecate/auto is unavailable. Run /reload.");
  pi.setThinkingLevel("medium");
  notify(context, "hecate/auto enabled. /thinking: low = efficiency; medium = automatic; high = quality.");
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
  const store = createFileConfigurationStore(join(getAgentDir(), "hecate.json"));
  let lastRoute: string | undefined;

  pi.registerVirtualModel<RouterState>({
    provider: "hecate",
    id: "auto",
    name: "Hecate Auto",
    thinkingLevels: ["low", "medium", "high"],
    input: ["text", "image"],
    async route(request, context) {
      const configuration = await store.load();
      if (!configuration) throw new Error("hecate/auto is not configured. Run /hecate setup.");
      const route = chooseRoute(request, context, configuration);
      if (request.reason !== "direct") {
        const reason = route.state?.why ?? "continuing with the same model";
        lastRoute = `${route.model.provider}/${route.model.id} · ${route.thinkingLevel}\nReason: ${reason}`;
        if (context.hasUI) context.ui.setStatus("hecate", `hecate: ${route.state?.tier ?? "continuation"}`);
      }
      return route;
    },
  });

  pi.on("model_select", (_event, context) => {
    if (context.model?.provider !== "hecate" && context.hasUI) context.ui.setStatus("hecate", undefined);
  });

  pi.registerCommand("hecate", {
    description: "Configurar e inspecionar o roteador inteligente",
    async handler(args, context) {
      const [action = "status", ...words] = args.trim().split(/\s+/).filter(Boolean);
      try {
        if (action === "setup") return await runSetup(context, store);
        if (action === "on") return await activate(pi, context, store);
        if (action === "models") return await showModels(context, store);
        if (action === "test" && words.length) {
          const result = assess(words.join(" "), context.thinkingLevel);
          return notify(context, `Preview: ${result.tier}\nReason: ${result.why}\nNo API call; actual routing also considers configuration, context, and images.`);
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
