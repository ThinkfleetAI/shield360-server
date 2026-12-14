// SHIELD: Investigate an issue — the shapes the routes answer and the page
// reads. Pure and client-safe.

export const ISSUE_LIMITS = {
	/** Longest question a person may ask. */
	questionChars: 2_000,
	/** Apps one investigation looks at. */
	apps: 5,
	/** The longest window a person may choose, and the default when the question names none. */
	maxWindowMs: 7 * 86_400_000,
	defaultWindowMs: 2 * 3_600_000,
	/** Model steps, tool calls and ClickHouse reads per turn: prod ClickHouse is small. */
	maxSteps: 8,
	maxToolCalls: 12,
	maxReads: 30,
	/** Follow-up turns per thread. */
	maxTurns: 10,
	/** Progress lines kept per turn. */
	maxProgress: 40,
	/** Threads the list shows. */
	listLimit: 50,
} as const;

export const ISSUE_TURN_STATUSES = ["pending", "running", "done", "skipped", "failed"] as const;
export type IssueTurnStatus = (typeof ISSUE_TURN_STATUSES)[number];

export const ISSUE_FOCUSES = ["performance", "errors", "security", "cost", "infrastructure"] as const;
export type IssueFocus = (typeof ISSUE_FOCUSES)[number];

/** Where a finding came from: each tool reads one of these. */
export const ISSUE_SOURCES = [
	"traces",
	"logs",
	"server_logs",
	"cloudwatch_logs",
	"metrics",
	"changes",
	"errors",
	"kubernetes",
	"security",
	"alerts",
	"cost",
] as const;
export type IssueSource = (typeof ISSUE_SOURCES)[number];

export const SOURCE_STATES = ["read", "empty", "not_connected", "denied", "failed"] as const;
export type SourceState = (typeof SOURCE_STATES)[number];

export const ISSUE_WORKSPACES = ["engineering", "security"] as const;
export type IssueWorkspace = (typeof ISSUE_WORKSPACES)[number];

export type IssueScope = {
	apps: string[];
	/** ISO times. */
	from: string;
	to: string;
	focus: IssueFocus[];
};

/** What the planner guessed from the question, and why, for the person to adjust. */
export type IssuePlan = IssueScope & {
	/** How the window was read: a phrase from the question, or "default". */
	windowFrom: string;
	/** Apps the environment has, to choose from. */
	knownApps: string[];
	/** Words of the question that look like an app name but match none. */
	unmatched: string[];
};

export type ProgressState = "running" | "done" | "empty" | "denied" | "failed" | "cached";
export type ProgressLine = { at: string; tool: string; source: IssueSource | null; state: ProgressState; text: string };

export type EvidenceItem = {
	id: string;
	source: IssueSource;
	tool: string;
	/** Plain words: what was read. */
	label: string;
	/** The query, as a person reads it: what, which app, which window. */
	query: string;
	/** A page that shows it, in Engineering's form; the page maps it into its own workspace. */
	href: string | null;
	/** SHIELD: drill-down — the same records in the logs or traces explorer, for a workspace that has no copy of `href`'s page (Security). */
	alt?: string | null;
	count: number | null;
};

export type SourceCoverage = { source: IssueSource; state: SourceState };

export type IssueTurnView = {
	id: string;
	question: string;
	status: IssueTurnStatus;
	reason: string | null;
	progress: ProgressLine[];
	answer: string | null;
	confidence: "high" | "medium" | "low" | null;
	evidence: EvidenceItem[];
	sources: SourceCoverage[];
	createdAt: string;
	finishedAt: string | null;
};

export type IssueThreadView = {
	id: string;
	title: string;
	workspace: IssueWorkspace | null;
	scope: IssueScope;
	shared: boolean;
	mine: boolean;
	createdAt: string;
	turns: IssueTurnView[];
	/** The caller may ask a follow-up or share it. */
	canAsk: boolean;
};

export type IssueThreadSummary = {
	id: string;
	title: string;
	shared: boolean;
	mine: boolean;
	createdAt: string;
	status: IssueTurnStatus;
};

export const isIssueWorkspace = (v: unknown): v is IssueWorkspace => typeof v === "string" && (ISSUE_WORKSPACES as readonly string[]).includes(v);
export const isIssueFocus = (v: unknown): v is IssueFocus => typeof v === "string" && (ISSUE_FOCUSES as readonly string[]).includes(v);
export const isIssueSource = (v: unknown): v is IssueSource => typeof v === "string" && (ISSUE_SOURCES as readonly string[]).includes(v);
export const isIssueId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);

/** Whether a turn is still working: the page polls while it is. */
export const isTurnActive = (status: IssueTurnStatus) => status === "pending" || status === "running";

/** Citation ids in an answer: [E1], [E12]. */
export const CITATION = /\[(E\d{1,3})\]/g;
