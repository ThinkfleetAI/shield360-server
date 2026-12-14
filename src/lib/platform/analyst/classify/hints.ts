import { isBuiltInAiAppName, normalizeVendor } from "@/lib/platform/collector/ai-catalog";
import type { AiCategory, CatalogKind, FindingConfidence } from "../types";

// The classification's deterministic half: what a name alone says. A hint
// that only an AI product would carry decides it; a name with no hint at all
// is ambiguous, and only those go to the model. Nothing here sees more than
// the name and the counts the reads aggregated (the API-path count is worked
// out in ClickHouse; the paths never leave it).

export type Candidate = {
	kind: CatalogKind;
	/** The domain, application or MCP server. */
	name: string;
	/** Visits (domains), seconds in focus (apps) or tool calls (MCP servers). */
	activity: number;
	people: number;
	machines: number;
	firstSeen: string;
	/** Domains only: visits to paths shaped like a model API's. */
	apiPaths: number;
	/** SHIELD: installed apps — the app's own name (`name` is its identifier). */
	displayName?: string;
	/** SHIELD: installed apps — the AI signatures found inside it. */
	signatures?: string[];
};

export type HintVerdict = {
	/** SHIELD: ai_built_in — a catalogued application with AI built in: known, so neither suggested nor screened. */
	verdict: "ai" | "not_ai" | "ambiguous" | "ai_built_in";
	vendor: string;
	category: AiCategory;
	confidence: FindingConfidence;
	hints: string[];
};

/** Names only AI products carry. */
const VENDOR_NAMES = [
	"openai",
	"anthropic",
	"claude",
	"chatgpt",
	"huggingface",
	"mistralai",
	"cohere",
	"perplexity",
	"midjourney",
	"groq",
	"deepseek",
	"ollama",
	"langchain",
	"llamaindex",
	"elevenlabs",
	"runwayml",
	"writesonic",
	"characterai",
	"openrouter",
	"stabilityai",
	"tabnine",
	"codeium",
	"copilot",
];

/** Words a name is split into that point at AI, but less surely. */
const AI_WORDS = new Set(["ai", "gpt", "llm", "llms", "genai", "chatbot", "copilot", "aiassistant", "gpts", "ml"]);

/**
 * Applications so common that a first sighting is not a question, and that
 * carry no AI of their own. SHIELD: applications with AI built in (Notion,
 * Slack, Zoom, Figma, the Microsoft 365 apps, Chrome, Edge, Arc, VS Code…)
 * are not here: they are in the AI catalogue as AI_BUILT_IN_APPS, so they are
 * never candidates, and never called "not AI" either.
 */
export const ORDINARY_APPS = new Set(
	[
		"Finder",
		"Terminal",
		"iTerm2",
		"Safari",
		"Firefox",
		"Brave Browser",
		"Mail",
		"Calendar",
		"Notes",
		"Reminders",
		"Messages",
		"FaceTime",
		"Photos",
		"Music",
		"Spotify",
		"Preview",
		"System Settings",
		"System Preferences",
		"Activity Monitor",
		"App Store",
		"OneDrive",
		"Xcode",
		"IntelliJ IDEA",
		"PyCharm",
		"WebStorm",
		"1Password",
		"Discord",
		"WhatsApp",
		"Telegram",
		"Signal",
		"TablePlus",
		"Sublime Text",
		"Explorer",
		"explorer.exe",
		"Windows Explorer",
		"Settings",
		"Task Manager",
		"Notepad",
		"loginwindow",
		"Dock",
		"SystemUIServer",
		"ScreenSaverEngine",
	].map((name) => name.toLowerCase())
);

const CATEGORY_WORDS: [AiCategory, RegExp][] = [
	["coding", /(code|coder|coding|copilot|cursor|codeium|tabnine|cody|replit|windsurf|devin|dev)/],
	["image", /(image|img|diffusion|midjourney|dall|leonardo|ideogram|stability|photo|art)/],
	["audio", /(voice|speech|audio|tts|eleven|whisper|music|suno|podcast)/],
	["video", /(video|runway|pika|synthesia|heygen|sora)/],
	["chat", /(chat|gpt|assistant|bot|claude|gemini|perplexity|poe|grok)/],
];

/** The words in a name: "my-ai.example.com" is my, ai, example, com; "LM Studio" is lm, studio. */
export function wordsOf(name: string): string[] {
	return (name || "")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
}

/** The label a domain is registered under: "chat.example.co.uk" is "example". */
export function registrableLabel(domain: string): string {
	const parts = domain.split(".").filter(Boolean);
	if (parts.length < 2) return parts[0] || "";
	const second = parts[parts.length - 2];
	// A country's second level ("co.uk", "com.au") is not the name.
	if (parts.length >= 3 && second.length <= 3 && parts[parts.length - 1].length === 2) return parts[parts.length - 3];
	return second;
}

