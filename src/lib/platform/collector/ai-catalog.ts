// Which vendor an AI service, app, tool or provider belongs to.
//
// Shadow AI is decided per vendor: use is sanctioned when the person holds a
// seat on a subscription from the same vendor. The collector reports names
// the way the product presents itself ("ChatGPT", "Cursor", "codex") and
// subscriptions are entered free-hand ("Anthropic", "OpenAI"), so both sides
// are reduced to one vendor id here before they are compared.

// SHIELD: the AI catalog, in one place. Everything the platform and its
// devices match AI by is listed here and derived from here: AI_APPS below,
// the browser extension's AI_WEB_HOSTS (ai-guard.ts), the analyst's
// KNOWN_AI_DOMAINS (analyst/classify/catalogue.ts), and the `aiCatalog` block
// collectors receive with their policy (device-catalog.ts). The collector
// compiles in a subset as its fallback (cli/internal/collector/aicatalog);
// device-catalog.test.ts fails when that subset names a host missing here.

/** A hostname an AI provider answers on. `app` marks an AI product's own service (chatgpt.com) as distinct from a model API (api.openai.com). */
export type AiProviderHost = { provider: string; host: string; app?: boolean };

/**
 * Hosts the collector's network observer matches by resolved address. Each was
 * resolved on 2026-10-14 and its addresses compared with those of about a
 * hundred ordinary hosts; where one is shared with ordinary traffic, the
 * ordinary host is in SHARED_HOSTS and that address is never attributed. The
 * per-host notes live with the collector's copy (aicatalog/builtin.go).
 */
export const AI_PROVIDER_HOSTS: readonly AiProviderHost[] = [
	// Model APIs.
	{ provider: "anthropic", host: "api.anthropic.com" },
	{ provider: "openai", host: "api.openai.com" },
	{ provider: "google", host: "generativelanguage.googleapis.com" },
	{ provider: "google", host: "aiplatform.googleapis.com" },
	{ provider: "xai", host: "api.x.ai" },
	{ provider: "mistral", host: "api.mistral.ai" },
	{ provider: "cohere", host: "api.cohere.com" },
	{ provider: "cohere", host: "api.cohere.ai" },
	{ provider: "groq", host: "api.groq.com" },
	{ provider: "together", host: "api.together.xyz" },
	{ provider: "together", host: "api.together.ai" },
	{ provider: "deepseek", host: "api.deepseek.com" },
	{ provider: "openrouter", host: "openrouter.ai" },
	{ provider: "perplexity", host: "api.perplexity.ai" },
	{ provider: "huggingface", host: "router.huggingface.co" },
	{ provider: "replicate", host: "api.replicate.com" },
	{ provider: "fireworks", host: "api.fireworks.ai" },
	{ provider: "cerebras", host: "api.cerebras.ai" },
	{ provider: "elevenlabs", host: "api.elevenlabs.io" },
	{ provider: "ai21", host: "api.ai21.com" },
	{ provider: "voyage", host: "api.voyageai.com" },
	{ provider: "deepinfra", host: "api.deepinfra.com" },
	{ provider: "sambanova", host: "api.sambanova.ai" },
	{ provider: "assemblyai", host: "api.assemblyai.com" },
	{ provider: "deepgram", host: "api.deepgram.com" },
	{ provider: "stability", host: "api.stability.ai" },
	// AI products' own services: a non-browser process reaching one is that
	// product's client. windsurf.com is absent: it is Vercel's shared address.
	{ provider: "openai", host: "chatgpt.com", app: true },
	{ provider: "openai", host: "chat.openai.com", app: true },
	{ provider: "openai", host: "ab.chatgpt.com", app: true },
	{ provider: "openai", host: "ws.chatgpt.com", app: true },
	{ provider: "anthropic", host: "claude.ai", app: true },
	{ provider: "google", host: "gemini.google.com", app: true },
	{ provider: "microsoft", host: "copilot.microsoft.com", app: true },
	{ provider: "perplexity", host: "perplexity.ai", app: true },
	{ provider: "perplexity", host: "www.perplexity.ai", app: true },
	{ provider: "cursor", host: "api2.cursor.sh", app: true },
	{ provider: "cursor", host: "api3.cursor.sh", app: true },
	{ provider: "github", host: "api.githubcopilot.com", app: true },
	{ provider: "github", host: "api.individual.githubcopilot.com", app: true },
	{ provider: "github", host: "api.business.githubcopilot.com", app: true },
	{ provider: "github", host: "api.enterprise.githubcopilot.com", app: true },
	{ provider: "github", host: "copilot-proxy.githubusercontent.com", app: true },
	{ provider: "codeium", host: "server.codeium.com", app: true },
	{ provider: "codeium", host: "inference.codeium.com", app: true },
	{ provider: "codeium", host: "server.self-serve.windsurf.com", app: true },
];

