// SHIELD: error tracking — types the Issues view shares with the server. Safe in the browser.

export const ISSUE_STATUSES = ["open", "resolved", "ignored"] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];
export const isIssueStatus = (v: unknown): v is IssueStatus => typeof v === "string" && (ISSUE_STATUSES as readonly string[]).includes(v);

export const ISSUE_SORTS = ["last_seen", "count", "first_seen"] as const;
export type IssueSort = (typeof ISSUE_SORTS)[number];

export type IssueView = {
	id: string;
	title: string;
	source: "span" | "log";
	service: string;
	exceptionType: string;
	message: string;
	culprit: string;
	frames: string[];
	status: IssueStatus;
	count: number;
	firstSeen: string;
	lastSeen: string;
	releases: string[];
	lastTraceId: string | null;
	lastSpanId: string | null;
	resolvedAt: string | null;
	resolvedByEmail: string | null;
	regressedAt: string | null;
};

export type IssueListView = { items: IssueView[]; counts: Record<IssueStatus, number>; canManage: boolean };
