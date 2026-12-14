import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { consoleLog } from "@/utils/log";
import { upsertFinding, type FindingRow } from "../findings";
import { Pseudonymiser, type Subject } from "../privacy";
import { learnRoster, loadRoster } from "../roster";
import { runAnalystTask } from "../service";
import { getAnalystSettings } from "../settings";
import type { NarrativeFacts } from "../types";
import { assembleFacts, type FactsTarget } from "./facts";
import type { BriefingWeek } from "./week";

// The weekly briefing, written. The numbers come first (facts.ts); the model
// is asked only to write prose from them, pseudonymised, in one bounded call.
// Every number in what it writes must be one of the facts' — or the briefing
// is the templated one instead. Stored as a finding (kind "narrative"), one
// per environment and week; a new week's briefing resolves the last one.
// When it is first written it is announced as an alert of its own kind,
// carrying a link and the week and nothing else, so it reaches the channels
// an alert rule routes it to.

export const NARRATIVE_ALERT_KIND = "analyst.weekly_briefing";
export const NARRATIVE_SOURCE_ID = "weekly_briefing";
const MAX_OUTPUT_TOKENS = 900;
const MAX_PROSE_CHARS = 6_000;

export const NARRATIVE_SYSTEM_PROMPT = [
	"You are Shield360's AI analyst, writing the weekly AI governance briefing for a CISO and a CFO.",
	"Below are this week's facts as JSON. In plain British English, write four to six short paragraphs of markdown: what changed and why it matters — spend against last week, the top risks, control changes, notable findings and the possible savings, the violations trend, new AI in the inventory, and decisions that lapse soon.",
	"Use only numbers that appear in the facts, written exactly as they appear there; do not compute new ones, round differently or invent any. Where a fact is null, say that source was not available rather than guessing.",
	"People and machines are written as aliases such as person-1: use them exactly as written. No title, no greeting, no sign-off.",
].join(" ");

export const narrativeDedupeKey = (databaseConfigId: string, week: string) => `narrative:${databaseConfigId}:${week}`;

// ------------------------------------------------------------ number check

/** Every number in a value, at any depth, including those written inside text. */
export function numbersIn(value: unknown, out: number[] = []): number[] {
	if (typeof value === "number" && Number.isFinite(value)) out.push(value);
	else if (typeof value === "string") for (const n of extractNumbers(value)) out.push(n);
	else if (Array.isArray(value)) value.forEach((v) => numbersIn(v, out));
	else if (value && typeof value === "object") Object.values(value).forEach((v) => numbersIn(v, out));
	return out;
}

/** The numbers written in a text, aliases ("person-3") and list markers aside. */
export function extractNumbers(text: string): number[] {
	const cleaned = text.replace(/\b(person|machine)-\d+\b/g, " ").replace(/^\s*\d+\.\s/gm, " ");
	const out: number[] = [];
	for (const match of Array.from(cleaned.matchAll(/\d[\d,]*(?:\.\d+)?/g))) {
		const n = Number(match[0].replace(/,/g, ""));
		if (Number.isFinite(n)) out.push(n);
	}
	return out;
}

/** The numbers the prose may use: every fact, as it is and as a reader would round it, and the week's dates. */
export function allowedNumbers(facts: NarrativeFacts): Set<string> {
	const allowed = new Set<string>();
	const add = (n: number) => {
		for (const v of [n, Math.abs(n), Math.round(n), Math.round(Math.abs(n)), Math.round(n * 10) / 10, Math.round(Math.abs(n) * 10) / 10]) allowed.add(String(v));
	};
	numbersIn(facts).forEach(add);
	for (const iso of [facts.week.start, facts.week.end]) {
		const d = new Date(iso);
		if (Number.isFinite(d.getTime())) [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()].forEach(add);
	}
	return allowed;
}

/** The numbers in the prose that are not among the facts'. Empty means it checks out. */
export function unsupportedNumbers(prose: string, facts: NarrativeFacts): number[] {
	const allowed = allowedNumbers(facts);
	return extractNumbers(prose).filter((n) => !allowed.has(String(n)) && !allowed.has(String(Math.round(n * 10) / 10)));
}

// --------------------------------------------------------------- template

