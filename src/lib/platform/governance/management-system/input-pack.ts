// SHIELD: management reviews — the input pack. Pure.
//
// Clause 9.3.2 lists what a management review considers. The platform fills
// in what its own records say for the review's period; the reviewers add the
// rest (changes in issues and in interested parties' needs, opportunities
// for improvement) as text on the review:
//
//   previousReview  the last review before this one: its decisions and actions and their status now
//   controls        each framework's met % over the period from the daily history, and the controls with most gap days
//   findings        raised, closed, open, overdue and accepted (findings/period.ts), and effectiveness outcomes
//   audits          internal audits planned and reported in the period, and their conclusions
//   risks           risks added, risks whose score changed, risks treated (from the audit log's risk.update records)
//   inventory       assets first seen and retired in the period, unowned assets and lapsed decisions now
//   soa             applicability changes in the period (from the audit log), attested reviews overdue now
//
// Counts, ids, dates and statuses only: never a title, owner, note or other
// text a person typed, so the pack kept at sign-off holds nothing a person
// export or erasure would need to reach. A section whose source could not be
// read is null and named in `unavailable`; the rest is still built.

import type { ControlHistorySummary } from "@/lib/platform/governance/controls/history-model";
import { findingsForPeriod, type FindingWithEvents } from "@/lib/platform/governance/findings/period";
import { FINDING_SOURCES, type FindingSource } from "@/lib/platform/governance/findings/types";
import { countConclusions } from "./audit-workflow";
import { actionOverdue } from "./review-workflow";
import { ACTION_STATUSES, emptyConclusionCounts, type ActionCategory, type ActionStatus, type AuditStatus, type Conclusion, type ConclusionCounts } from "./types";

export const INPUT_PACK_VERSION = 1;
/** Ids a section lists at most; its counts cover everything. */
export const INPUT_PACK_MAX_IDS = 50;
/** Controls with most gap days listed per framework. */
export const INPUT_PACK_TOP_GAPS = 5;

export const INPUT_PACK_SECTIONS = ["previousReview", "controls", "findings", "audits", "risks", "inventory", "soa"] as const;
export type InputPackSection = (typeof INPUT_PACK_SECTIONS)[number];

export type InputPack = {
	version: number;
	generatedAt: string;
	period: { from: string; to: string };
	/** Sections whose source could not be read when the pack was generated. */
	unavailable: InputPackSection[];
	previousReview: {
		id: string;
		meetingDate: string;
		status: string;
		actions: { id: string; category: ActionCategory; status: ActionStatus; dueDate: string; overdue: boolean; findingId: string | null }[];
		counts: Record<ActionStatus, number> & { total: number; overdue: number };
	} | null;
	controls: {
		/** The days of history read: the period, cut to what has ended and what is kept. Null when none of it has. */
		range: { from: string; to: string } | null;
		frameworks: { framework: string; controls: number; metPercent: number; gapDays: number; notRecordedDays: number; topGaps: { controlId: string; gapDays: number }[] }[];
	} | null;
	findings: {
		opened: number;
		closed: number;
		openAtEnd: number;
		overdueAtEnd: number;
		acceptedAtEnd: number;
		openedBySource: Partial<Record<FindingSource, number>>;
		effectiveness: { fromHistory: number; manualEffective: number; notEffective: number };
		overdueIds: string[];
	} | null;
	audits: {
		planned: number;
		reported: number;
		conclusions: ConclusionCounts;
		audits: { id: string; framework: string; plannedDate: string; status: AuditStatus; reportedAt: string | null; conclusions: ConclusionCounts }[];
	} | null;
	risks: { added: number; scoreChanged: number; scoreRaised: number; scoreLowered: number; treated: number; addedIds: string[]; changedIds: string[]; treatedIds: string[] } | null;
	inventory: { firstSeen: number; retired: number; unowned: number; lapsedDecisions: number } | null;
	soa: {
		applicabilityChanged: number;
		changes: { framework: string; controlId: string; from: string; to: string }[];
		reviewsOverdue: number;
		overdue: { framework: string; controlId: string; dueAt: string }[];
	} | null;
};

export type InputPackSources = {
	period: { from: string; to: string };
	historyRange: { from: string; to: string } | null;
	history: { framework: string; controls: { controlId: string; summary: ControlHistorySummary }[] }[] | null;
	previousReview: {
		id: string;
		meetingDate: string;
		status: string;
		actions: { id: string; category: ActionCategory; status: ActionStatus; dueDate: string; findingId: string | null }[];
	} | null;
	/** Findings raised before the period's end, with their steps. */
	findings: FindingWithEvents[] | null;
	audits: { id: string; framework: string; plannedDate: string; status: AuditStatus; reportedAt: string | null; conclusions: { conclusion: Conclusion }[] }[] | null;
	risks: { addedIds: string[]; updates: { riskId: string; metadata: Record<string, unknown> }[] } | null;
	inventory: {
		assets: { status: string; firstSeen: string | null; record: { decidedAt: string | null; detectedAt: string | null } | null }[];
		unowned: number;
		lapsedDecisions: number;
	} | null;
	soa: {
		changes: { framework: string; controlId: string; from: string; to: string; at: string }[];
		entries: { framework: string; controlId: string; reviewDueAt: string | null }[];
	} | null;
	/** Sources that failed to read; their sections are null. */
	failed: InputPackSection[];
};

