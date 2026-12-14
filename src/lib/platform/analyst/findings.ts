import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { nameVariants, parseSubjects, revealText, type Subject } from "./privacy";
import {
	FINDING_STATUSES,
	isAnalystId,
	isFindingConfidence,
	isFindingFeedback,
	isFindingKind,
	isFindingSeverity,
	isFindingStatus,
	DRIFT_DIMENSIONS,
	DRIFT_SUBJECT_TYPES,
	STORY_FAMILIES,
	STORY_PATTERNS,
	STORY_SUBJECT_TYPES,
	TOOL_CATEGORIES,
	isAiCategory,
	isCatalogKind,
	type CheckEvidence,
	type ClassificationEvidence,
	type CostEstimate,
	type DriftEvidence,
	type StoryEvidence,
	type NarrativeEvidence,
	type PolicySuggestion,
	type SuggestionChange,
	type SuggestionOption,
	type EvidenceRef,
	type FindingFeedback,
	type FindingKind,
	type FindingSeverity,
	type FindingStatus,
	type FindingView,
} from "./types";

// The analyst's findings: one table for every kind (investigations now; the
// auditor, cost, drift and narrative findings later), per database config,
// keyed by a dedupe key per organisation so a retried run updates rather than
// duplicates.
//
// Text is stored as the model wrote it. With pseudonymisation on that is
// aliases ("person-3"); `subjects` maps them back, and the names are put in
// only when a finding is shown to a viewer allowed to see people.

export type FindingRow = NonNullable<Awaited<ReturnType<typeof prisma.analystFinding.findFirst>>>;