export function templatedBriefing(facts: NarrativeFacts, unavailable: string[]): string {
	const m = getMessage();
	const parts: string[] = [];
	const money = (v: number) => m.ANALYST_NARRATIVE_MONEY(v, facts.currency);
	if (facts.spend) parts.push(m.ANALYST_NARRATIVE_T_SPEND(money(facts.spend.thisWeek), money(facts.spend.lastWeek), facts.spend.changePct));
	if (facts.risks) {
		parts.push(m.ANALYST_NARRATIVE_T_RISKS(facts.risks.live, facts.risks.highOrCritical));
		if (facts.risks.top.length) parts.push(facts.risks.top.map((r) => `- ${m.ANALYST_NARRATIVE_T_RISK(r.title, r.score, r.level)}`).join("\n"));
	}
	if (facts.controls?.frameworks.length) {
		parts.push(facts.controls.frameworks.map((f) => `- ${m.ANALYST_NARRATIVE_T_FRAMEWORK(f.name, f.met, f.gap, f.total, f.change)}`).join("\n"));
	}
	if (facts.findings) {
		parts.push(m.ANALYST_NARRATIVE_T_FINDINGS(facts.findings.newThisWeek, money(facts.findings.savings.monthlyLow), money(facts.findings.savings.monthlyHigh), facts.findings.savings.findings));
		if (facts.findings.notable.length) parts.push(facts.findings.notable.map((f) => `- ${f.title}`).join("\n"));
	}
	if (facts.violations) parts.push(m.ANALYST_NARRATIVE_T_VIOLATIONS(facts.violations.thisWeek, facts.violations.lastWeek, facts.violations.blocked, facts.violations.sentAnyway));
	if (facts.inventory) parts.push(m.ANALYST_NARRATIVE_T_INVENTORY(facts.inventory.newAssets, facts.inventory.total));
	if (facts.decisions) parts.push(m.ANALYST_NARRATIVE_T_DECISIONS(facts.decisions.inventory, facts.decisions.risks, facts.decisions.withinDays));
	if (unavailable.length) parts.push(m.ANALYST_NARRATIVE_T_UNAVAILABLE(unavailable.map((u) => m.ANALYST_NARRATIVE_SOURCE_LABELS[u] ?? u).join(", ")));
	return parts.join("\n\n");
}

// -------------------------------------------------------------- the prose

/** The facts with every title passed through the pseudonymiser: what the model is sent and what is stored. */
export function pseudonymiseFacts(facts: NarrativeFacts, p: Pseudonymiser): NarrativeFacts {
	return {
		...facts,
		risks: facts.risks ? { ...facts.risks, top: facts.risks.top.map((r) => ({ ...r, title: p.text(r.title) })) } : null,
		findings: facts.findings ? { ...facts.findings, notable: facts.findings.notable.map((f) => ({ ...f, title: p.text(f.title) })) } : null,
	};
}

export const narrativeBrief = (facts: NarrativeFacts) => `Facts:\n${JSON.stringify(facts, null, 1)}`;

type Prose = { text: string; source: "analyst" | "template"; subjects: Subject[]; runId: string | null; provider: string | null; model: string | null };