const DAY_MS = 86_400_000;
const cap = (ids: string[]) => ids.slice(0, INPUT_PACK_MAX_IDS);

/** Whether an ISO time or day falls within the period's UTC days, both included. */
export function inPeriod(value: string | null | undefined, from: string, to: string): boolean {
	if (!value) return false;
	const t = Date.parse(value.length === 10 ? `${value}T00:00:00.000Z` : value);
	return Number.isFinite(t) && t >= Date.parse(`${from}T00:00:00.000Z`) && t < Date.parse(`${to}T00:00:00.000Z`) + DAY_MS;
}

function previousReviewSection(source: InputPackSources["previousReview"], now: Date): InputPack["previousReview"] {
	if (!source) return null;
	const counts = { ...Object.fromEntries(ACTION_STATUSES.map((s) => [s, 0])), total: 0, overdue: 0 } as Record<ActionStatus, number> & { total: number; overdue: number };
	const actions = source.actions.map((a) => {
		const overdue = actionOverdue(a.status, a.dueDate, now);
		counts[a.status] += 1;
		counts.total += 1;
		if (overdue) counts.overdue += 1;
		return { id: a.id, category: a.category, status: a.status, dueDate: a.dueDate, overdue, findingId: a.findingId };
	});
	return { id: source.id, meetingDate: source.meetingDate, status: source.status, actions, counts };
}

function controlsSection(sources: InputPackSources): InputPack["controls"] {
	if (!sources.history) return null;
	const frameworks = sources.history
		.map((h) => {
			let days = 0;
			let met = 0;
			let gap = 0;
			let notRecorded = 0;
			for (const c of h.controls) {
				days += c.summary.days;
				met += c.summary.met;
				gap += c.summary.gap;
				notRecorded += c.summary.notRecorded;
			}
			const topGaps = h.controls
				.filter((c) => c.summary.gap > 0)
				.sort((a, b) => b.summary.gap - a.summary.gap || a.controlId.localeCompare(b.controlId))
				.slice(0, INPUT_PACK_TOP_GAPS)
				.map((c) => ({ controlId: c.controlId, gapDays: c.summary.gap }));
			// Rounded down, as the history's own percentages are, so it never overstates.
			return { framework: h.framework, controls: h.controls.length, metPercent: days ? Math.floor((met * 100) / days) : 0, gapDays: gap, notRecordedDays: notRecorded, recorded: days - notRecorded, topGaps };
		})
		// A framework with nothing recorded in the period says nothing about it.
		.filter((f) => f.recorded > 0)
		.map(({ recorded: _recorded, ...f }) => f);
	return { range: sources.historyRange, frameworks };
}

function findingsSection(findings: FindingWithEvents[] | null, from: string, to: string): InputPack["findings"] {
	if (!findings) return null;
	const period = findingsForPeriod(findings, from, to);
	const openedBySource: Partial<Record<FindingSource, number>> = {};
	const effectiveness = { fromHistory: 0, manualEffective: 0, notEffective: 0 };
	for (const f of period.findings) {
		if (f.openedInPeriod && FINDING_SOURCES.includes(f.source)) openedBySource[f.source] = (openedBySource[f.source] ?? 0) + 1;
		for (const e of f.events) {
			if (e.action !== "verify_effectiveness" || !inPeriod(e.at, from, to)) continue;
			if (e.basis === "history") effectiveness.fromHistory += 1;
			else if (e.toStatus === "action_planned") effectiveness.notEffective += 1;
			else effectiveness.manualEffective += 1;
		}
	}
	return {
		opened: period.summary.opened,
		closed: period.summary.closed,
		openAtEnd: period.summary.openAtEnd,
		overdueAtEnd: period.summary.overdueAtEnd,
		acceptedAtEnd: period.summary.acceptedAtEnd,
		openedBySource,
		effectiveness,
		overdueIds: cap(period.findings.filter((f) => f.overdueAtEnd).map((f) => f.id)),
	};
}