const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A name as a whole word: "Ana" in "Ask Ana", not in "Banana". */
const nameRegex = (id: string) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(id)}(?=$|[^\\p{L}\\p{N}])`, "giu");

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((s): s is string => typeof s === "string") : []);

/** A check's part of the evidence, as stored; only the fields a viewer may see survive (not the fingerprint or the raw explanation). */
function parseCheck(raw: unknown): CheckEvidence | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const c = raw as Record<string, unknown>;
	if (typeof c.id !== "string") return undefined;
	return {
		id: c.id,
		remediation: typeof c.remediation === "string" ? c.remediation : "",
		docs: typeof c.docs === "string" && c.docs.startsWith("https://") ? c.docs : null,
		assumptions: strings(c.assumptions),
		autoResolved: c.autoResolved === true,
	};
}

function parseEstimate(raw: unknown): CostEstimate | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const e = raw as Record<string, unknown>;
	const low = Number(e.monthlyLow);
	const high = Number(e.monthlyHigh);
	if (!Number.isFinite(low) || !Number.isFinite(high)) return undefined;
	return { monthlyLow: low, monthlyHigh: high, currency: typeof e.currency === "string" ? e.currency : "USD" };
}

const record = (raw: unknown): Record<string, unknown> | null => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null);
const finite = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const among = <T extends string>(values: readonly T[], value: unknown): value is T => typeof value === "string" && (values as readonly string[]).includes(value);
const isoOrNull = (value: unknown) => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null);
const internalHref = (value: unknown) => typeof value === "string" && value.startsWith("/") && !value.startsWith("//");

/** A story's part of the evidence: only well-formed entries survive a read, and links stay inside the app. */
export function parseStory(raw: unknown): StoryEvidence | undefined {
	const s = record(raw);
	if (!s || !among(STORY_SUBJECT_TYPES, s.subjectType) || !among(STORY_PATTERNS, s.pattern)) return undefined;
	const timeline = (Array.isArray(s.timeline) ? s.timeline : []).flatMap((entry) => {
		const e = record(entry);
		const firstAt = isoOrNull(e?.firstAt);
		const lastAt = isoOrNull(e?.lastAt);
		if (!e || !among(STORY_FAMILIES, e.family) || !firstAt || !lastAt) return [];
		return [{ family: e.family, count: finite(e.count), firstAt, lastAt, destinations: finite(e.destinations), href: internalHref(e.href) ? (e.href as string) : "/alerts" }];
	});
	return {
		subjectType: s.subjectType,
		subjectName: typeof s.subjectName === "string" ? s.subjectName : null,
		score: finite(s.score),
		rawScore: finite(s.rawScore),
		weight: finite(s.weight) || 1,
		floor: finite(s.floor),
		pattern: s.pattern,
		patterns: (Array.isArray(s.patterns) ? s.patterns : []).filter((p): p is StoryEvidence["pattern"] => among(STORY_PATTERNS, p)),
		spanMinutes: finite(s.spanMinutes),
		timeline,
		truncated: finite(s.truncated),
		sourcesUnavailable: strings(s.sourcesUnavailable),
	};
}

/** A drift finding's part of the evidence. */
export function parseDrift(raw: unknown): DriftEvidence | undefined {
	const d = record(raw);
	const week = record(d?.week);
	const start = isoOrNull(week?.start);
	const end = isoOrNull(week?.end);
	if (!d || !among(DRIFT_SUBJECT_TYPES, d.subjectType) || !start || !end) return undefined;
	const dimensions = (Array.isArray(d.dimensions) ? d.dimensions : []).flatMap((entry) => {
		const x = record(entry);
		if (!x || !among(DRIFT_DIMENSIONS, x.key)) return [];
		return [
			{
				key: x.key,
				before: finite(x.before),
				after: finite(x.after),
				change: finite(x.change),
				changed: x.changed === true,
				...(typeof x.added === "number" && Number.isFinite(x.added) ? { added: x.added } : {}),
				...(among(TOOL_CATEGORIES, x.toward) ? { toward: x.toward } : {}),
			},
		];
	});
	return {
		subjectType: d.subjectType,
		subjectName: typeof d.subjectName === "string" ? d.subjectName : null,
		score: finite(d.score),
		threshold: finite(d.threshold),
		baselineWeeks: finite(d.baselineWeeks),
		week: { start, end },
		dimensions,
	};
}

const finiteOrUndefined = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function parseChange(raw: unknown): SuggestionChange | null {
	const c = record(raw);
	if (!c) return null;
	if (c.target === "enforcement") {
		const set = record(c.set);
		if (!set) return null;
		const out: Record<string, string | boolean> = {};
		for (const [key, value] of Object.entries(set)) if (typeof value === "string" || typeof value === "boolean") out[key] = value;
		return Object.keys(out).length ? { target: "enforcement", set: out } : null;
	}
	if (c.target === "approved_models") {
		return { target: "approved_models", addProviders: strings(c.addProviders), addModels: strings(c.addModels), removeProviders: strings(c.removeProviders), removeModels: strings(c.removeModels) };
	}
	if (c.target === "detection_rule" && typeof c.ruleId === "string" && isAnalystId(c.ruleId)) {
		const threshold = finiteOrUndefined(c.threshold);
		const cooldownMinutes = finiteOrUndefined(c.cooldownMinutes);
		return { target: "detection_rule", ruleId: c.ruleId, ...(threshold !== undefined ? { threshold } : {}), ...(cooldownMinutes !== undefined ? { cooldownMinutes } : {}) };
	}
	return null;
}

/** A policy finding's suggestion, as stored: only well-formed options survive. */
export function parseSuggestion(raw: unknown): PolicySuggestion | undefined {
	const s = record(raw);
	if (!s || !Array.isArray(s.options)) return undefined;
	const options: SuggestionOption[] = [];
	for (const item of s.options) {
		const o = record(item);
		const change = o ? parseChange(o.change) : null;
		if (!o || typeof o.id !== "string" || !/^[a-z_]{1,32}$/.test(o.id) || !change) continue;
		const b = record(o.backtest);
		const backtest =
			b && finiteOrUndefined(b.days) !== undefined && finiteOrUndefined(b.before) !== undefined && finiteOrUndefined(b.after) !== undefined
				? { days: b.days as number, before: b.before as number, after: b.after as number }
				: undefined;
		options.push({ id: o.id, change, ...(backtest ? { backtest } : {}) });
	}
	return options.length ? { options } : undefined;
}

function parseClassification(raw: unknown): ClassificationEvidence | undefined {
	const c = record(raw);
	if (!c || !isCatalogKind(c.subjectKind) || typeof c.name !== "string") return undefined;
	return {
		subjectKind: c.subjectKind,
		name: c.name.slice(0, 253),
		likelyAi: c.likelyAi === true,
		vendor: typeof c.vendor === "string" ? c.vendor.slice(0, 64) : "",
		category: isAiCategory(c.category) ? c.category : "other",
		confidence: isFindingConfidence(c.confidence) ? c.confidence : "low",
		hints: strings(c.hints).slice(0, 10),
		source: c.source === "analyst" ? "analyst" : "rules",
		decision: c.decision === "approved" || c.decision === "rejected" || c.decision === "built_in" ? c.decision : null,
		activity: finiteOrUndefined(c.activity) ?? 0,
		people: finiteOrUndefined(c.people) ?? 0,
		machines: finiteOrUndefined(c.machines) ?? 0,
		firstSeen: typeof c.firstSeen === "string" ? c.firstSeen.slice(0, 32) : "",
		// SHIELD: installed apps — the app's own name and the signatures found inside it.
		...(typeof c.displayName === "string" && c.displayName ? { displayName: c.displayName.slice(0, 128) } : {}),
		...(Array.isArray(c.signatures) ? { signatures: strings(c.signatures).slice(0, 32) } : {}),
	};
}

function parseNarrative(raw: unknown): NarrativeEvidence | undefined {
	const n = record(raw);
	const facts = n ? record(n.facts) : null;
	if (!n || typeof n.week !== "string" || !facts) return undefined;
	return { week: n.week, facts: facts as unknown as NarrativeEvidence["facts"], source: n.source === "analyst" ? "analyst" : "template", unavailable: strings(n.unavailable) };
}

export function parseEvidence(raw: unknown): EvidenceRef {
	const e = (raw && typeof raw === "object" ? raw : {}) as Partial<EvidenceRef>;
	const check = parseCheck((e as Record<string, unknown>).check);
	const estimate = parseEstimate((e as Record<string, unknown>).estimate);
	const story = parseStory((e as Record<string, unknown>).story);
	const drift = parseDrift((e as Record<string, unknown>).drift);
	const suggestion = parseSuggestion((e as Record<string, unknown>).suggestion);
	const classification = parseClassification((e as Record<string, unknown>).classification);
	const narrative = parseNarrative((e as Record<string, unknown>).narrative);
	return {
		links: Array.isArray(e.links) ? e.links.filter((l) => typeof l?.href === "string" && l.href.startsWith("/") && !l.href.startsWith("//")) : [],
		counts: Array.isArray(e.counts) ? e.counts.filter((c) => typeof c?.label === "string" && typeof c?.value === "number") : [],
		timeRange: e.timeRange && typeof e.timeRange.start === "string" && typeof e.timeRange.end === "string" ? e.timeRange : null,
		subjects: strings(e.subjects),
		...(check ? { check } : {}),
		...(estimate ? { estimate } : {}),
		...(story ? { story } : {}),
		...(drift ? { drift } : {}),
		...(suggestion ? { suggestion } : {}),
		...(classification ? { classification } : {}),
		...(narrative ? { narrative } : {}),
	};
}

/**
 * A finding as the app shows it. `revealPeople` puts names back for a viewer
 * allowed to see people; anyone else sees the aliases and no names.
 */
export function toFindingView(row: FindingRow, revealPeople: boolean): FindingView {
	const subjects = parseSubjects(row.subjects);
	const show = (text: string) => (revealPeople ? revealText(text, subjects) : text);
	const evidence = parseEvidence(row.evidence);
	const pseudonymised = subjects.some((s) => s.alias !== s.key);
	return {
		id: row.id,
		kind: isFindingKind(row.kind) ? row.kind : "investigation",
		title: show(row.title),
		summary: show(row.summary),
		severity: isFindingSeverity(row.severity) ? row.severity : "warning",
		confidence: isFindingConfidence(row.confidence) ? row.confidence : "low",
		evidence: { ...evidence, subjects: revealPeople ? evidence.subjects.map(show) : evidence.subjects.filter((s) => !pseudonymised || subjects.some((x) => x.alias === s)) },
		subjects: subjects.map((s) => ({ alias: s.alias, type: s.type, ...(revealPeople ? { key: s.key } : {}) })),
		revealed: revealPeople && pseudonymised,
		sourceType: row.sourceType,
		sourceId: row.sourceId,
		alertEventId: row.alertEventId,
		status: isFindingStatus(row.status) ? row.status : "new",
		statusChangedAt: iso(row.statusChangedAt),
		feedback: isFindingFeedback(row.feedback) ? row.feedback : null,
		feedbackByEmail: row.feedbackByEmail,
		feedbackAt: iso(row.feedbackAt),
		feedbackNote: show(row.feedbackNote),
		model: row.model,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/**
 * Without pseudonymisation the stored text holds names: a viewer who may not
 * see people is shown the finding with those names replaced by aliases.
 */
export function toFindingViewFor(row: FindingRow, canSeePeople: boolean): FindingView {
	if (canSeePeople) return toFindingView(row, true);
	const subjects = parseSubjects(row.subjects);
	const plain = subjects.filter((s) => s.alias === s.key);
	if (!plain.length) return toFindingView(row, false);
	// Give each plainly named subject an alias for this view only.
	const counters = { person: 0, machine: 0 };
	const masked: Subject[] = subjects.map((s) => (s.alias === s.key ? { ...s, alias: `${s.type}-${++counters[s.type]}` } : s));
	// Each plainly named subject, and the other spellings of a person's name, longest first.
	const names: [string, string][] = masked
		.filter((x) => plain.some((p) => p.key === x.key))
		.flatMap((x): [string, string][] => [[x.key, x.alias], ...(x.type === "person" ? nameVariants(x.key).map((v): [string, string] => [v, x.alias]) : [])])
		.sort((a, b) => b[0].length - a[0].length);
	const mask = (text: string) => names.reduce((out, [name, alias]) => out.replace(nameRegex(name), (_m, before) => `${before}${alias}`), text);
	const view = toFindingView({ ...row, title: mask(row.title), summary: mask(row.summary), feedbackNote: mask(row.feedbackNote) } as FindingRow, false);
	return {
		...view,
		subjects: masked.map((s) => ({ alias: s.alias, type: s.type })),
		evidence: { ...view.evidence, subjects: view.evidence.subjects.map(mask) },
	};
}

// ------------------------------------------------------------------ writing

export type NewFinding = {
	organisationId: string;
	databaseConfigId: string;
	kind: FindingKind;
	title: string;
	summary: string;
	severity: FindingSeverity;
	confidence: string;
	evidence: EvidenceRef;
	subjects: Subject[];
	sourceType: "alert" | "rule" | "check" | "narrative" | "case";
	sourceId: string;
	alertEventId?: string | null;
	ruleId?: string | null;
	dedupeKey: string;
	runId?: string | null;
	provider?: string | null;
	model?: string | null;
};

/** Records a finding, or refreshes the one with the same dedupe key (a re-run replaces its text, keeps its triage). */
export async function upsertFinding(input: NewFinding): Promise<FindingRow> {
	const content = {
		title: input.title.slice(0, 300),
		summary: input.summary,
		severity: input.severity,
		confidence: isFindingConfidence(input.confidence) ? input.confidence : "low",
		evidence: input.evidence as object,
		subjects: input.subjects as object[],
		runId: input.runId ?? null,
		provider: input.provider ?? null,
		model: input.model ?? null,
	};
	return prisma.analystFinding.upsert({
		where: { organisationId_dedupeKey: { organisationId: input.organisationId, dedupeKey: input.dedupeKey } },
		create: {
			organisationId: input.organisationId,
			databaseConfigId: input.databaseConfigId,
			kind: input.kind,
			sourceType: input.sourceType,
			sourceId: input.sourceId,
			alertEventId: input.alertEventId ?? null,
			ruleId: input.ruleId ?? null,
			dedupeKey: input.dedupeKey,
			...content,
		},
		update: content,
	});
}

// ------------------------------------------------------------------ reading

export type FindingFilters = {
	kind?: FindingKind;
	severity?: FindingSeverity;
	status?: FindingStatus | "open" | "all";
	cursor?: string;
	limit: number;
};

/** Filters from a query string, or why they are refused. */
export function parseFindingFilters(params: URLSearchParams): [string | null, FindingFilters | null] {
	const m = getMessage();
	const kind = params.get("kind") || undefined;
	const severity = params.get("severity") || undefined;
	const status = params.get("status") || "open";
	const cursor = params.get("cursor") || undefined;
	const limit = Number(params.get("limit") || 50);
	if (kind !== undefined && !isFindingKind(kind)) return [m.ANALYST_INVALID_FILTER, null];
	if (severity !== undefined && !isFindingSeverity(severity)) return [m.ANALYST_INVALID_FILTER, null];
	if (status !== "open" && status !== "all" && !isFindingStatus(status)) return [m.ANALYST_INVALID_FILTER, null];
	if (cursor !== undefined && !isAnalystId(cursor)) return [m.ANALYST_INVALID_FILTER, null];
	if (!Number.isInteger(limit) || limit < 1 || limit > 100) return [m.ANALYST_INVALID_FILTER, null];
	return [null, { kind, severity, status: status as FindingFilters["status"], cursor, limit }];
}

const STATUS_WHERE = (status: FindingFilters["status"]) =>
	status === "all" ? {} : status === "open" || !status ? { status: { in: ["new", "acknowledged"] } } : { status };

export async function listFindings(databaseConfigId: string, filters: FindingFilters) {
	const where = {
		databaseConfigId,
		...STATUS_WHERE(filters.status),
		...(filters.kind ? { kind: filters.kind } : {}),
		...(filters.severity ? { severity: filters.severity } : {}),
	};
	const [rows, grouped] = await Promise.all([
		prisma.analystFinding.findMany({
			where,
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
			take: filters.limit + 1,
			...(filters.cursor ? { cursor: { id: filters.cursor }, skip: 1 } : {}),
		}),
		prisma.analystFinding.groupBy({ by: ["status"], where: { databaseConfigId }, _count: { _all: true } }),
	]);
	const counts = Object.fromEntries(FINDING_STATUSES.map((s) => [s, 0])) as Record<FindingStatus, number>;
	for (const g of grouped as Array<{ status: string; _count: { _all: number } }>) {
		if (isFindingStatus(g.status)) counts[g.status] = g._count._all;
	}
	const page = rows.slice(0, filters.limit);
	return { rows: page, nextCursor: rows.length > filters.limit ? page[page.length - 1]?.id ?? null : null, counts };
}

/**
 * SHIELD: Command — one environment's open findings (new or acknowledged): how
 * many per severity, and the latest `limit` of them raised since `since`.
 */
export async function openFindingsForCommand(databaseConfigId: string, since: Date, limit: number) {
	const where = { databaseConfigId, ...STATUS_WHERE("open") };
	const [grouped, latest] = await Promise.all([
		prisma.analystFinding.groupBy({ by: ["severity"], where, _count: { _all: true } }),
		prisma.analystFinding.findMany({ where: { ...where, createdAt: { gte: since } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit }),
	]);
	const bySeverity = { critical: 0, warning: 0, info: 0 };
	for (const g of grouped as Array<{ severity: string; _count: { _all: number } }>) {
		const severity = isFindingSeverity(g.severity) ? g.severity : "warning";
		bySeverity[severity] += g._count._all;
	}
	return { bySeverity, latest };
}

/** One finding in this database config; another config's is not found. */
export async function getFindingRow(databaseConfigId: string, id: string): Promise<FindingRow | null> {
	return prisma.analystFinding.findFirst({ where: { id, databaseConfigId } });
}

// ----------------------------------------------------------------- triaging

export type FindingChange = { status?: FindingStatus; feedback?: FindingFeedback | null; feedbackNote?: string };

const MAX_NOTE = 500;

/** A status or feedback change from a request body, or why it is refused. */
export function parseFindingChange(input: unknown): [string | null, FindingChange | null] {
	const m = getMessage();
	if (!input || typeof input !== "object" || Array.isArray(input)) return [m.ANALYST_FINDING_INVALID_CHANGE, null];
	const raw = input as Record<string, unknown>;
	const allowed = ["status", "feedback", "feedbackNote"];
	if (Object.keys(raw).some((k) => !allowed.includes(k))) return [m.ANALYST_FINDING_INVALID_CHANGE, null];
	const change: FindingChange = {};
	if ("status" in raw) {
		if (!isFindingStatus(raw.status)) return [m.ANALYST_FINDING_INVALID_STATUS, null];
		change.status = raw.status;
	}
	if ("feedback" in raw) {
		if (raw.feedback !== null && !isFindingFeedback(raw.feedback)) return [m.ANALYST_FINDING_INVALID_FEEDBACK, null];
		change.feedback = raw.feedback as FindingFeedback | null;
	}
	if ("feedbackNote" in raw) {
		if (typeof raw.feedbackNote !== "string" || raw.feedbackNote.length > MAX_NOTE) return [m.ANALYST_FINDING_NOTE_TOO_LONG(MAX_NOTE), null];
		change.feedbackNote = raw.feedbackNote.trim();
	}
	if (!Object.keys(change).length) return [m.ANALYST_FINDING_INVALID_CHANGE, null];
	return [null, change];
}

/** Applies a change to a finding in this config. Null when it is not there. */
export async function changeFinding(
	databaseConfigId: string,
	id: string,
	change: FindingChange,
	by: { userId: string; email?: string | null },
	now = new Date()
): Promise<{ before: FindingRow; after: FindingRow } | null> {
	const before = await getFindingRow(databaseConfigId, id);
	if (!before) return null;
	const data: Record<string, unknown> = {};
	if (change.status && change.status !== before.status) {
		data.status = change.status;
		data.statusChangedAt = now;
		data.statusByUserId = by.userId;
	}
	if ("feedback" in change) {
		data.feedback = change.feedback ?? null;
		data.feedbackByUserId = change.feedback ? by.userId : null;
		data.feedbackByEmail = change.feedback ? by.email ?? null : null;
		data.feedbackAt = change.feedback ? now : null;
		if (!change.feedback) data.feedbackNote = "";
	}
	if (change.feedbackNote !== undefined) data.feedbackNote = change.feedbackNote;
	if (!Object.keys(data).length) return { before, after: before };
	const { count } = await prisma.analystFinding.updateMany({ where: { id, databaseConfigId }, data });
	if (!count) return null;
	const after = await getFindingRow(databaseConfigId, id);
	if (after && "feedback" in change && after.kind === "story") {
		// A story's feedback weights its pattern for the next pass (stories/weights.ts).
		const { recordStoryFeedback } = await import("./stories/weights");
		await recordStoryFeedback(before, after);
	}
	return after ? { before, after } : null;
}

// ------------------------------------------------------------ personal data
//
// A finding names a person through its subjects (alias → name), and — when
// pseudonymisation was off, or a name slipped past it — in its title, summary,
// evidence or feedback note. A person export includes every finding that
// names them; erasure removes their subject entries (their alias then stays
// an alias for good) and replaces their name in the text, keeping the finding.

const PERSON_FIELDS = ["title", "summary", "feedbackNote"] as const;

function searchable(identity: { names: string[]; emails: string[] }): string[] {
	return Array.from(new Set([...identity.names, ...identity.emails].map((v) => v.trim()).filter((v) => v.length >= 3)));
}

function namesIn(text: string, identities: string[]) {
	return !!text && identities.some((id) => nameRegex(id).test(text));
}

function rowNames(row: Pick<FindingRow, "title" | "summary" | "feedbackNote" | "subjects" | "evidence">, identities: string[]): boolean {
	const lower = identities.map((i) => i.toLowerCase());
	if (parseSubjects(row.subjects).some((s) => lower.includes(s.key.toLowerCase()))) return true;
	if (parseEvidence(row.evidence).subjects.some((s) => lower.includes(s.toLowerCase()))) return true;
	return PERSON_FIELDS.some((field) => namesIn(row[field], identities));
}

const BATCH = 500;

/** The findings in these configs that name the person. */
export async function findingsNamingPerson(configIds: string[], identity: { names: string[]; emails: string[] }): Promise<FindingRow[]> {
	const identities = searchable(identity);
	if (!identities.length || !configIds.length) return [];
	const out: FindingRow[] = [];
	let cursor: string | undefined;
	for (;;) {
		const rows = await prisma.analystFinding.findMany({
			where: { databaseConfigId: { in: configIds } },
			orderBy: { id: "asc" },
			take: BATCH,
			...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
		});
		out.push(...rows.filter((row) => rowNames(row, identities)));
		if (rows.length < BATCH) break;
		cursor = rows[rows.length - 1].id;
	}
	return out;
}

/** Removes the person from every finding that names them. Returns the findings changed. */
export async function eraseFindingsNamingPerson(configIds: string[], identity: { names: string[]; emails: string[] }): Promise<number> {
	const identities = searchable(identity);
	if (!identities.length) return 0;
	const lower = identities.map((i) => i.toLowerCase());
	const removed = getMessage().ANALYST_PERSON_ERASED;
	const rows = await findingsNamingPerson(configIds, identity);
	let changed = 0;
	for (const row of rows) {
		const replace = (text: string) => identities.reduce((out, id) => out.replace(nameRegex(id), (_m, before) => `${before}${removed}`), text);
		const evidence = parseEvidence(row.evidence);
		// Kept as stored (a check's fingerprint and explanation included), the person taken out.
		const stored = (row.evidence && typeof row.evidence === "object" && !Array.isArray(row.evidence) ? row.evidence : {}) as Record<string, unknown>;
		const storedCheck = stored.check && typeof stored.check === "object" ? (stored.check as Record<string, unknown>) : null;
		await prisma.analystFinding.update({
			where: { id: row.id },
			data: {
				title: replace(row.title),
				summary: replace(row.summary),
				feedbackNote: replace(row.feedbackNote),
				subjects: parseSubjects(row.subjects).filter((s) => !lower.includes(s.key.toLowerCase())) as object[],
				evidence: {
					...stored,
					subjects: evidence.subjects.filter((s) => !lower.includes(s.toLowerCase())),
					...(storedCheck
						? { check: { ...storedCheck, ...(typeof storedCheck.explanation === "string" ? { explanation: replace(storedCheck.explanation) } : {}) } }
						: {}),
				} as object,
			},
		});
		changed += 1;
	}
	return changed;
}

export const PERSON_FINDING_FIELDS = {
	id: true,
	databaseConfigId: true,
	kind: true,
	title: true,
	summary: true,
	severity: true,
	subjects: true,
	evidence: true,
	feedbackNote: true,
	createdAt: true,
} as const;
