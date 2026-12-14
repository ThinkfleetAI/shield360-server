// Shapes for "Cost of code": cost by the code that spent it, and the waste
// in it. The server returns numbers and identifiers only; the page words
// them from the messages file.

export type TraceRef = { traceId: string; spanId: string };

/**
 * How the request a call served was found:
 * - route: the trace's root span carried an HTTP route (or URL template).
 * - span: the root span had no route, so its span name stands in.
 * - self: the model call was its own root: nothing above it was traced.
 * - unknown: the call had a parent, but the root span is not in the window.
 */
export type EntryKind = "route" | "span" | "self" | "unknown";

export type CodePath = {
	service: string;
	/** The request that led to the call, e.g. "POST /checkout"; empty when not known. */
	entry: string;
	entryKind: EntryKind;
	/** The model span's name: the operation the code performed. */
	operation: string;
	/** OTel code.function(.name), when the instrumentation reports it. */
	codeFunction: string;
	/** OTel code.file.path / code.filepath, when reported. */
	codeFile: string;
	model: string;
	provider: string;
	calls: number;
	traces: number;
	errors: number;
	toolCalls: number;
	cost: number;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cachedCalls: number;
	inputP05: number;
	inputP50: number;
	outputP90: number;
	callsFirst: number;
	callsSecond: number;
	inputAvgFirst: number;
	inputAvgSecond: number;
	outputAvgFirst: number;
	outputAvgSecond: number;
	costWithVersion: number;
	versions: number;
	/** OTel vcs.repository.url.full of the build, when sent or filled at ingest. */
	repository: string;
	/** The newest vcs.ref.head.revision seen on the path. */
	revision: string;
	/** code.line.number of the costliest call, 0 when not reported. */
	codeLine: number;
	example: TraceRef | null;
};

export type RetryGroupRow = {
	service: string;
	operation: string;
	model: string;
	provider: string;
	groups: number;
	attempts: number;
	failed: number;
	failedCost: number;
	cost: number;
	maxAttempts: number;
	examples: TraceRef[];
};

export type RedundantGroupRow = {
	service: string;
	operation: string;
	model: string;
	provider: string;
	groups: number;
	calls: number;
	extraCalls: number;
	cost: number;
	wastedCost: number;
	contentMatchedGroups: number;
	examples: TraceRef[];
};

export type DetectorId = "retries" | "redundant_calls" | "no_prompt_cache" | "prompt_bloat" | "oversized_model";

export type Confidence = "high" | "medium" | "low";

/**
 * One piece of waste, on one code path. `metrics` carries the detector's
 * evidence as numbers and names (which the page words per detector);
 * `monthlyLow`/`monthlyHigh` is the estimated saving, the low end what is
 * near certain and the high end what is possible.
 */
export type WasteFinding = {
	id: string;
	detector: DetectorId;
	service: string;
	operation: string;
	model: string;
	provider: string;
	entry: string;
	/** Money the window's data says was wasted. */
	windowWaste: number;
	monthlyLow: number;
	monthlyHigh: number;
	confidence: Confidence;
	/** How the price behind the estimate was found. */
	priceBasis: "recorded" | "exact" | "family" | "blended";
	metrics: Record<string, number | string>;
	examples: TraceRef[];
};

export type CostOfCodeTotals = {
	cost: number;
	calls: number;
	pricedCalls: number;
	services: number;
	/** Shares of cost, 0..1, or null when there is no cost to share. */
	coverage: {
		/** Calls whose request (an HTTP route or a root span) is known. */
		entry: number | null;
		/** Calls whose request is an HTTP route. */
		route: number | null;
		/** Calls carrying code.function / code.file.path. */
		code: number | null;
		/** Calls carrying service.version or a VCS revision. */
		version: number | null;
		/** Calls carrying vcs.ref.head.revision (a commit). */
		revision: number | null;
		/** Calls carrying vcs.repository.url.full. */
		repository: number | null;
		/** Calls carrying code.file.path. */
		file: number | null;
	};
};

