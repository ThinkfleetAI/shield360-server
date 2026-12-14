import getMessage from "@/constants/messages";
import type { ReportModel, ReportSection, ReportTone } from "@/lib/platform/governance/evidence-package/report-model";
import type { PostureData } from "@/lib/reports/posture/posture";
import type { ManagedTier } from "@/lib/managed/tiers";

// SHIELD: managed tiers — the monthly managed service report, by tier:
//
//   watch       AI spend and risk (the AI spend & risk report's own
//               sections), and the provider's findings: open, opened in the
//               period by severity, and how fast they were answered
//   guard       + an attack summary (Edge responses, provider actions), the
//               virtual-patch coverage of open known CVEs (the security
//               posture summary's data) and the top attackers Edge acted on
//   guard_plus  + compliance evidence (the approval trail: who approved,
//               declined, undid what) and a quarterly review of the last 90
//               days
//
// Built from data gathered elsewhere (gather.ts), so the sections each tier
// gets are tested without a database. A part that could not be read says so
// rather than reading as zero.

export type FindingStats = {
	open: number;
	acknowledged: number;
	opened: Record<"critical" | "high" | "medium" | "low" | "info", number>;
	withTarget: number;
	metTarget: number;
	overdueNow: number;
	medianResponseMinutes: number | null;
	resolved: number;
	medianResolveMinutes: number | null;
};

export type ActionStats = { requested: number; approved: number; declined: number; expired: number; executed: number; undone: number; reverted: number; failed: number; playbookRuns: number };

export type ManagedReportData = {
	tier: ManagedTier;
	providerName: string;
	organisationName: string;
	environmentName: string;
	period: { key: string; start: Date; end: Date };
	generatedAt: Date;
	/** The AI spend & risk report's sections for the period, or null when it could not be built. */
	spendSections: ReportSection[] | null;
	findings: FindingStats | null;
	actions: ActionStats | null;
	/** guard and up. */
	attacks: { blocked: number; challenged: number; alerted: number } | null;
	posture: PostureData | null;
	attackers: { target: string; actions: number; lastAction: string }[] | null;
	/** guard_plus. */
	evidence: { auditEvents: number; approvals: number; declines: number; undos: number; playbooksActive: number } | null;
	quarter: { findings: FindingStats; actions: ActionStats } | null;
};

/** The AI spend & risk sections a managed report keeps: what AI cost, and the risk. */
export const SPEND_SECTION_IDS = ["spend", "shadow-ai", "accounts", "data-protection", "prompt-injection", "budgets"];

export const TIER_SECTIONS: Record<ManagedTier, string[]> = {
	watch: ["summary", "ai-spend-risk", "findings"],
	guard: ["summary", "ai-spend-risk", "findings", "attacks", "virtual-patching", "top-attackers"],
	guard_plus: ["summary", "ai-spend-risk", "findings", "attacks", "virtual-patching", "top-attackers", "compliance-evidence", "quarterly-review"],
};

const n = (v: number) => (Number(v) || 0).toLocaleString("en-US");
const section = (s: Partial<ReportSection> & Pick<ReportSection, "id" | "title">): ReportSection => ({ summary: null, table: null, list: null, footnote: null, ...s });
const tone = (bad: boolean, warn = false): ReportTone => (bad ? "bad" : warn ? "warn" : "good");

function findingsTable(f: FindingStats) {
	const m = getMessage();
	const pct = f.withTarget ? Math.round((f.metTarget / f.withTarget) * 100) : null;
	return {
		headers: m.POSTURE_HEADERS,
		widths: [3, 1],
		rows: [
			[m.MMR_ROW_OPEN, { text: n(f.open), tone: tone(false, f.open > 0) }],
			[m.MMR_ROW_ACKNOWLEDGED, n(f.acknowledged)],
			[m.MMR_ROW_OPENED_CRITICAL_HIGH, n(f.opened.critical + f.opened.high)],
			[m.MMR_ROW_OPENED_OTHER, n(f.opened.medium + f.opened.low + f.opened.info)],
			[m.MMR_ROW_MET_TARGET, pct === null ? m.MMR_NO_TARGETS : { text: m.MMR_PERCENT(pct, f.metTarget, f.withTarget), tone: tone(pct < 80, pct < 95) }],
			[m.MMR_ROW_OVERDUE_NOW, { text: n(f.overdueNow), tone: tone(f.overdueNow > 0) }],
			[m.MMR_ROW_MEDIAN_RESPONSE, f.medianResponseMinutes === null ? "—" : m.MANAGED_DURATION(f.medianResponseMinutes)],
			[m.MMR_ROW_RESOLVED, n(f.resolved)],
			[m.MMR_ROW_MEDIAN_RESOLVE, f.medianResolveMinutes === null ? "—" : m.MANAGED_DURATION(f.medianResolveMinutes)],
		],
		truncated: null,
	};
}