/**
 * SHIELD: wildcard hosts — cloud model APIs that answer on per-resource or
 * per-region names. Collectors match them only against hostnames a process
 * was seen contacting (they cannot be resolved ahead of time). A leading
 * "*." is one or more labels, a "*" label elsewhere exactly one, "*-x" a
 * label ending "-x". Mirrors cli/internal/collector/aicatalog/patterns.go;
 * providers match ai-endpoints.ts endpointProvider.
 */
export type AiHostPattern = { provider: string; pattern: string; app?: boolean };

export const AI_HOST_PATTERNS: readonly AiHostPattern[] = [
	{ provider: "azure-openai", pattern: "*.openai.azure.com" },
	{ provider: "azure-openai", pattern: "*.cognitiveservices.azure.com" },
	{ provider: "azure-openai", pattern: "*.services.ai.azure.com" },
	{ provider: "azure-openai", pattern: "*.models.ai.azure.com" },
	{ provider: "bedrock", pattern: "bedrock-runtime.*.amazonaws.com" },
	{ provider: "bedrock", pattern: "bedrock-runtime-fips.*.amazonaws.com" },
	{ provider: "bedrock", pattern: "bedrock-agent-runtime.*.amazonaws.com" },
	{ provider: "google", pattern: "*-aiplatform.googleapis.com" },
];

/** A desktop application that is an AI product. The first name is the one the platform shows; the rest are other names the OS reports it by. */
export type AiDesktopApp = { names: readonly string[]; vendor: string; bundleIds?: readonly string[]; exes?: readonly string[] };

export const AI_DESKTOP_APPS: readonly AiDesktopApp[] = [
	{ names: ["ChatGPT"], vendor: "openai", bundleIds: ["com.openai.chat", "com.openai.codex"], exes: ["ChatGPT.exe"] },
	{ names: ["Claude"], vendor: "anthropic", bundleIds: ["com.anthropic.claudefordesktop"], exes: ["Claude.exe"] },
	{ names: ["Cursor"], vendor: "cursor", bundleIds: ["com.todesktop.230313mzl4w4u92"], exes: ["Cursor.exe"] },
	{ names: ["Windsurf"], vendor: "codeium", bundleIds: ["com.exafunction.windsurf"], exes: ["Windsurf.exe"] },
	{ names: ["GitHub Copilot"], vendor: "github" },
	{ names: ["Microsoft Copilot", "Copilot"], vendor: "microsoft" },
	{ names: ["Perplexity"], vendor: "perplexity", bundleIds: ["ai.perplexity.mac"], exes: ["Perplexity.exe"] },
	{ names: ["Gemini"], vendor: "google" },
	{ names: ["LM Studio"], vendor: "local", bundleIds: ["ai.elementlabs.lmstudio"], exes: ["LM Studio.exe"] },
	{ names: ["Ollama"], vendor: "local", bundleIds: ["com.electron.ollama"], exes: ["ollama app.exe"] },
	{ names: ["Jan"], vendor: "local", bundleIds: ["jan.ai.app"], exes: ["Jan.exe"] },
	{ names: ["Msty"], vendor: "local" },
	{ names: ["Poe"], vendor: "quora" },
	{ names: ["Zed"], vendor: "zed", bundleIds: ["dev.zed.Zed"], exes: ["Zed.exe"] },
	{ names: ["Warp"], vendor: "warp", bundleIds: ["dev.warp.Warp-Stable"], exes: ["warp.exe"] },
	{ names: ["Granola"], vendor: "granola" },
	{ names: ["Otter.ai"], vendor: "otter" },
	// SHIELD: Superhuman and Grammarly moved to AI_BUILT_IN_APPS: an email
	// client and a writing assistant with AI built in, not AI products whose
	// every minute of use is AI use.
];