/** One build of one service: what it spent and how many requests it served. */
export type VersionRow = {
	service: string;
	/** service.version, else the VCS revision. */
	version: string;
	revision: string;
	repository: string;
	refName: string;
	calls: number;
	/** Distinct traces: the requests the calls served. */
	requests: number;
	cost: number;
	inputTokens: number;
	outputTokens: number;
	errors: number;
	firstSeen: string;
	lastSeen: string;
	example: TraceRef | null;
};

export type VersionStats = VersionRow & {
	costPerRequest: number;
	tokensPerRequest: number;
	callsPerRequest: number;
};

/** A commit in a release, from the AI-code ledger's per-commit attestation. */
export type ReleaseCommit = {
	sha: string;
	committedAt: string;
	addedLines: number;
	agentLines: number;
	agentShare: number | null;
	url: string;
};

/**
 * Why a release could or could not be tied to its commits:
 * - attributed: both builds' commits are in a project repository's ledger.
 * - no_revision: one of the builds carries no vcs.ref.head.revision.
 * - repository_not_in_project: the build names a repository this project has
 *   no scanner connector for.
 * - commits_not_walked: the repository is connected, but the ledger has not
 *   walked one of the two commits (yet, or it is outside the walked branch).
 * - no_access: the caller cannot read AI-code data.
 */
export type ReleaseStatus = "attributed" | "no_revision" | "repository_not_in_project" | "commits_not_walked" | "no_access";

export type ReleaseAttribution = {
	status: ReleaseStatus;
	repoKey: string;
	fromRevision: string;
	toRevision: string;
	commits: ReleaseCommit[];
	/** More commits exist in the range than are listed. */
	truncated: boolean;
	addedLines: number;
	agentLines: number;
	agentShare: number | null;
};

/** The latest build of a service against the one before it. */
export type VersionComparison = {
	service: string;
	latest: VersionStats;
	previous: VersionStats | null;
	/** Both builds served enough requests for the per-request figures to mean something. */
	enoughTraffic: boolean;
	/** Changes, latest minus previous; null without a previous build. */
	delta: {
		costPerRequest: number;
		costPerRequestPct: number | null;
		tokensPerRequest: number;
		tokensPerRequestPct: number | null;
		callsPerRequest: number;
		callsPerRequestPct: number | null;
		/** The per-request change at the latest build's request rate, over 30 days. */
		monthlyCost: number;
	} | null;
	release: ReleaseAttribution | null;
};

export type AuthorshipBucket = "agent" | "mixed" | "human" | "unknown";

export type AuthorshipBucketStats = {
	bucket: AuthorshipBucket;
	paths: number;
	calls: number;
	/** Summed per path, so an upper bound when a request spans paths. */
	requests: number;
	cost: number;
	costPerCall: number;
};

/**
 * Cost split by who wrote the file that made the call. The share is file
 * level: agent-fingerprinted lines over all fingerprinted lines added to the
 * file in the commits the ledger walked. It is not the authorship of the
 * calling line or function.
 */
export type AuthorshipReport = {
	/** unavailable: the ledger could not be read; the rest of the report stands. */
	status: "available" | "no_access" | "no_repositories" | "no_file_paths" | "no_matches" | "unavailable";
	buckets: AuthorshipBucketStats[];
	matchedFiles: number;
	/** Files on code paths that matched no ledger file, or more than one. */
	unmatchedFiles: number;
	/** Thresholds behind the buckets, as shares 0..1. */
	agentAtLeast: number;
	humanAtMost: number;
	files: Array<{ file: string; repoKey: string; repoPath: string; addedLines: number; agentLines: number; agentShare: number; bucket: AuthorshipBucket; cost: number }>;
};

export type CostOfCodeReport = {
	window: { start: string; end: string; days: number; clamped: boolean };
	currency: string;
	totals: CostOfCodeTotals;
	paths: CodePath[];
	/** More code paths exist than were returned. */
	truncated: boolean;
	findings: WasteFinding[];
	savings: { monthlyLow: number; monthlyHigh: number };
	/** Whether the project has a price table to estimate with. */
	pricesAvailable: boolean;
	/** Cost by build, newest first within a service. */
	versions: VersionRow[];
	/** Latest build against the previous one, per service. */
	comparisons: VersionComparison[];
	authorship: AuthorshipReport;
};
