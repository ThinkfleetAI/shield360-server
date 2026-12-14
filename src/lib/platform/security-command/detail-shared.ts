import { TACTICS, type TacticId } from "@/lib/platform/analyst/case-investigation/attack-story/mitre";
import { isSccWindow, SCC_API, type SccWindow } from "@/lib/platform/security-command/shared";

// SHIELD: Security command center — the drill-downs behind question 4, "Is
// anything malicious?". Client-safe: what the one detail route
// (/api/security/command-center/detail) takes and answers.
//
//   tactic     a MITRE ATT&CK tactic bar: the Edge and RASP events behind it in
//              the command center's window, grouped by client (the campaign)
//   attack     an attack chip (sqli, deception, ...): the same, for one attack
//   severity   a severity chip: the open detections of that severity, newest
//              first, a page at a time
//   finding    one detection: what happened, its MITRE tactic, its timeline,
//              the evidence (labels and rule names, never a request value or
//              a body), the AI investigation, the related case and actions
//
// Every read is bounded (the window, a LIMIT, a page) and cached briefly per
// environment; the server decides what the caller may see. A masked client is
// its network, never its address.

export const SCC_DETAIL_API = `${SCC_API}/detail`;

export const SCC_DETAIL_KINDS = ["tactic", "attack", "severity", "finding"] as const;
export type SccDetailKind = (typeof SCC_DETAIL_KINDS)[number];

export const SCC_DETAIL_SEVERITIES = ["critical", "warning", "info"] as const;
export type SccDetailSeverity = (typeof SCC_DETAIL_SEVERITIES)[number];

export const SCC_DETAIL_LIMITS = {
	/** Clients (campaigns) per page of a tactic or attack. */
	groups: 20,
	/** Pages a tactic or attack can be read to. */
	maxPage: 19,
	/** Breakdown rows (app, route, rule, decision) read for one page of clients. */
	rows: 300,
	/** Breakdown rows shown under one client. */
	rowsPerGroup: 12,
	/** RASP rows (app, attack, route, rule, decision) read for a tactic or attack. */
	rasp: 200,
	/** Detections per page of a severity. */
	findings: 20,
	/** Evidence rows of one detection, per source. */
	evidence: 10,
	/** Clients behind one detection. */
	sources: 10,
	/** Buckets in one detection's timeline. */
	timeline: 48,
	/** How far one detection's evidence is read: from an hour before it fired, at most this long. */
	detailWindowMs: 86_400_000,
} as const;

export const SCC_ATTACK_DECISIONS = ["blocked", "challenged", "allowed"] as const;
export type SccAttackDecision = (typeof SCC_ATTACK_DECISIONS)[number];

/** What a panel shows; opened by an element of question 4. */
export type SccDetailTarget =
	| { kind: "tactic"; tactic: TacticId }
	| { kind: "attack"; attack: string }
	| { kind: "severity"; severity: SccDetailSeverity }
	| { kind: "finding"; id: string; title: string };

export type SccDetailQuery =
	| { kind: "tactic"; tactic: TacticId; window: SccWindow; page: number }
	| { kind: "attack"; attack: string; window: SccWindow; page: number }
	| { kind: "severity"; severity: SccDetailSeverity; cursor: string | null }
	| { kind: "finding"; id: string };

const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** An attack name as Edge and RASP report it: sqli, sql_injection, deception. */
const ATTACK = /^[A-Za-z0-9_.:-]{1,64}$/;

export const isTacticId = (v: unknown): v is TacticId => typeof v === "string" && Object.prototype.hasOwnProperty.call(TACTICS, v);
export const isDetailSeverity = (v: unknown): v is SccDetailSeverity => typeof v === "string" && (SCC_DETAIL_SEVERITIES as readonly string[]).includes(v);

/** The detail route's query, every field checked; `field` names the first one refused. */
export function parseSccDetail(params: URLSearchParams): SccDetailQuery | { field: string } {
	const kind = params.get("kind");
	if (kind === "severity") {
		const severity = params.get("severity");
		if (!isDetailSeverity(severity)) return { field: "severity" };
		const cursor = params.get("cursor");
		if (cursor !== null && cursor !== "" && !ID.test(cursor)) return { field: "cursor" };
		return { kind, severity, cursor: cursor || null };
	}
	if (kind === "finding") {
		const id = params.get("id");
		if (!id || !ID.test(id)) return { field: "id" };
		return { kind, id };
	}
	if (kind !== "tactic" && kind !== "attack") return { field: "kind" };
	const window = params.get("window") ?? "1h";
	if (!isSccWindow(window)) return { field: "window" };
	const rawPage = params.get("page") ?? "0";
	const page = /^\d{1,3}$/.test(rawPage) ? Number(rawPage) : NaN;
	if (!Number.isInteger(page) || page < 0 || page > SCC_DETAIL_LIMITS.maxPage) return { field: "page" };
	if (kind === "tactic") {
		const tactic = params.get("tactic");
		if (!isTacticId(tactic)) return { field: "tactic" };
		return { kind, tactic, window, page };
	}
	const attack = (params.get("attack") ?? "").trim();
	if (!ATTACK.test(attack)) return { field: "attack" };
	return { kind, attack, window, page };
}