/** The domain a name is registered under: "chat.example.co.uk" is "example.co.uk". */
export function registrableDomain(domain: string): string {
	const parts = (domain || "").toLowerCase().split(".").filter(Boolean);
	if (parts.length < 2) return parts[0] || "";
	const second = parts[parts.length - 2];
	const keep = parts.length >= 3 && second.length <= 3 && parts[parts.length - 1].length === 2 ? 3 : 2;
	return parts.slice(-keep).join(".");
}

/** SHIELD: reverse-DNS prefixes of a bundle ID: com.figma.Desktop is Figma's. */
const REVERSE_DNS = new Set(["com", "org", "net", "io", "ai", "dev", "app", "co", "us", "me", "md", "so", "id"]);

export function vendorOf(candidate: Pick<Candidate, "kind" | "name" | "displayName">): string {
	if (candidate.kind === "domain") return normalizeVendor(registrableLabel(candidate.name));
	if (candidate.kind === "installed_app") {
		const parts = candidate.name.toLowerCase().split(".");
		if (parts.length >= 3 && REVERSE_DNS.has(parts[0])) return normalizeVendor(parts[1]);
		return normalizeVendor(wordsOf(candidate.displayName || candidate.name)[0] || candidate.name);
	}
	return normalizeVendor(wordsOf(candidate.name)[0] || candidate.name);
}

function categoryOf(candidate: Candidate, hints: string[]): AiCategory {
	if (candidate.kind === "mcp_server") return "agent_tool";
	if (hints.includes("api_path") || (candidate.kind === "domain" && /^api\./.test(candidate.name))) return "api";
	const name = (candidate.kind === "installed_app" ? candidate.displayName || candidate.name : candidate.name).toLowerCase();
	for (const [category, pattern] of CATEGORY_WORDS) if (pattern.test(name)) return category;
	return "other";
}

/** What the name alone says. */
export function classifyByHints(candidate: Candidate): HintVerdict {
	const vendor = vendorOf(candidate);
	if (candidate.kind === "mcp_server") {
		// An MCP server is a tool for an AI agent by definition; what is new is which one.
		return { verdict: "ai", vendor, category: "agent_tool", confidence: "high", hints: ["mcp_server"] };
	}
	// SHIELD: the catalogue's applications with AI built in are AI, of their own class: never "not AI".
	if (candidate.kind === "app" && isBuiltInAiAppName(candidate.name.trim())) {
		return { verdict: "ai_built_in", vendor, category: "other", confidence: "high", hints: ["ai_built_in"] };
	}
	const installed = candidate.kind === "installed_app";
	// SHIELD: an installed app the collector found AI libraries, SDKs or
	// models inside has AI built in, whatever its name says.
	const bundled = installed && !!candidate.signatures?.length;
	const appName = installed ? candidate.displayName || "" : candidate.name;
	if ((candidate.kind === "app" || installed) && !bundled && ORDINARY_APPS.has(appName.trim().toLowerCase())) {
		return { verdict: "not_ai", vendor, category: "other", confidence: "high", hints: ["ordinary_app"] };
	}
	const hints: string[] = [];
	if (bundled) hints.push("bundled_ai");
	// An installed app is judged by its own name and its identifier, whose
	// reverse-DNS part names the company (com.nousresearch.hermes). A leading
	// "ai." is a .ai domain reversed: not AI by that alone.
	const identifier = installed ? candidate.name.toLowerCase() : "";
	const judged = installed ? `${candidate.displayName || ""} ${identifier.replace(/^ai\./, "")}` : candidate.name;
	const squashed = judged.toLowerCase().replace(/[^a-z0-9]/g, "");
	if (VENDOR_NAMES.some((v) => squashed.includes(v))) hints.push("ai_vendor_name");
	if (candidate.apiPaths > 0) hints.push("api_path");
	if ((candidate.kind === "domain" && candidate.name.endsWith(".ai")) || identifier.startsWith("ai.")) hints.push("ai_tld");
	const words = wordsOf(candidate.kind === "domain" ? candidate.name.replace(/\.ai$/, "") : judged);
	if (words.some((w) => AI_WORDS.has(w))) hints.push("ai_keyword");
	const strong = hints.includes("ai_vendor_name") || hints.includes("api_path") || hints.includes("bundled_ai");
	if (!hints.length) return { verdict: "ambiguous", vendor, category: categoryOf(candidate, hints), confidence: "low", hints };
	// A .ai domain is not AI by that alone: plenty of companies register one.
	// With nothing else to go on, the model decides (classifyCandidates).
	if (hints.length === 1 && hints[0] === "ai_tld") return { verdict: "ambiguous", vendor, category: categoryOf(candidate, hints), confidence: "low", hints };
	const confidence: FindingConfidence = strong || hints.length >= 2 ? "high" : "medium";
	return { verdict: "ai", vendor, category: categoryOf(candidate, hints), confidence, hints: Array.from(new Set(hints)) };
}