function actionsRows(a: ActionStats) {
	const m = getMessage();
	return [
		[m.MMR_ROW_ACTIONS_REQUESTED, n(a.requested)],
		[m.MMR_ROW_ACTIONS_EXECUTED, n(a.executed)],
		[m.MMR_ROW_ACTIONS_DECLINED, n(a.declined)],
		[m.MMR_ROW_ACTIONS_EXPIRED, n(a.expired)],
		[m.MMR_ROW_ACTIONS_UNDONE, n(a.undone + a.reverted)],
		[m.MMR_ROW_PLAYBOOK_RUNS, n(a.playbookRuns)],
		[m.MMR_ROW_ACTIONS_FAILED, { text: n(a.failed), tone: tone(false, a.failed > 0) }],
	];
}

export function buildManagedReportModel(data: ManagedReportData): ReportModel {
	const m = getMessage();
	const wanted = new Set(TIER_SECTIONS[data.tier]);
	const sections: ReportSection[] = [];
	const unavailable = (id: string, title: string) => section({ id, title, summary: m.MMR_UNAVAILABLE });

	sections.push(
		section({
			id: "summary",
			title: m.MMR_SECTION_SUMMARY,
			summary: m.MMR_SUMMARY(m.MANAGED_TIER_LABEL[data.tier], data.providerName, data.findings?.open ?? 0),
			list: TIER_SECTIONS[data.tier].filter((id) => id !== "summary").map((id) => m.MMR_SECTION_NAMES[id] ?? id),
		})
	);

	if (data.spendSections) {
		const kept = data.spendSections.filter((s) => SPEND_SECTION_IDS.includes(s.id));
		sections.push(section({ id: "ai-spend-risk", title: m.MMR_SECTION_SPEND, summary: kept.length ? m.MMR_SPEND_SUMMARY : m.MMR_UNAVAILABLE }));
		for (const s of kept) sections.push({ ...s, id: `ai-spend-risk-${s.id}` });
	} else sections.push(unavailable("ai-spend-risk", m.MMR_SECTION_SPEND));

	sections.push(
		data.findings
			? section({ id: "findings", title: m.MMR_SECTION_FINDINGS, summary: m.MMR_FINDINGS_SUMMARY(data.findings.open, data.findings.overdueNow), table: findingsTable(data.findings) })
			: unavailable("findings", m.MMR_SECTION_FINDINGS)
	);

	if (wanted.has("attacks")) {
		const rows = [
			...(data.attacks
				? [
						[m.MMR_ROW_EDGE_BLOCKED, n(data.attacks.blocked)],
						[m.MMR_ROW_EDGE_CHALLENGED, n(data.attacks.challenged)],
						[m.MMR_ROW_EDGE_ALERTED, n(data.attacks.alerted)],
					]
				: []),
			...(data.posture?.alerts ? [[m.POSTURE_ROW_ALERTS_CRITICAL, { text: n(data.posture.alerts.critical), tone: tone(data.posture.alerts.critical > 0) }]] : []),
			...(data.actions ? actionsRows(data.actions) : []),
		];
		sections.push(
			rows.length
				? section({ id: "attacks", title: m.MMR_SECTION_ATTACKS, summary: m.MMR_ATTACKS_SUMMARY(data.attacks?.blocked ?? 0, data.actions?.executed ?? 0), table: { headers: m.POSTURE_HEADERS, widths: [3, 1], rows, truncated: null } })
				: unavailable("attacks", m.MMR_SECTION_ATTACKS)
		);
	}

	if (wanted.has("virtual-patching")) {
		const cves = data.posture?.cves;
		sections.push(
			cves
				? section({
						id: "virtual-patching",
						title: m.MMR_SECTION_VIRTUAL_PATCHING,
						summary: m.MMR_VP_SUMMARY(cves.block + cves.monitor, cves.open),
						table: {
							headers: m.POSTURE_HEADERS,
							widths: [3, 1],
							rows: [
								[m.POSTURE_ROW_OPEN, n(cves.open)],
								[m.POSTURE_ROW_KEV, { text: n(cves.kev), tone: tone(cves.kev > 0) }],
								[m.POSTURE_ROW_BLOCK, n(cves.block)],
								[m.POSTURE_ROW_MONITOR, n(cves.monitor)],
								[m.POSTURE_ROW_UNPROTECTED, { text: n(cves.unprotected), tone: tone(cves.unprotected > 0) }],
								[m.POSTURE_ROW_UPGRADE_ONLY, n(cves.upgradeOnly)],
							],
							truncated: null,
						},
					})
				: unavailable("virtual-patching", m.MMR_SECTION_VIRTUAL_PATCHING)
		);
	}

	if (wanted.has("top-attackers")) {
		sections.push(
			data.attackers
				? section({
						id: "top-attackers",
						title: m.MMR_SECTION_TOP_ATTACKERS,
						summary: data.attackers.length ? m.MMR_ATTACKERS_SUMMARY(data.attackers.length) : m.MMR_ATTACKERS_NONE,
						table: data.attackers.length ? { headers: m.MMR_ATTACKER_HEADERS, widths: [3, 1, 2], rows: data.attackers.map((a) => [a.target, n(a.actions), a.lastAction.slice(0, 10)]), truncated: null } : null,
					})
				: unavailable("top-attackers", m.MMR_SECTION_TOP_ATTACKERS)
		);
	}

	if (wanted.has("compliance-evidence")) {
		const e = data.evidence;
		sections.push(
			e
				? section({
						id: "compliance-evidence",
						title: m.MMR_SECTION_EVIDENCE,
						summary: m.MMR_EVIDENCE_SUMMARY,
						table: {
							headers: m.POSTURE_HEADERS,
							widths: [3, 1],
							rows: [
								[m.MMR_ROW_AUDIT_EVENTS, n(e.auditEvents)],
								[m.MMR_ROW_APPROVALS, n(e.approvals)],
								[m.MMR_ROW_DECLINES, n(e.declines)],
								[m.MMR_ROW_UNDOS, n(e.undos)],
								[m.MMR_ROW_PLAYBOOKS_ACTIVE, n(e.playbooksActive)],
							],
							truncated: null,
						},
					})
				: unavailable("compliance-evidence", m.MMR_SECTION_EVIDENCE)
		);
	}

	if (wanted.has("quarterly-review")) {
		const q = data.quarter;
		sections.push(
			q
				? section({ id: "quarterly-review", title: m.MMR_SECTION_QUARTER, summary: m.MMR_QUARTER_SUMMARY, table: { ...findingsTable(q.findings), rows: [...findingsTable(q.findings).rows, ...actionsRows(q.actions)] } })
				: unavailable("quarterly-review", m.MMR_SECTION_QUARTER)
		);
	}

	return {
		kicker: m.MMR_KICKER,
		title: m.MMR_TITLE(m.MANAGED_TIER_LABEL[data.tier]),
		subtitle: m.CVEI_SUBTITLE(data.organisationName, data.environmentName),
		notice: { title: m.MMR_NOTICE_TITLE, text: m.MMR_NOTICE },
		details: [
			{ label: m.AI_SPEND_RISK_DETAIL_ORGANISATION, value: data.organisationName },
			{ label: m.AI_SPEND_RISK_DETAIL_ENVIRONMENT, value: data.environmentName },
			{ label: m.MANAGED_TIER_FIELD, value: m.MANAGED_TIER_LABEL[data.tier] },
			{ label: m.MMR_DETAIL_PROVIDER, value: data.providerName },
			{ label: m.AI_SPEND_RISK_DETAIL_PERIOD, value: data.period.key },
			{ label: m.AI_SPEND_RISK_DETAIL_GENERATED, value: `${data.generatedAt.toISOString().slice(0, 16).replace("T", " ")} UTC` },
		],
		packageId: `managed-${data.tier}-${data.period.key}`,
		signature: { signed: false, keyId: null, text: "" },
		footer: m.MMR_FOOTER(data.organisationName),
		sections,
	};
}