async function writeProse(target: FactsTarget, facts: NarrativeFacts, unavailable: string[], subjects: Subject[], now: Date): Promise<Prose> {
	const template: Prose = { text: templatedBriefing(facts, unavailable), source: "template", subjects, runId: null, provider: null, model: null };
	const result = await runAnalystTask({
		organisationId: target.organisationId,
		databaseConfigId: target.databaseConfigId,
		feature: "analyst.narrative",
		subject: { type: "narrative", id: target.databaseConfigId },
		now: () => now,
		maxSteps: 1,
		maxOutputTokens: MAX_OUTPUT_TOKENS,
		prepare: async ({ pseudonymiser }) => {
			// The facts' aliases first, in order, so person-1 means the same person in the brief and the answer.
			for (const s of subjects) pseudonymiser.alias(s.type, s.key);
			return {
				system: NARRATIVE_SYSTEM_PROMPT,
				brief: pseudonymiser.text(narrativeBrief(facts)),
				wrapUp: "Write the briefing now, from the facts given.",
				inputSummary: { sources: 7 - unavailable.length, unavailable: unavailable.length },
			};
		},
	});
	if (result.status !== "ok") return template;
	const text = result.text.replace(/^#+\s.*$/gm, "").trim().slice(0, MAX_PROSE_CHARS);
	if (!text || unsupportedNumbers(text, facts).length) return { ...template, runId: result.runId };
	return { text, source: "analyst", subjects: result.subjects, runId: result.runId, provider: result.provider, model: result.model };
}

// ------------------------------------------------------------ the briefing

export type BriefingOutcome = { finding: FindingRow; created: boolean; source: "analyst" | "template" };

/** Writes (or rewrites) the environment's briefing for the week, and announces it the first time. */
export async function writeBriefing(target: FactsTarget, week: BriefingWeek, now: Date): Promise<BriefingOutcome> {
	const m = getMessage();
	const dedupeKey = narrativeDedupeKey(target.databaseConfigId, week.key);
	const [existing, previousRow, settings] = await Promise.all([
		prisma.analystFinding.findFirst({ where: { organisationId: target.organisationId, databaseConfigId: target.databaseConfigId, dedupeKey }, select: { id: true } }),
		prisma.analystFinding.findFirst({
			where: { databaseConfigId: target.databaseConfigId, kind: "narrative", dedupeKey: { not: dedupeKey } },
			orderBy: { createdAt: "desc" },
			select: { evidence: true },
		}),
		getAnalystSettings(target.organisationId),
	]);
	const previous = (previousRow?.evidence as { narrative?: { facts?: NarrativeFacts } } | null)?.narrative?.facts ?? null;
	const label = m.ANALYST_NARRATIVE_WEEK_LABEL(week.thisWeek.start, new Date(week.thisWeek.end.getTime() - 1), week.zone);
	const raw = await assembleFacts(target, week, label, previous, now);

	const p = new Pseudonymiser(settings.pseudonymise);
	if (settings.pseudonymise) learnRoster(p, await loadRoster(target.organisationId, target.databaseConfigId, now).catch(() => []));
	const facts = pseudonymiseFacts(raw.facts, p);
	const prose = await writeProse(target, facts, raw.unavailable, p.subjects(), now);

	const counts = [
		...(facts.spend ? [{ label: m.ANALYST_NARRATIVE_COUNT_SPEND, value: facts.spend.thisWeek }] : []),
		...(facts.findings ? [{ label: m.ANALYST_NARRATIVE_COUNT_FINDINGS, value: facts.findings.newThisWeek }] : []),
		...(facts.violations ? [{ label: m.ANALYST_NARRATIVE_COUNT_VIOLATIONS, value: facts.violations.thisWeek }] : []),
		...(facts.risks ? [{ label: m.ANALYST_NARRATIVE_COUNT_RISKS, value: facts.risks.highOrCritical }] : []),
	];
	const finding = await upsertFinding({
		organisationId: target.organisationId,
		databaseConfigId: target.databaseConfigId,
		kind: "narrative",
		title: m.ANALYST_NARRATIVE_TITLE(label),
		summary: prose.text,
		severity: "info",
		confidence: prose.source === "analyst" ? "medium" : "high",
		evidence: {
			links: [
				{ label: m.ANALYST_CHECK_LINK_EXECUTIVE, href: "/executive" },
				{ label: m.ANALYST_NARRATIVE_LINK_RISKS, href: "/compliance/risk-register" },
				{ label: m.ANALYST_NARRATIVE_LINK_CONTROLS, href: "/compliance/controls" },
			],
			counts,
			timeRange: { start: week.thisWeek.start.toISOString(), end: week.thisWeek.end.toISOString() },
			subjects: prose.subjects.map((s) => s.alias),
			narrative: { week: week.key, facts, source: prose.source, unavailable: raw.unavailable },
		},
		subjects: prose.subjects,
		sourceType: "narrative",
		sourceId: NARRATIVE_SOURCE_ID,
		dedupeKey,
		runId: prose.runId,
		provider: prose.provider,
		model: prose.model,
	});
	if (prose.runId) await prisma.analystRun.updateMany({ where: { id: prose.runId, organisationId: target.organisationId }, data: { findingId: finding.id } }).catch(() => undefined);

	// One briefing open at a time: last week's is superseded.
	await prisma.analystFinding.updateMany({
		where: { databaseConfigId: target.databaseConfigId, kind: "narrative", id: { not: finding.id }, status: { in: ["new", "acknowledged"] } },
		data: { status: "resolved", statusChangedAt: now, statusByUserId: null },
	});

	if (!existing) {
		// A link and the week, nothing about anyone: the briefing stays behind Shield360's permissions.
		await emitAlertEvent({
			organisationId: target.organisationId,
			projectId: target.projectId,
			databaseConfigId: target.databaseConfigId,
			kind: NARRATIVE_ALERT_KIND,
			severity: "info",
			title: m.ANALYST_NARRATIVE_ALERT_TITLE(label),
			body: m.ANALYST_NARRATIVE_ALERT_BODY,
			link: `/analyst/findings?finding=${encodeURIComponent(finding.id)}`,
			dedupeKey: `${NARRATIVE_ALERT_KIND}:${target.databaseConfigId}:${week.key}`,
			occurredAt: now,
			attributes: { week: week.key, findingId: finding.id },
		}).catch((err) => consoleLog(`AI analyst briefing alert not emitted: ${err instanceof Error ? err.name : "error"}`));
	}
	return { finding, created: !existing, source: prose.source };
}
