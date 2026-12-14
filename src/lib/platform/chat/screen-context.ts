// What Rex can see of the screen the person asked from.
//
// Rex used to be summoned from every page and told nothing about any of them:
// the floating button navigated to /chat and the question arrived with no
// route, no selected trace, no time range. "Why is this session so expensive?"
// had no "this". The screen travels with the message now — the path and its
// query string, nothing more — and this module turns that into something the
// model can act on: which page it is, which ids are in play, which tool answers
// questions about it.
//
// Pure on purpose: the client imports `screenLabel` for the chip it shows, so
// nothing here may touch the server.

export type ScreenContext = {
	/** The pathname, e.g. "/agents/edf4a311fbd09793". */
	path: string;
	/** The query string, decoded, e.g. { tab: "sessions", selected: "b0c9…" }. */
	query: Record<string, string>;
};

const MAX_PATH = 512;
const MAX_VALUE = 512;
const MAX_KEYS = 40;
const KEY = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * Validate what a client sent as its screen. Anything that is not a plain
 * in-app location is dropped rather than repaired: the model never sees a
 * value the client did not put in a URL bar.
 */
export function parseScreenContext(input: unknown): ScreenContext | null {
	if (!input || typeof input !== "object") return null;
	const { path, query } = input as { path?: unknown; query?: unknown };
	if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return null;
	if (path.length > MAX_PATH || /[\s<>"'`]/.test(path)) return null;

	const out: Record<string, string> = {};
	if (query && typeof query === "object" && !Array.isArray(query)) {
		for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
			if (Object.keys(out).length >= MAX_KEYS) break;
			if (!KEY.test(key) || typeof value !== "string" || !value) continue;
			out[key] = value.slice(0, MAX_VALUE);
		}
	}
	return { path, query: out };
}

/** The screen as a URL, for a client to carry it in one parameter. */
export function screenToLocation(screen: ScreenContext): string {
	const params = new URLSearchParams(screen.query).toString();
	return params ? `${screen.path}?${params}` : screen.path;
}

/** A URL (path + query, as the browser shows it) back into a screen. */
export function screenFromLocation(location: string): ScreenContext | null {
	if (typeof location !== "string" || !location.startsWith("/")) return null;
	const [path, search = ""] = location.split("?", 2);
	const query: Record<string, string> = {};
	new URLSearchParams(search).forEach((value, key) => {
		query[key] = value;
	});
	return parseScreenContext({ path, query });
}

type Screen = {
	/** How a person would name the page. */
	title: string;
	/** What the page shows and where its data lives. */
	shows: string;
	/** Which tools or tables answer questions about it. */
	answerWith: string;
};

/** Pages by their first path segment. */
const SCREENS: Record<string, Screen> = {
	home: {
		title: "Home",
		shows: "the overview: spend, activity and findings across the project.",
		answerWith: "get_spend_report for money questions; query_telemetry for what is happening now.",
	},
	telemetry: {
		title: "Telemetry",
		shows: "traces, logs and metrics from the project's connectors; the `tab` parameter says which signal, `selected` a span, `traceId` a trace.",
		answerWith: "query_telemetry for the signal shown; analyze_trace for a selected span or trace.",
	},
	requests: {
		title: "Requests",
		shows: "LLM requests as traces: model, tokens, cost, latency per call.",
		answerWith: "query_telemetry with signal traces, or SQL over otel_traces for aggregates.",
	},
	exceptions: {
		title: "Exceptions",
		shows: "spans with errors and exception events.",
		answerWith: "SQL over otel_traces filtered on StatusCode = 'Error' or Events.Name = 'exception'.",
	},
	agents: {
		title: "Agents",
		shows: "AI agents and coding agents (when `from=coding`): sessions, users, tools, tokens and API-equivalent cost. `selected` is a span id, `traceId` the session's trace, `services` the agent, and the path segment after /agents/ is the agent id.",
		answerWith: "get_coding_session for the session shown (pass trace_id); analyze_trace with scope \"span\" for the selected span or \"trace\" for the whole session; get_spend_report grouped by user or tool for cost across people.",
	},
	"coding-agents": {
		title: "Coding agents",
		shows: "coding-agent sessions and users: Claude Code, Cursor, Codex and others, with lines changed, acceptance and cost.",
		answerWith: "get_coding_session for one session; get_spend_report by user or tool for cost.",
	},
	costs: {
		title: "Costs",
		shows: "spend: API-equivalent value versus what was charged, coverage by subscription seats, breakdowns by person, machine, model, tool, project and department, unpriced models and untracked users.",
		answerWith: "get_spend_report with the dimension the person is looking at; list_custom_models for prices.",
	},
	visibility: {
		title: "Visibility",
		shows: "enrolled machines, their AI tool usage, shadow AI and install keys.",
		answerWith: "get_spend_report by machine; SQL over the shield360_collector_* tables.",
	},
	compliance: {
		title: "Compliance",
		shows: "guard events, legal holds and evidence for what was stopped before reaching a model.",
		answerWith: "SQL over shield360_guard_events and shield360_legal_hold_records.",
	},
	scanner: {
		title: "Scanner",
		shows: "repository scan findings and policy for coding agents.",
		answerWith: "get_scanner_findings with the repository URL.",
	},
	"sensitive-data": {
		title: "Sensitive data",
		shows: "findings of secrets and personal data, masked, with fingerprints.",
		answerWith: "SQL over the inspection findings tables; never reveal a matched value.",
	},
	"rule-engine": {
		title: "Rule engine",
		shows: "rules, their conditions and linked contexts, prompts and evaluations.",
		answerWith: "list_rules, get_rule and the rule tools.",
	},
	evaluations: {
		title: "Evaluations",
		shows: "evaluation types and results against traces.",
		answerWith: "SQL over the evaluation tables; analyze_trace for a specific trace.",
	},
	"prompt-hub": { title: "Prompt hub", shows: "versioned prompts.", answerWith: "list_prompts and get_prompt." },
	vault: { title: "Vault", shows: "secrets by key, values never shown.", answerWith: "list_vault_secrets." },
	context: { title: "Contexts", shows: "reusable context documents.", answerWith: "list_contexts." },
	memory: { title: "Memory", shows: "what the memory connector remembers.", answerWith: "list_memories and search_memories." },
	dashboards: { title: "Dashboards", shows: "custom and built-in dashboards.", answerWith: "SQL, then offer to save a widget." },
	dashboard: { title: "Dashboard", shows: "one dashboard's widgets; the path segment is its id.", answerWith: "SQL matching the widget's question." },
	d: { title: "Dashboard", shows: "one dashboard's widgets; the path segment is its id.", answerWith: "SQL matching the widget's question." },
	connectors: { title: "Connectors", shows: "data sources and signal routing per environment.", answerWith: "get_telemetry_routing." },
	"manage-models": { title: "Models", shows: "custom models and their prices.", answerWith: "list_custom_models." },
	settings: { title: "Settings", shows: "project, organization and chat settings.", answerWith: "the relevant list tool; do not change settings." },
	organisation: { title: "Organization", shows: "members, roles and permissions.", answerWith: "answer from what is described; there is no tool for membership." },
	"agent-access": { title: "Agent access", shows: "the MCP gateway: which agents may call which tools.", answerWith: "SQL over shield360_agent_tool_calls." },
	"fleet-hub": { title: "Fleet hub", shows: "the fleet of machines and their collectors.", answerWith: "get_spend_report by machine; SQL over shield360_collector_* tables." },
	"api-keys": { title: "API keys", shows: "SDK keys for sending telemetry.", answerWith: "explain how a key routes telemetry to this project." },
	"getting-started": { title: "Getting started", shows: "onboarding steps.", answerWith: "explain the next step." },
	chat: { title: "Rex", shows: "this conversation.", answerWith: "whatever the question needs." },
};

/** Query parameters that mean the same thing on every page. */
const PARAMS: Record<string, string> = {
	tab: "tab",
	tr: "time range",
	from: "section",
	selected: "selected span id",
	traceId: "trace id",
	services: "service or agent filter",
	serviceName: "service filter",
	user: "user filter",
	host: "machine filter",
	metricType: "metric type",
	id: "id",
	connectorId: "connector id",
	jobId: "job id",
	ts: "timestamp",
	environment: "environment",
};

const IGNORED = new Set(["limit", "offset", "prompt"]);

function segmentsOf(path: string): string[] {
	return path.split("/").filter(Boolean);
}

/** A short name for the chip the client shows: "Agents › edf4a311fbd09793 · sessions". */
export function screenLabel(screen: ScreenContext): string {
	const [first, second] = segmentsOf(screen.path);
	const known = first ? SCREENS[first] : undefined;
	const parts = [known?.title ?? (first || "Home")];
	if (first === "agents" && screen.query.from === "coding") parts[0] = "Coding agents";
	if (second) parts.push(second);
	const detail = [screen.query.tab, screen.query.services, screen.query.tr].filter(Boolean);
	return detail.length ? `${parts.join(" › ")} · ${detail.join(" · ")}` : parts.join(" › ");
}

/** The section appended to the system prompt: what the person is looking at, and how to act on it. */
export function describeScreen(screen: ScreenContext): string {
	const [first, second] = segmentsOf(screen.path);
	const known = first ? SCREENS[first] : undefined;
	const lines: string[] = ["## Current screen", ""];

	if (known) {
		const title = first === "agents" && screen.query.from === "coding" ? "Coding agents" : known.title;
		lines.push(`The person is on **${title}** (${screen.path}), which shows ${known.shows}`);
		lines.push(`Answer questions about it with: ${known.answerWith}`);
	} else {
		lines.push(`The person is on ${screen.path}.`);
	}

	if (second && first !== "chat") {
		const noun = first === "agents" ? "agent id" : first === "dashboard" || first === "d" ? "dashboard id" : "id";
		lines.push(`The page's ${noun} is \`${second}\`.`);
	}

	const shown = Object.entries(screen.query).filter(([key]) => !IGNORED.has(key));
	if (shown.length) {
		lines.push("", "Parameters on the page:");
		for (const [key, value] of shown) {
			lines.push(`- ${PARAMS[key] ?? key}: \`${value}\``);
		}
	}

	lines.push(
		"",
		"When the person says \"this\", \"here\", \"this page\", \"this session\", \"this trace\" or \"this span\", they mean the screen above and its ids. Use those ids directly; do not ask for them. If the question is about something else entirely, ignore the screen."
	);
	return lines.join("\n");
}
