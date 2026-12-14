"use client";

// SHIELD: AI system impact assessments — building blocks the list, the
// assessment and the inventory asset page share.

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import getMessage from "@/constants/messages";
import { factSummary } from "@/lib/platform/governance/impact/report";
import { SECTION_FIELDS, assessmentHref, type AssessmentStatus, type ImpactFact, type ImpactFacts, type ResidualLevel, type RisksFact } from "@/lib/platform/governance/impact/types";
import { findingHref } from "@/lib/platform/governance/findings/types";
import { vendorName } from "@/lib/platform/governance/inventory/display";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

export const BADGE = "inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium";
const STATUS_TONE: Record<AssessmentStatus, string> = {
	draft: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
	in_review: "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300",
	approved: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
	superseded: "bg-stone-100 text-stone-500 dark:bg-stone-800 dark:text-stone-400",
};
const RESIDUAL_TONE: Record<ResidualLevel, string> = {
	low: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
	medium: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	high: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
};
export const OVERDUE_BADGE = `${BADGE} bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300`;

export function AssessmentStatusBadge({ status }: { status: AssessmentStatus }) {
	const m = getMessage();
	return <span className={`${BADGE} ${STATUS_TONE[status]}`}>{m.IMPACT_STATUS_LABELS[status] || status}</span>;
}

export function ResidualBadge({ level }: { level: ResidualLevel | null }) {
	const m = getMessage();
	if (!level) return null;
	return <span className={`${BADGE} ${RESIDUAL_TONE[level]}`}>{m.IMPACT_RESIDUAL_BADGE(m.IMPACT_RESIDUAL_LABELS[level] || level)}</span>;
}

export const reviewDay = (value: string | null) => (value ? formatDateTime(`${value}T00:00:00.000Z`, { dateStyle: "medium", timeZone: "UTC" } as Intl.DateTimeFormatOptions) : "");
export const onDay = (value: string | null) => (value ? formatDateTime(value, { dateStyle: "medium" }) : "");

/** Downloads one assessment as a PDF or an HTML page. */
export async function downloadAssessment(id: string, format: "pdf" | "html"): Promise<string | null> {
	const m = getMessage();
	try {
		const response = await fetch(`/api/governance/impact-assessments/${encodeURIComponent(id)}/export?format=${format}`, { headers: getRequestHeaders() });
		if (!response.ok) {
			const body = (await response.json().catch(() => null)) as { err?: string } | null;
			return body?.err || m.IMPACT_EXPORT_FAILED;
		}
		const blob = await response.blob();
		const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || `shield360-impact-assessment.${format}`;
		const href = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = href;
		anchor.download = name;
		anchor.click();
		URL.revokeObjectURL(href);
		return null;
	} catch {
		return m.IMPACT_EXPORT_FAILED;
	}
}

function FactDetail({ fact }: { fact: ImpactFact }) {
	const m = getMessage();
	if (!fact.available || !fact.data) return null;
	const chips = (items: { key: string; text: string; href?: string }[]) =>
		items.length ? (
			<div className="mt-1 flex flex-wrap gap-1.5">
				{items.map((i) =>
					i.href ? (
						<Link key={i.key} href={i.href} className={`${BADGE} bg-stone-100 text-stone-700 hover:underline dark:bg-stone-800 dark:text-stone-300`}>
							{i.text}
						</Link>
					) : (
						<span key={i.key} className={`${BADGE} bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300`}>
							{i.text}
						</span>
					)
				)}
			</div>
		) : null;
	switch (fact.id) {
		case "usage": {
			const d = fact.data as NonNullable<ImpactFact<"usage">["data"]>;
			if (!d.teamsKnown) return <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_TEAMS_UNKNOWN}</p>;
			return chips(d.usersByTeam.map((t) => ({ key: t.team, text: `${t.team === "other" ? m.IMPACT_OTHER_TEAMS : t.team} · ${t.users}` })));
		}
		case "data_protection": {
			const d = fact.data as NonNullable<ImpactFact<"data_protection">["data"]>;
			return chips(d.kinds.map((k) => ({ key: k.kind, text: `${k.kind} · ${k.events}` })));
		}
		case "models": {
			const d = fact.data as NonNullable<ImpactFact<"models">["data"]>;
			return chips([...d.models, ...d.vendors.map((v) => ({ ...v, name: vendorName(v.name) }))].map((x) => ({ key: x.key, text: `${x.name} · ${m.INVENTORY_STATUS_LABELS[x.status] || x.status}`, href: `/compliance/ai-inventory/asset?key=${encodeURIComponent(x.key)}` })));
		}
		case "evaluations": {
			const d = fact.data as NonNullable<ImpactFact<"evaluations">["data"]>;
			return chips(d.byType.map((t) => ({ key: t.evaluation, text: m.IMPACT_EVALUATION_CHIP(t.evaluation, t.flagged, t.runs) })));
		}
		case "risks": {
			const d = fact.data as NonNullable<ImpactFact<"risks">["data"]>;
			return chips([
				...d.risks.map((r) => ({ key: r.id, text: `${m.RISK_CATEGORY_LABELS[r.category] || r.category} · ${m.RISK_LEVEL_LABELS[r.level] || r.level} · ${m.RISK_STATUS_LABELS[r.status] || r.status}`, href: `/compliance/risk-register?risk=${encodeURIComponent(r.id)}` })),
				...d.findings.map((f) => ({ key: f.id, text: `${m.IMPACT_FINDING_CHIP} · ${m.FINDING_SEVERITY_LABELS[f.severity] || f.severity} · ${m.FINDING_STATUS_LABELS[f.status] || f.status}`, href: findingHref(f.id) })),
			]);
		}
		default:
			return null;
	}
}