/**
 * SHIELD: what an application is to the AI catalogue. `ai_tool`: an AI
 * product (ChatGPT, Cursor): using it is using AI. `ai_built_in`: an ordinary
 * application with AI built in (Notion, Slack, Word): having it, or spending
 * time in it, is not AI use, so shadow AI never flags it on presence alone —
 * only on evidence of AI use (its process reaching an AI provider). `not_ai`:
 * neither.
 */
export const AI_APP_CLASSES = ["ai_tool", "ai_built_in", "not_ai"] as const;
export type AiAppClass = (typeof AI_APP_CLASSES)[number];
export const isAiAppClass = (value: unknown): value is AiAppClass => typeof value === "string" && (AI_APP_CLASSES as readonly string[]).includes(value);

/**
 * SHIELD: an application with AI built in. `feature` names the AI it carries.
 * `unverified` lists the identifiers that were not read from an installed copy
 * (taken from the vendor's documentation or installers, to be confirmed on a
 * machine that has the app); the rest were read from installed copies on
 * 2026-10-14.
 */
export type AiBuiltInApp = AiDesktopApp & { feature: string; unverified?: readonly string[] };

export const AI_BUILT_IN_APPS: readonly AiBuiltInApp[] = [
	// Notion AI.
	{ names: ["Notion"], vendor: "notion", feature: "Notion AI", bundleIds: ["notion.id"], exes: ["Notion.exe"], unverified: ["notion.id", "Notion.exe"] },
	// Slack AI (summaries, search answers).
	{ names: ["Slack"], vendor: "slack", feature: "Slack AI", bundleIds: ["com.tinyspeck.slackmacgap"], exes: ["slack.exe"], unverified: ["com.tinyspeck.slackmacgap", "slack.exe"] },
	// Zoom AI Companion.
	{ names: ["Zoom", "zoom.us"], vendor: "zoom", feature: "Zoom AI Companion", bundleIds: ["us.zoom.xos"], exes: ["Zoom.exe"], unverified: ["us.zoom.xos", "Zoom.exe"] },
	// Figma AI.
	{ names: ["Figma"], vendor: "figma", feature: "Figma AI", bundleIds: ["com.figma.Desktop"], exes: ["Figma.exe"], unverified: ["com.figma.Desktop", "Figma.exe"] },
	// Canva Magic Studio.
	{ names: ["Canva"], vendor: "canva", feature: "Magic Studio", bundleIds: ["com.canva.CanvaDesktop"], exes: ["Canva.exe"], unverified: ["com.canva.CanvaDesktop", "Canva.exe"] },
	// Grammarly's generative writing assistance.
	{ names: ["Grammarly Desktop", "Grammarly"], vendor: "grammarly", feature: "Grammarly generative AI", bundleIds: ["com.grammarly.ProjectLlama"], exes: ["Grammarly.Desktop.exe"], unverified: ["com.grammarly.ProjectLlama", "Grammarly.Desktop.exe"] },
	// Microsoft 365 apps, with Copilot in each.
	{ names: ["Microsoft Word"], vendor: "microsoft", feature: "Copilot in Word", bundleIds: ["com.microsoft.Word"], exes: ["WINWORD.EXE"], unverified: ["WINWORD.EXE"] },
	{ names: ["Microsoft Excel"], vendor: "microsoft", feature: "Copilot in Excel", bundleIds: ["com.microsoft.Excel"], exes: ["EXCEL.EXE"], unverified: ["EXCEL.EXE"] },
	{ names: ["Microsoft PowerPoint"], vendor: "microsoft", feature: "Copilot in PowerPoint", bundleIds: ["com.microsoft.Powerpoint"], exes: ["POWERPNT.EXE"], unverified: ["POWERPNT.EXE"] },
	{ names: ["Microsoft Outlook"], vendor: "microsoft", feature: "Copilot in Outlook", bundleIds: ["com.microsoft.Outlook"], exes: ["OUTLOOK.EXE", "olk.exe"], unverified: ["OUTLOOK.EXE", "olk.exe"] },
	{ names: ["Microsoft OneNote"], vendor: "microsoft", feature: "Copilot in OneNote", bundleIds: ["com.microsoft.onenote.mac"], exes: ["ONENOTE.EXE"], unverified: ["ONENOTE.EXE"] },
	{ names: ["Microsoft Teams"], vendor: "microsoft", feature: "Copilot in Teams", bundleIds: ["com.microsoft.teams2"], exes: ["ms-teams.exe"], unverified: ["ms-teams.exe"] },
	// Browsers with an assistant built in: Gemini in Chrome (Google
	// Workspace's desktop surface), Copilot in Edge, Arc's and Dia's AI.
	{ names: ["Google Chrome"], vendor: "google", feature: "Gemini in Chrome", bundleIds: ["com.google.Chrome"], exes: ["chrome.exe"], unverified: ["chrome.exe"] },
	{ names: ["Microsoft Edge"], vendor: "microsoft", feature: "Copilot in Edge", bundleIds: ["com.microsoft.edgemac"], exes: ["msedge.exe"], unverified: ["com.microsoft.edgemac", "msedge.exe"] },
	{ names: ["Arc"], vendor: "thebrowsercompany", feature: "Arc Max", bundleIds: ["company.thebrowser.Browser"], exes: ["Arc.exe"], unverified: ["company.thebrowser.Browser", "Arc.exe"] },
	{ names: ["Dia"], vendor: "thebrowsercompany", feature: "Dia's assistant", bundleIds: ["company.thebrowser.dia"], unverified: ["company.thebrowser.dia"] },
	// Adobe Creative Cloud apps with Firefly, and Acrobat's AI Assistant.
	{ names: ["Adobe Photoshop"], vendor: "adobe", feature: "Firefly generative fill", bundleIds: ["com.adobe.Photoshop"], exes: ["Photoshop.exe"], unverified: ["Photoshop.exe"] },
	{ names: ["Adobe Illustrator"], vendor: "adobe", feature: "Firefly generative vectors", bundleIds: ["com.adobe.illustrator"], exes: ["Illustrator.exe"], unverified: ["Illustrator.exe"] },
	{ names: ["Adobe Acrobat", "Acrobat"], vendor: "adobe", feature: "Acrobat AI Assistant", bundleIds: ["com.adobe.Acrobat.Pro"], exes: ["Acrobat.exe"], unverified: ["Acrobat.exe"] },
	{ names: ["Adobe Lightroom"], vendor: "adobe", feature: "Firefly generative remove", bundleIds: ["com.adobe.mas.lightroomCC"], exes: ["lightroom.exe"], unverified: ["com.adobe.mas.lightroomCC", "lightroom.exe"] },
	{ names: ["Adobe Premiere Pro"], vendor: "adobe", feature: "Firefly generative extend", exes: ["Adobe Premiere Pro.exe"], unverified: ["Adobe Premiere Pro.exe"] },
	// Work and knowledge tools with AI features.
	{ names: ["Linear"], vendor: "linear", feature: "Linear AI", bundleIds: ["com.linear"], exes: ["Linear.exe"], unverified: ["com.linear", "Linear.exe"] },
	{ names: ["Miro"], vendor: "miro", feature: "Miro AI", bundleIds: ["com.electron.realtimeboard"], exes: ["Miro.exe"], unverified: ["com.electron.realtimeboard", "Miro.exe"] },
	{ names: ["ClickUp"], vendor: "clickup", feature: "ClickUp Brain", bundleIds: ["com.clickup.desktop-app"], exes: ["ClickUp.exe"], unverified: ["com.clickup.desktop-app", "ClickUp.exe"] },
	{ names: ["Loom"], vendor: "loom", feature: "Loom AI", bundleIds: ["com.loom.desktop"], exes: ["Loom.exe"], unverified: ["com.loom.desktop", "Loom.exe"] },
	{ names: ["Superhuman"], vendor: "superhuman", feature: "Superhuman AI", bundleIds: ["com.superhuman.electron"], exes: ["Superhuman.exe"], unverified: ["com.superhuman.electron", "Superhuman.exe"] },
	{ names: ["Raycast"], vendor: "raycast", feature: "Raycast AI", bundleIds: ["com.raycast.macos"], exes: ["Raycast.exe"], unverified: ["com.raycast.macos", "Raycast.exe"] },
	{ names: ["Obsidian"], vendor: "obsidian", feature: "AI plugins", bundleIds: ["md.obsidian"], exes: ["Obsidian.exe"], unverified: ["md.obsidian", "Obsidian.exe"] },
	// Developer tools that ship an assistant: Copilot in VS Code, Postbot,
	// Docker's Gordon (all three carry AI SDKs, found in their bundles).
	{ names: ["Visual Studio Code", "Code"], vendor: "microsoft", feature: "GitHub Copilot Chat", bundleIds: ["com.microsoft.VSCode"], exes: ["Code.exe"], unverified: ["Code.exe"] },
	{ names: ["Postman"], vendor: "postman", feature: "Postbot", bundleIds: ["com.postmanlabs.mac"], exes: ["Postman.exe"], unverified: ["Postman.exe"] },
	{ names: ["Docker Desktop", "Docker"], vendor: "docker", feature: "Ask Gordon", bundleIds: ["com.docker.docker"], exes: ["Docker Desktop.exe"], unverified: ["Docker Desktop.exe"] },
];