/** The request for one panel. */
export function sccDetailUrl(target: SccDetailTarget, window: SccWindow, page: { page?: number; cursor?: string | null } = {}): string {
	const q = new URLSearchParams({ kind: target.kind });
	if (target.kind === "tactic") q.set("tactic", target.tactic);
	if (target.kind === "attack") q.set("attack", target.attack);
	if (target.kind === "tactic" || target.kind === "attack") {
		q.set("window", window);
		q.set("page", String(page.page ?? 0));
	}
	if (target.kind === "severity") {
		q.set("severity", target.severity);
		if (page.cursor) q.set("cursor", page.cursor);
	}
	if (target.kind === "finding") q.set("id", target.id);
	return `${SCC_DETAIL_API}?${q.toString()}`;
}

/** MITRE's own page about a tactic. */
export const mitreTacticUrl = (tactic: TacticId) => `https://attack.mitre.org/tactics/${tactic}/`;

// ------------------------------------------------------------------ answers

export type SccActive = { id: string; outcome: "blocked" | "challenged"; expiresAt: string | null };

/** One breakdown line under a client: where, which Edge rule, and how Edge answered. */
export type SccAttackRow = { app: string; route: string; rule: string; ruleIds: string[]; decision: SccAttackDecision; events: number; last: string | null };

/** One client (the campaign) behind a tactic or attack: masked to its network unless the caller may block it. */
export type SccAttackGroup = {
	client: string;
	masked: boolean;
	kind: string;
	events: number;
	blocked: number;
	challenged: number;
	allowed: number;
	apps: string[];
	routes: string[];
	rules: string[];
	first: string | null;
	last: string | null;
	active: SccActive | null;
	rows: SccAttackRow[];
};

/** RASP attacks inside one app: no client. */
export type SccRaspAttackGroup = {
	app: string;
	events: number;
	blocked: number;
	allowed: number;
	first: string | null;
	last: string | null;
	rows: { attack: string; route: string; rule: string; decision: SccAttackDecision; events: number; last: string | null }[];
};

export type SccAttackDetail = {
	kind: "tactic" | "attack";
	tactic: TacticId | null;
	attack: string | null;
	window: SccWindow;
	from: string;
	to: string;
	page: number;
	hasMore: boolean;
	groups: SccAttackGroup[];
	/** RASP is read on the first page only. */
	rasp: SccRaspAttackGroup[];
	failed: { edge: boolean; rasp: boolean };
	can: { act: boolean; cases: boolean; clientIps: boolean };
};

export type SccDetectionRow = {
	id: string;
	title: string;
	kind: string;
	severity: SccDetailSeverity;
	status: string;
	app: string | null;
	rule: string | null;
	first: string | null;
	last: string | null;
	count: number | null;
	createdAt: string;
};

export type SccDetectionList = { severity: SccDetailSeverity; total: number; rows: SccDetectionRow[]; nextCursor: string | null };

export type SccEvidenceRow =
	| {
			source: "edge";
			at: string | null;
			client: string | null;
			app: string;
			route: string;
			method: string;
			status: number;
			rule: string;
			ruleIds: string[];
			attacks: string[];
			/** The inputs that matched, by name only (ARGS:id), never their values. */
			targets: string[];
			decision: SccAttackDecision;
	  }
	| { source: "rasp"; at: string | null; app: string; route: string; method: string; rule: string; attack: string; sink: string; decision: SccAttackDecision; events: number }
	| { source: "guard"; at: string | null; action: string; kinds: string[]; via: string; tool: string; client: string };

export type SccFindingSource = { client: string; masked: boolean; kind: string; events: number; last: string | null; active: SccActive | null };

export type SccFindingDetail = {
	finding: {
		id: string;
		title: string;
		summary: string;
		kind: string;
		severity: SccDetailSeverity;
		confidence: string;
		status: string;
		feedback: string | null;
		createdAt: string;
		/** The AI analyst wrote it (an investigation of the alert). */
		investigated: boolean;
	};
	alert: { id: string; kind: string; app: string; route: string; attack: string; rule: string; decision: string; firstSeen: string; lastSeen: string; attempts: number } | null;
	tactic: { id: TacticId; name: string } | null;
	/** Who it is about, by alias only: the sealed subject stays sealed. */
	subjects: { alias: string; type: string }[];
	sources: SccFindingSource[];
	timeline: { at: string; blocked: number; allowed: number }[];
	evidence: SccEvidenceRow[];
	from: string | null;
	to: string | null;
	relatedCase: { id: string; title: string; status: string; severity: string } | null;
	failed: boolean;
	can: { triage: boolean; act: boolean; cases: boolean; investigate: boolean; clientIps: boolean };
};

export type SccDetailAnswer = SccAttackDetail | SccDetectionList | SccFindingDetail;