function auditsSection(audits: InputPackSources["audits"], from: string, to: string): InputPack["audits"] {
	if (!audits) return null;
	const relevant = audits.filter((a) => inPeriod(a.plannedDate, from, to) || inPeriod(a.reportedAt, from, to));
	const conclusions = emptyConclusionCounts();
	let reported = 0;
	const rows = relevant
		.sort((a, b) => a.plannedDate.localeCompare(b.plannedDate) || a.id.localeCompare(b.id))
		.map((a) => {
			const counts = countConclusions(a.conclusions);
			if (a.status === "reported" && inPeriod(a.reportedAt, from, to)) {
				reported += 1;
				for (const c of Object.keys(counts) as Conclusion[]) conclusions[c] += counts[c];
			}
			return { id: a.id, framework: a.framework, plannedDate: a.plannedDate, status: a.status, reportedAt: a.reportedAt, conclusions: counts };
		});
	return { planned: relevant.filter((a) => inPeriod(a.plannedDate, from, to)).length, reported, conclusions, audits: rows.slice(0, INPUT_PACK_MAX_IDS) };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const TREATED_STATUSES = ["treating", "closed", "accepted"];

function risksSection(risks: InputPackSources["risks"]): InputPack["risks"] {
	if (!risks) return null;
	const raised = new Set<string>();
	const lowered = new Set<string>();
	const treated = new Set<string>();
	for (const u of risks.updates) {
		const before = num(u.metadata.previousScore);
		const after = num(u.metadata.score);
		if (before !== null && after !== null && before !== after) (after > before ? raised : lowered).add(u.riskId);
		const status = typeof u.metadata.status === "string" ? u.metadata.status : "";
		const previous = typeof u.metadata.previousStatus === "string" ? u.metadata.previousStatus : "";
		const changed = Array.isArray(u.metadata.changed) ? (u.metadata.changed as unknown[]) : typeof u.metadata.changed === "string" ? u.metadata.changed.split(",") : [];
		if ((status && status !== previous && TREATED_STATUSES.includes(status)) || changed.includes("treatment")) treated.add(u.riskId);
	}
	const changedIds = Array.from(new Set(Array.from(raised).concat(Array.from(lowered)))).sort();
	return {
		added: risks.addedIds.length,
		scoreChanged: changedIds.length,
		scoreRaised: raised.size,
		scoreLowered: lowered.size,
		treated: treated.size,
		addedIds: cap([...risks.addedIds].sort()),
		changedIds: cap(changedIds),
		treatedIds: cap(Array.from(treated).sort()),
	};
}

function inventorySection(inventory: InputPackSources["inventory"], from: string, to: string): InputPack["inventory"] {
	if (!inventory) return null;
	let firstSeen = 0;
	let retired = 0;
	for (const a of inventory.assets) {
		if (inPeriod(a.firstSeen ?? a.record?.detectedAt ?? null, from, to)) firstSeen += 1;
		if (a.status === "retired" && inPeriod(a.record?.decidedAt ?? null, from, to)) retired += 1;
	}
	return { firstSeen, retired, unowned: inventory.unowned, lapsedDecisions: inventory.lapsedDecisions };
}

function soaSection(soa: InputPackSources["soa"], now: Date): InputPack["soa"] {
	if (!soa) return null;
	// The first value in the period and the last: a change made and undone is no change.
	const byControl = new Map<string, { framework: string; controlId: string; from: string; to: string; first: string; last: string }>();
	for (const c of soa.changes) {
		const key = `${c.framework}\u0000${c.controlId}`;
		const seen = byControl.get(key);
		if (!seen) byControl.set(key, { framework: c.framework, controlId: c.controlId, from: c.from, to: c.to, first: c.at, last: c.at });
		else {
			if (c.at < seen.first) Object.assign(seen, { from: c.from, first: c.at });
			if (c.at >= seen.last) Object.assign(seen, { to: c.to, last: c.at });
		}
	}
	const changes = Array.from(byControl.values())
		.filter((c) => c.from !== c.to)
		.sort((a, b) => a.framework.localeCompare(b.framework) || a.controlId.localeCompare(b.controlId))
		.map(({ framework, controlId, from, to }) => ({ framework, controlId, from, to }));
	const overdue = soa.entries
		.filter((e) => e.reviewDueAt && Date.parse(e.reviewDueAt) < now.getTime())
		.sort((a, b) => (a.reviewDueAt ?? "").localeCompare(b.reviewDueAt ?? ""))
		.map((e) => ({ framework: e.framework, controlId: e.controlId, dueAt: e.reviewDueAt! }));
	return { applicabilityChanged: changes.length, changes: changes.slice(0, INPUT_PACK_MAX_IDS), reviewsOverdue: overdue.length, overdue: overdue.slice(0, INPUT_PACK_MAX_IDS) };
}

export function buildInputPack(sources: InputPackSources, now: Date): InputPack {
	const { from, to } = sources.period;
	return {
		version: INPUT_PACK_VERSION,
		generatedAt: now.toISOString(),
		period: { from, to },
		unavailable: INPUT_PACK_SECTIONS.filter((s) => sources.failed.includes(s)),
		previousReview: previousReviewSection(sources.previousReview, now),
		controls: controlsSection(sources),
		findings: findingsSection(sources.findings, from, to),
		audits: auditsSection(sources.audits, from, to),
		risks: risksSection(sources.risks),
		inventory: inventorySection(sources.inventory, from, to),
		soa: soaSection(sources.soa, now),
	};
}

/** Reads a stored pack back; anything that is not one is treated as missing. */
export function asInputPack(value: unknown): InputPack | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const pack = value as Partial<InputPack>;
	return pack.version === INPUT_PACK_VERSION && !!pack.period && typeof pack.generatedAt === "string" ? (pack as InputPack) : null;
}