/**
 * SHIELD: the sections an edit changed, by name. A workflow step (submit,
 * approve…) says what it did itself, and internal fields are never shown.
 */
export function changedSections(action: string, changed: string[]): string[] {
	if (action !== "update") return [];
	const m = getMessage();
	return changed.filter((c) => (SECTION_FIELDS as readonly string[]).includes(c)).map((c) => m.IMPACT_SECTION_NAMES[c] || c);
}

type LinkedNow = { risks: RisksFact["risks"]; findings: RisksFact["findings"] } | null;

/** The risks and findings linked to the asset now, as chips, below the frozen fact. */
function LinkedNowLine({ linked }: { linked: NonNullable<LinkedNow> }) {
	const m = getMessage();
	const chip = `${BADGE} bg-amber-50 text-amber-800 hover:underline dark:bg-amber-950/40 dark:text-amber-300`;
	return (
		<div className="mt-1 flex flex-col gap-1" data-testid="impact-linked-now">
			<span className="text-xs text-stone-600 dark:text-stone-300">{m.IMPACT_LINKED_NOW(linked.risks.length, linked.findings.length)}</span>
			<div className="flex flex-wrap gap-1.5">
				{linked.risks.map((r) => (
					<Link key={r.id} href={`/compliance/risk-register?risk=${encodeURIComponent(r.id)}`} className={chip}>
						{`${m.RISK_CATEGORY_LABELS[r.category] || r.category} · ${m.RISK_LEVEL_LABELS[r.level] || r.level} · ${m.RISK_STATUS_LABELS[r.status] || r.status}`}
					</Link>
				))}
				{linked.findings.map((f) => (
					<Link key={f.id} href={findingHref(f.id)} className={chip}>
						{`${m.IMPACT_FINDING_CHIP} · ${m.FINDING_SEVERITY_LABELS[f.severity] || f.severity} · ${m.FINDING_STATUS_LABELS[f.status] || f.status}`}
					</Link>
				))}
			</div>
		</div>
	);
}

/** The pre-filled facts: each with what it says, where it came from and a link there. Read-only. */
export function FactsPanel({ facts, frozenAt, linkedNow = null }: { facts: ImpactFacts | null; frozenAt: string | null; linkedNow?: LinkedNow }) {
	const m = getMessage();
	if (!facts) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.IMPACT_FACTS_NONE}</p>;
	return (
		<div className="flex flex-col gap-3" data-testid="impact-facts">
			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.IMPACT_FACTS_PERIOD(facts.period.days, reviewDay(facts.period.from), reviewDay(facts.period.to))}
				{" · "}
				{frozenAt ? m.IMPACT_FACTS_FROZEN(onDay(frozenAt)) : m.IMPACT_FACTS_READ(onDay(facts.computedAt))}
			</p>
			{!facts.asset.found ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.IMPACT_FACTS_ASSET_NOT_SEEN}</p> : null}
			<ul className="flex flex-col divide-y divide-stone-100 dark:divide-stone-800">
				{facts.facts.map((f) => (
					<li key={f.id} className="flex flex-col gap-0.5 py-2" data-testid={`impact-fact-${f.id}`}>
						<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
							<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.IMPACT_FACT_LABELS[f.id] || f.id}</span>
							<span className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_FACT_SOURCE(m.IMPACT_FACT_SOURCE_LABELS[f.source] || f.source)}</span>
							<Link href={f.href} className="ml-auto inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400">
								{m.IMPACT_FACT_OPEN}
								<ArrowUpRight className="h-3 w-3" />
							</Link>
						</div>
						<p className={`text-sm ${f.available ? "text-stone-700 dark:text-stone-300" : "text-amber-700 dark:text-amber-400"}`}>{factSummary(f)}</p>
						<FactDetail fact={f} />
						{/* SHIELD: facts are frozen at approval; risks and findings linked since are shown beside them. */}
						{f.id === "risks" && frozenAt && linkedNow && (linkedNow.risks.length || linkedNow.findings.length) ? <LinkedNowLine linked={linkedNow} /> : null}
					</li>
				))}
			</ul>
		</div>
	);
}

export const assessmentLink = assessmentHref;