/** SHIELD: applications with AI built in, by every name the OS reports them by, with their vendor. */
export const AI_BUILT_IN_APP_NAMES: Record<string, string> = Object.fromEntries(
	AI_BUILT_IN_APPS.flatMap((app) => app.names.map((name) => [name, app.vendor] as const))
);

const squashName = (value: string) => (value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

function identifierIndex<T extends AiDesktopApp>(apps: readonly T[]): Map<string, T> {
	const out = new Map<string, T>();
	for (const app of apps) for (const id of [...(app.bundleIds ?? []), ...(app.exes ?? [])]) out.set(id.toLowerCase(), app);
	return out;
}
const toolIds = identifierIndex(AI_DESKTOP_APPS);
const builtInIds = identifierIndex(AI_BUILT_IN_APPS);
const builtInNames = new Map(AI_BUILT_IN_APPS.flatMap((app) => app.names.map((n) => [squashName(n), app] as const)));

/**
 * SHIELD: what the catalogue says an installed application is, by its
 * identifier (a bundle ID or an executable) or a collector's catalog id
 * ("notion"), or null when the catalogue does not name it.
 */
export function catalogAppClass(input: { identifier?: string; catalogId?: string; name?: string }): { class: AiAppClass; name: string; vendor: string } | null {
	const id = (input.identifier || "").trim().toLowerCase();
	const built = (id && builtInIds.get(id)) || (input.catalogId ? builtInNames.get(squashName(input.catalogId)) : undefined);
	if (built) return { class: "ai_built_in", name: built.names[0], vendor: built.vendor };
	const tool = id ? toolIds.get(id) : undefined;
	if (tool) return { class: "ai_tool", name: tool.names[0], vendor: tool.vendor };
	return null;
}

/** SHIELD: whether a name the OS reports (focused-application time) is an application with AI built in. */
export const isBuiltInAiAppName = (name: string) => Object.prototype.hasOwnProperty.call(AI_BUILT_IN_APP_NAMES, name);

/**
 * AI websites. `chat` services are what the browser extension's AI tool
 * policy covers (AI_WEB_HOSTS, in this order); `metered` ones are developer
 * consoles that bill per token. The collector times all of them in a browser.
 */
export type AiWebService = { name: string; vendor: string; domains: readonly string[]; chat?: boolean; metered?: boolean };

export const AI_WEB_SERVICES: readonly AiWebService[] = [
	{ name: "ChatGPT", vendor: "openai", domains: ["chatgpt.com", "chat.openai.com"], chat: true },
	{ name: "Claude", vendor: "anthropic", domains: ["claude.ai", "claude.com"], chat: true },
	{ name: "Gemini", vendor: "google", domains: ["gemini.google.com", "aistudio.google.com"], chat: true },
	{ name: "Microsoft Copilot", vendor: "microsoft", domains: ["copilot.microsoft.com"], chat: true },
	{ name: "Perplexity", vendor: "perplexity", domains: ["perplexity.ai"], chat: true },
	{ name: "Poe", vendor: "quora", domains: ["poe.com"], chat: true },
	{ name: "DeepSeek", vendor: "deepseek", domains: ["chat.deepseek.com"], chat: true },
	{ name: "Mistral", vendor: "mistral", domains: ["chat.mistral.ai"], chat: true },
	{ name: "Grok", vendor: "xai", domains: ["grok.com"], chat: true },
	{ name: "Meta AI", vendor: "meta", domains: ["meta.ai"], chat: true },
	{ name: "You.com", vendor: "you", domains: ["you.com"], chat: true },
	{ name: "Character.AI", vendor: "character", domains: ["character.ai"], chat: true },
	{ name: "Anthropic Console", vendor: "anthropic", domains: ["console.anthropic.com"], metered: true },
	{ name: "OpenAI Platform", vendor: "openai", domains: ["platform.openai.com"], metered: true },
	{ name: "Google AI Studio", vendor: "google", domains: ["makersuite.google.com"], metered: true },
];

/**
 * Hosts on front ends shared with AI services that carry ordinary traffic: an
 * address one of these resolves to is never attributed to AI. The same list
 * as cli/internal/collector/sharedhosts.
 */
export const SHARED_FRONT_END_HOSTS: readonly string[] = [
	"www.google.com",
	"google.com",
	"accounts.google.com",
	"ogs.google.com",
	"apis.google.com",
	"clients6.google.com",
	"www.googleapis.com",
	"content.googleapis.com",
	"play.google.com",
	"mail.google.com",
	"docs.google.com",
	"drive.google.com",
	"calendar.google.com",
	"meet.google.com",
	"www.gstatic.com",
	"ssl.gstatic.com",
	"fonts.googleapis.com",
	"lh3.googleusercontent.com",
	"android.clients.google.com",
	"clientservices.googleapis.com",
	"update.googleapis.com",
	"safebrowsing.googleapis.com",
	"optimizationguide-pa.googleapis.com",
	"www.youtube.com",
	"www.bing.com",
	"www.microsoft.com",
	"login.microsoftonline.com",
	"github.com",
	"api.github.com",
	"collector.github.com",
	"central.github.com",
	"quora.com",
	"www.quora.com",
];

/** Desktop applications that are AI products, by the name the OS reports. */
export const AI_APPS: Record<string, string> = Object.fromEntries(
	AI_DESKTOP_APPS.flatMap((app) => app.names.map((name) => [name, app.vendor] as const))
);

/** AI web services as the collector names them, where the name alone is not the vendor. */
const SERVICE_VENDORS: Record<string, string> = {
	chatgpt: "openai",
	claude: "anthropic",
	githubcopilot: "github",
	copilot: "microsoft",
	microsoftcopilot: "microsoft",
	gemini: "google",
	googlegemini: "google",
	notebooklm: "google",
	aistudio: "google",
	// SHIELD: the vendors' developer consoles, as the collector names them
	// (cli/internal/collector/activity/sites.go). Unmapped, "OpenAI Platform"
	// became a vendor of its own and was flagged as shadow AI for someone
	// holding an OpenAI seat.
	openaiplatform: "openai",
	anthropicconsole: "anthropic",
	googleaistudio: "google",
	lechat: "mistral",
	grok: "xai",
	// SHIELD: the catalog's chat sites (AI_WEB_SERVICES) whose names are not their vendor.
	metaai: "meta",
	youcom: "you",
	characterai: "character",
	poe: "quora",
	v0: "vercel",
	bolt: "stackblitz",
	lovable: "lovable",
};

/** Aliases a person might type as a subscription's vendor. */
const VENDOR_ALIASES: Record<string, string> = {
	claude: "anthropic",
	claudeai: "anthropic",
	chatgpt: "openai",
	openaichatgpt: "openai",
	githubcopilot: "github",
	copilot: "github",
	microsoft365copilot: "microsoft",
	googlegemini: "google",
	gemini: "google",
	codeiumwindsurf: "codeium",
	windsurf: "codeium",
};

function squash(value: string): string {
	return (value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** One vendor id for whatever a subscription's vendor field says. */
export function normalizeVendor(vendor: string): string {
	const key = squash(vendor);
	return VENDOR_ALIASES[key] ?? key;
}

export function vendorForService(service: string): string {
	const key = squash(service);
	return SERVICE_VENDORS[key] ?? normalizeVendor(service);
}

export function vendorForApp(app: string): string {
	return AI_APPS[app] ?? normalizeVendor(app);
}

/** A tool as the usage table names it ("claude-code", "codex", "cursor"). */
export function vendorForTool(tool: string): string {
	const normalized = (tool || "").toLowerCase();
	if (normalized.includes("claude") || normalized.includes("anthropic")) return "anthropic";
	if (normalized.includes("codex") || normalized.includes("openai") || normalized.includes("chatgpt")) return "openai";
	if (normalized.includes("gemini") || normalized.includes("google")) return "google";
	// SHIELD: GitHub Copilot by explicit GitHub identifiers, including the coding-agent
	// client id "copilot" (Copilot CLI, VS Code agent mode, cloud agent), so it never
	// depends on the bare "copilot" rule below, which Microsoft 365 Copilot also matches.
	if (normalized === "copilot" || normalized.includes("github") || /copilot[-_ ]?cli/.test(normalized)) return "github";
	// SHIELD: Microsoft 365 Copilot is Microsoft's, not GitHub's.
	if (/m365|microsoft[- ]?365/.test(normalized)) return "microsoft";
	if (normalized.includes("copilot")) return "github";
	if (normalized.includes("cursor")) return "cursor";
	if (normalized.includes("windsurf") || normalized.includes("codeium") || normalized.includes("cascade")) return "codeium";
	return normalizeVendor(tool);
}

/** Browsers: their AI traffic is already counted as web services. */
export function isBrowserProcess(process: string): boolean {
	return /chrome|safari|firefox|msedge|microsoft edge|arc|brave|opera|vivaldi|webkit|browser/i.test(
		process || ""
	);
}

/**
 * SHIELD: an environment's own additions to this catalogue, approved from the
 * AI analyst's classification of unknown AI (analyst/classify/overrides.ts).
 * Shadow AI and the AI inventory read them alongside the lists above, and
 * collectors receive them in their policy's AI catalog (device-catalog.ts).
 */
export type CatalogAdditions = {
	/** Desktop applications by the name the OS reports, with their vendor. */
	apps: Record<string, string>;
	/** Website domains (lower case, without www.), with their vendor. */
	domains: Record<string, { vendor: string }>;
	/** SHIELD: applications a reviewer said have AI built in, by the name the OS reports. Never shadow AI on presence. */
	builtInApps?: Record<string, string>;
	/**
	 * SHIELD: installed applications a reviewer classified, by identifier
	 * (bundle ID, executable, desktop-file id; lower case): an AI tool, AI
	 * built in, or not AI.
	 */
	installed?: Record<string, InstalledAppDecision>;
	/** SHIELD: applications a reviewer said are not AI, by the name the OS reports: overrides the catalogue here. */
	notAiApps?: Record<string, true>;
};

/**
 * SHIELD: the class an environment's reviewers gave an application by the name
 * the OS reports, overriding the catalogue; null when they gave none.
 */
export function overriddenAppClass(name: string, additions: CatalogAdditions): AiAppClass | null {
	if (additions.notAiApps?.[name]) return "not_ai";
	if (Object.prototype.hasOwnProperty.call(additions.apps, name)) return "ai_tool";
	if (Object.prototype.hasOwnProperty.call(additions.builtInApps ?? {}, name)) return "ai_built_in";
	return null;
}

/** SHIELD: a reviewer's classification of one installed application. */
export type InstalledAppDecision = { class: AiAppClass; vendor: string; name: string };

export const NO_ADDITIONS: CatalogAdditions = { apps: {}, domains: {} };
