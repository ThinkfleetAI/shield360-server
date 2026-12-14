import getMessage from "@/constants/messages";
import type { ReportCell, ReportModel, ReportSection, ReportTone } from "@/lib/platform/governance/evidence-package/report-model";
import { localDay } from "@/lib/budgets/period";
import { recommend, type Priority, type Recommendation } from "./recommendations";
import type { AiSpendRiskData } from "./types";

// SHIELD: the AI spend & risk report as structured content — the evidence
// package's report model (report-model.ts), so the same two renderers draw
// it as a PDF (pdfkit, page numbers, contents) and as one HTML page, saying
// the same things in the same order.
//
// Pure: everything it says comes from the data it is given. People in the
// top spenders and in per-person budgets are pseudonymised ("Person 1") unless
// `showPeople` is set; the scheduled email never sets it.

export type ModelOptions = { showPeople: boolean };

/** Rows a breakdown table shows. */
export const TABLE_ROWS = { breakdown: 10, spenders: 10, tools: 25, budgets: 50, kinds: 15 } as const;

const PRIORITY_TONES: Record<Priority, ReportTone> = { high: "bad", medium: "warn", low: "neutral" };
const BUDGET_TONES: Record<string, ReportTone> = { over: "bad", at_risk: "warn", on_track: "good", no_data: "neutral" };

export function moneyIn(currency: string) {
	return (v: number) => {
		const value = Number(v) || 0;
		const text = Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
		const sign = value < 0 ? "-" : "";
		return currency === "USD" ? `${sign}$${text}` : `${sign}${text} ${currency}`;
	};
}

const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;
const count = (n: number) => (Number(n) || 0).toLocaleString("en-US");

/** A kind of data ("api_key") as a reader names it ("Api key"). */
export function kindName(kind: string): string {
	const text = String(kind || "").replace(/[-_]+/g, " ").trim();
	return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** The period in words: "1 October 2026 to 31 October 2026 (Europe/London)". */
export function periodLabel(data: Pick<AiSpendRiskData, "period">): string {
	const m = getMessage();
	const { period } = data;
	const format = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: period.zone });
	const range = `${format(period.start)} – ${format(period.end)}`;
	return period.kind === "last30" ? m.AI_SPEND_RISK_PERIOD_LAST30(range, period.zone) : m.AI_SPEND_RISK_PERIOD_MONTH(range, period.zone);
}

export function buildAiSpendRiskModel(data: AiSpendRiskData, options: ModelOptions): { model: ReportModel; recommendations: Recommendation[] } {
	const m = getMessage();
	const money = moneyIn(data.currency || "USD");
	const section = (s: Partial<ReportSection> & Pick<ReportSection, "id" | "title">): ReportSection => ({ summary: null, table: null, list: null, footnote: null, ...s });
	const unavailable = (id: string, title: string) => section({ id, title, summary: m.AI_SPEND_RISK_UNAVAILABLE });
	const recommendations = recommend(data, money);
	const { spend, reconciliation, seats, tools, accounts, dataProtection, injection, budgets, coverage } = data;

	// People are numbered in the order they appear, highest spend first.
	const alias = new Map<string, string>();
	const person = (key: string) => {
		if (options.showPeople) return key;
		const known = alias.get(key.toLowerCase());
		if (known) return known;
		const next = m.AI_SPEND_RISK_PERSON(alias.size + 1);
		alias.set(key.toLowerCase(), next);
		return next;
	};

	const change = spend && spend.previousTotal !== null && spend.previousTotal > 0 ? spend.total / spend.previousTotal - 1 : null;
	const sections: ReportSection[] = [];

	// 1. Executive summary
	sections.push(
		section({
			id: "summary",
			title: m.AI_SPEND_RISK_SECTION_SUMMARY,
			summary: spend
				? m.AI_SPEND_RISK_SUMMARY_TEXT({
						total: money(spend.total),
						change: change === null ? null : `${change >= 0 ? "+" : ""}${pct(change)}`,
						previous: spend.previousTotal === null ? null : money(spend.previousTotal),
						billed: pct(spend.billedShare),
						people: spend.people,
						findings: recommendations.length,
					})
				: m.AI_SPEND_RISK_UNAVAILABLE,
			table: {
				headers: [m.AI_SPEND_RISK_COL_FINDING, m.AI_SPEND_RISK_COL_PRIORITY],
				widths: [6, 1.2],
				rows: recommendations.slice(0, 5).map((r): ReportCell[] => [r.finding, { text: m.AI_SPEND_RISK_PRIORITY_LABELS[r.priority], tone: PRIORITY_TONES[r.priority] }]),
				truncated: null,
			},
			footnote: recommendations.length ? null : m.AI_SPEND_RISK_NO_FINDINGS,
		})
	);

	// 2. Spend: by tool, model, team, and the top spenders
	if (!spend) {
		sections.push(unavailable("spend", m.AI_SPEND_RISK_SECTION_SPEND));
	} else {
		const breakdown = (rows: { label: string; amount: number; responses?: number }[], withResponses: boolean) => ({
			rows: rows.slice(0, TABLE_ROWS.breakdown).map((r): ReportCell[] => [
				r.label,
				money(r.amount),
				spend.total > 0 ? pct(r.amount / spend.total) : "",
				...(withResponses ? [count(r.responses ?? 0)] : []),
			]),
			truncated: rows.length > TABLE_ROWS.breakdown ? m.AI_SPEND_RISK_ROWS_SHOWN(TABLE_ROWS.breakdown, rows.length) : null,
		});
		sections.push(
			section({
				id: "spend",
				title: m.AI_SPEND_RISK_SECTION_SPEND,
				summary: m.AI_SPEND_RISK_SPEND_SUMMARY(money(spend.total), money(spend.estimated)),
				table: {
					headers: [m.AI_SPEND_RISK_COL_PART, m.AI_SPEND_RISK_COL_BASIS, m.AI_SPEND_RISK_COL_AMOUNT],
					widths: [3, 2, 1.5],
					rows: spend.parts.map((p): ReportCell[] => [
						m.FINANCE_PART_LABELS[p.key] ?? p.key,
						{ text: m.FINANCE_BASIS_LABELS[p.basis] ?? p.basis, tone: p.basis === "estimate" ? "warn" : "neutral" },
						money(p.amount),
					]),
					truncated: null,
				},
				footnote: m.AI_SPEND_RISK_SPEND_FOOTNOTE,
			}),
			section({
				id: "spend-tools",
				title: m.AI_SPEND_RISK_SECTION_TOOLS_SPEND,
				table: { headers: [m.AI_SPEND_RISK_COL_TOOL, m.AI_SPEND_RISK_COL_AMOUNT, m.AI_SPEND_RISK_COL_SHARE, m.AI_SPEND_RISK_COL_RESPONSES], widths: [3, 1.5, 1, 1.2], ...breakdown(spend.byTool, true) },
				footnote: m.AI_SPEND_RISK_COLLECTOR_FOOTNOTE,
			}),
			section({
				id: "spend-models",
				title: m.AI_SPEND_RISK_SECTION_MODELS,
				table: { headers: [m.AI_SPEND_RISK_COL_MODEL, m.AI_SPEND_RISK_COL_AMOUNT, m.AI_SPEND_RISK_COL_SHARE, m.AI_SPEND_RISK_COL_RESPONSES], widths: [3, 1.5, 1, 1.2], ...breakdown(spend.byModel, true) },
			}),
			section({
				id: "spend-teams",
				title: m.AI_SPEND_RISK_SECTION_TEAMS,
				summary: spend.byTeam.length ? null : m.AI_SPEND_RISK_NO_TEAMS,
				table: spend.byTeam.length
					? { headers: [m.AI_SPEND_RISK_COL_TEAM, m.AI_SPEND_RISK_COL_AMOUNT, m.AI_SPEND_RISK_COL_SHARE], widths: [3, 1.5, 1], ...breakdown(spend.byTeam, false) }
					: null,
			}),
			section({
				id: "top-spenders",
				title: m.AI_SPEND_RISK_SECTION_SPENDERS,
				summary: options.showPeople ? null : m.AI_SPEND_RISK_PSEUDONYMISED,
				table: {
					headers: [m.AI_SPEND_RISK_COL_PERSON, m.AI_SPEND_RISK_COL_TEAM, m.AI_SPEND_RISK_COL_AMOUNT, m.AI_SPEND_RISK_COL_RESPONSES],
					widths: [2.5, 2.5, 1.5, 1.2],
					rows: spend.topSpenders.slice(0, TABLE_ROWS.spenders).map((p): ReportCell[] => [person(p.key), p.department || m.AI_SPEND_RISK_NO_TEAM, money(p.amount), count(p.responses)]),
					truncated: null,
				},
			})
		);
	}

	// 3. Vendor reconciliation
	if (!reconciliation) {
		sections.push(unavailable("reconciliation", m.AI_SPEND_RISK_SECTION_RECONCILIATION));
	} else if (!reconciliation.connected) {
		sections.push(section({ id: "reconciliation", title: m.AI_SPEND_RISK_SECTION_RECONCILIATION, summary: m.AI_SPEND_RISK_CONNECT_VENDORS }));
	} else {
		const r = reconciliation.reasons;
		const reasons = [
			r.unseenKeySpend > 0 ? m.AI_SPEND_RISK_REASON_UNSEEN_KEYS(money(r.unseenKeySpend), r.unseenKeys) : "",
			r.unkeyedSpend > 0 ? m.AI_SPEND_RISK_REASON_UNKEYED(money(r.unkeyedSpend)) : "",
			r.unpricedResponses > 0 ? m.AI_SPEND_RISK_REASON_UNPRICED(r.unpricedResponses) : "",
			r.untrackedValue > 0 ? m.AI_SPEND_RISK_REASON_UNTRACKED(money(r.untrackedValue)) : "",
			r.unknownKeys > 0 ? m.AI_SPEND_RISK_REASON_UNKNOWN_KEYS(r.unknownKeys) : "",
		].filter(Boolean);
		const variance = (v: number, p: number | null): ReportCell => {
			const text = `${money(v)}${p === null ? "" : ` (${p >= 0 ? "+" : ""}${pct(p)})`}`;
			return { text, tone: p !== null && Math.abs(p) >= 0.1 ? "warn" : "neutral" };
		};
		sections.push(
			section({
				id: "reconciliation",
				title: m.AI_SPEND_RISK_SECTION_RECONCILIATION,
				summary: m.AI_SPEND_RISK_RECONCILIATION_SUMMARY(money(reconciliation.api.actual), money(reconciliation.api.estimate)),
				table: {
					headers: [m.AI_SPEND_RISK_COL_VENDOR, m.AI_SPEND_RISK_COL_BILLED, m.AI_SPEND_RISK_COL_ESTIMATE, m.AI_SPEND_RISK_COL_VARIANCE],
					widths: [2.5, 1.5, 1.5, 2],
					rows: [
						...reconciliation.byVendor.map((v): ReportCell[] => [v.label, money(v.actual), money(v.estimate), variance(v.variance, v.variancePct)]),
						[m.AI_SPEND_RISK_TOTAL, money(reconciliation.api.actual), money(reconciliation.api.estimate), variance(reconciliation.api.variance, reconciliation.api.variancePct)],
					],
					truncated: null,
				},
				footnote: reasons.length ? `${m.AI_SPEND_RISK_REASONS} ${reasons.join(" ")}` : m.AI_SPEND_RISK_NO_REASONS,
			})
		);
	}

	// 4. Subscriptions and idle seats
	if (!seats) {
		sections.push(unavailable("seats", m.AI_SPEND_RISK_SECTION_SEATS));
	} else {
		sections.push(
			section({
				id: "seats",
				title: m.AI_SPEND_RISK_SECTION_SEATS,
				summary: m.AI_SPEND_RISK_SEATS_SUMMARY(seats.idleSeats, money(seats.idleMonthlyCost), money(seats.unassignedSeatCost)),
				table: seats.products.length
					? {
							headers: [m.AI_SPEND_RISK_COL_SUBSCRIPTION, m.AI_SPEND_RISK_COL_ASSIGNED, m.AI_SPEND_RISK_COL_ACTIVE, m.AI_SPEND_RISK_COL_IDLE, m.AI_SPEND_RISK_COL_UNKNOWN, m.AI_SPEND_RISK_COL_MONTHLY],
							widths: [3, 1, 1, 1, 1, 1.4],
							rows: seats.products.map((p): ReportCell[] => [
								p.product,
								count(p.assigned),
								count(p.active30),
								{ text: count(p.idle), tone: p.idle > 0 ? "warn" : "neutral" },
								count(p.unknown),
								money(p.monthlyCost),
							]),
							truncated: null,
						}
					: null,
				footnote: seats.products.length ? m.AI_SPEND_RISK_SEATS_FOOTNOTE : m.AI_SPEND_RISK_NO_SEATS,
			})
		);
	}

	// 5. AI tools discovered, and shadow AI
	if (!tools) {
		sections.push(unavailable("tools", m.AI_SPEND_RISK_SECTION_TOOLS));
	} else {
		sections.push(
			section({
				id: "tools",
				title: m.AI_SPEND_RISK_SECTION_TOOLS,
				summary: m.AI_SPEND_RISK_TOOLS_SUMMARY(tools.active, tools.total, tools.notApproved, tools.rejectedInUse, tools.unreviewed, tools.highRisk),
				table: tools.unapproved.length
					? {
							headers: [m.AI_SPEND_RISK_COL_TOOL, m.AI_SPEND_RISK_COL_TYPE, m.AI_SPEND_RISK_COL_VENDOR, m.AI_SPEND_RISK_COL_STATUS, m.AI_SPEND_RISK_COL_PEOPLE],
							widths: [2.6, 1.3, 1.6, 1.5, 0.9],
							rows: tools.unapproved.slice(0, TABLE_ROWS.tools).map((t): ReportCell[] => [
								t.name,
								m.INVENTORY_TYPE_LABELS[t.type] ?? t.type,
								t.vendor,
								{ text: m.INVENTORY_STATUS_LABELS[t.status] ?? t.status, tone: t.status === "rejected" ? "bad" : "warn" },
								count(t.people),
							]),
							truncated: tools.unapproved.length > TABLE_ROWS.tools ? m.AI_SPEND_RISK_ROWS_SHOWN(TABLE_ROWS.tools, tools.unapproved.length) : null,
						}
					: null,
				footnote: tools.policyEnabled ? null : m.AI_SPEND_RISK_NO_APPROVED_LIST,
			}),
			section({
				id: "shadow-ai",
				title: m.AI_SPEND_RISK_SECTION_SHADOW,
				summary: tools.shadow.length ? m.AI_SPEND_RISK_SHADOW_SUMMARY(tools.shadow.length) : m.AI_SPEND_RISK_NO_SHADOW,
				table: tools.shadow.length
					? {
							headers: [m.AI_SPEND_RISK_COL_TOOL, m.AI_SPEND_RISK_COL_VENDOR, m.AI_SPEND_RISK_COL_PEOPLE, m.AI_SPEND_RISK_COL_LIST_VALUE],
							widths: [3, 2, 1, 1.5],
							rows: tools.shadow.slice(0, TABLE_ROWS.tools).map((s): ReportCell[] => [s.name, s.vendor, count(s.people), s.value > 0 ? money(s.value) : ""]),
							truncated: tools.shadow.length > TABLE_ROWS.tools ? m.AI_SPEND_RISK_ROWS_SHOWN(TABLE_ROWS.tools, tools.shadow.length) : null,
						}
					: null,
			})
		);
	}

	// 6. Personal AI accounts on company machines
	if (!accounts) {
		sections.push(unavailable("accounts", m.AI_SPEND_RISK_SECTION_ACCOUNTS));
	} else {
		sections.push(
			section({
				id: "accounts",
				title: m.AI_SPEND_RISK_SECTION_ACCOUNTS,
				summary: m.AI_SPEND_RISK_ACCOUNTS_SUMMARY(accounts.total, accounts.company, accounts.personal, accounts.otherOrg, accounts.unknown, accounts.riskPeople, accounts.riskMachines),
				table: accounts.byTool.length
					? {
							headers: [m.AI_SPEND_RISK_COL_TOOL, m.AI_SPEND_RISK_COL_PERSONAL, m.AI_SPEND_RISK_COL_OTHER_ORG],
							widths: [3, 1.2, 1.2],
							rows: accounts.byTool.map((t): ReportCell[] => [t.tool, count(t.personal), count(t.otherOrg)]),
							truncated: null,
						}
					: null,
				footnote: m.AI_SPEND_RISK_ACCOUNTS_FOOTNOTE,
			})
		);
	}

	// 7. Data protection and prompt injection: counts by kind, never content
	if (!dataProtection) {
		sections.push(unavailable("data-protection", m.AI_SPEND_RISK_SECTION_DATA));
	} else {
		sections.push(
			section({
				id: "data-protection",
				title: m.AI_SPEND_RISK_SECTION_DATA,
				summary: m.AI_SPEND_RISK_DATA_SUMMARY(dataProtection.events, dataProtection.blocked, dataProtection.redacted, dataProtection.warned, dataProtection.warnedSent, dataProtection.people),
				table: dataProtection.byKind.length
					? {
							headers: [m.AI_SPEND_RISK_COL_KIND, m.AI_SPEND_RISK_COL_EVENTS, m.AI_SPEND_RISK_COL_BLOCKED],
							widths: [3, 1, 1],
							rows: dataProtection.byKind.slice(0, TABLE_ROWS.kinds).map((k): ReportCell[] => [kindName(k.kind), count(k.events), count(k.blocked)]),
							truncated: null,
						}
					: null,
				footnote: m.AI_SPEND_RISK_COUNTS_ONLY,
			})
		);
	}
	if (!injection) {
		sections.push(unavailable("prompt-injection", m.AI_SPEND_RISK_SECTION_INJECTION));
	} else {
		sections.push(
			section({
				id: "prompt-injection",
				title: m.AI_SPEND_RISK_SECTION_INJECTION,
				summary: m.AI_SPEND_RISK_INJECTION_SUMMARY(injection.events, injection.blocked, injection.warned, injection.unenforced),
				table: injection.byCategory.length
					? {
							headers: [m.AI_SPEND_RISK_COL_CATEGORY, m.AI_SPEND_RISK_COL_EVENTS, m.AI_SPEND_RISK_COL_BLOCKED],
							widths: [3, 1, 1],
							rows: injection.byCategory.slice(0, TABLE_ROWS.kinds).map((c): ReportCell[] => [m.INJECTION_CATEGORY_LABELS[c.category] ?? kindName(c.category), count(c.events), count(c.blocked)]),
							truncated: null,
						}
					: null,
				footnote: m.AI_SPEND_RISK_COUNTS_ONLY,
			})
		);
	}

	// 8. Budgets
	if (!budgets) {
		sections.push(unavailable("budgets", m.AI_SPEND_RISK_SECTION_BUDGETS));
	} else {
		let personBudgets = 0;
		sections.push(
			section({
				id: "budgets",
				title: m.AI_SPEND_RISK_SECTION_BUDGETS,
				summary: budgets.length ? m.AI_SPEND_RISK_BUDGETS_SUMMARY(budgets.length, budgets.filter((b) => b.status === "over").length, budgets.filter((b) => b.status === "at_risk").length) : m.AI_SPEND_RISK_NO_BUDGETS,
				table: budgets.length
					? {
							headers: [m.AI_SPEND_RISK_COL_BUDGET, m.AI_SPEND_RISK_COL_PERIOD, m.AI_SPEND_RISK_COL_AMOUNT, m.AI_SPEND_RISK_COL_SPENT, m.AI_SPEND_RISK_COL_FORECAST, m.AI_SPEND_RISK_COL_STATUS],
							widths: [2.6, 1.1, 1.2, 1.2, 1.2, 1.2],
							rows: budgets.slice(0, TABLE_ROWS.budgets).map((b): ReportCell[] => [
								// A budget on one person may be named after them.
								b.scopeType === "person" && !options.showPeople ? m.AI_SPEND_RISK_PERSON_BUDGET(++personBudgets) : b.name,
								m.AI_SPEND_RISK_BUDGET_PERIODS[b.period] ?? b.period,
								money(b.amount),
								b.spent === null ? "" : money(b.spent),
								b.forecast === null ? "" : money(b.forecast),
								{ text: m.AI_SPEND_RISK_BUDGET_STATUS[b.status] ?? b.status, tone: BUDGET_TONES[b.status] ?? "neutral" },
							]),
							truncated: budgets.length > TABLE_ROWS.budgets ? m.AI_SPEND_RISK_ROWS_SHOWN(TABLE_ROWS.budgets, budgets.length) : null,
						}
					: null,
				footnote: budgets.length ? m.AI_SPEND_RISK_BUDGETS_FOOTNOTE : null,
			})
		);
	}

	// 9. Coverage
	if (!coverage) {
		sections.push(unavailable("coverage", m.AI_SPEND_RISK_SECTION_COVERAGE));
	} else {
		const row = (label: string, c: { enrolled: number; reporting: number }): ReportCell[] => [
			label,
			count(c.enrolled),
			{ text: count(c.reporting), tone: c.enrolled > 0 && c.reporting < c.enrolled ? "warn" : "neutral" },
		];
		sections.push(
			section({
				id: "coverage",
				title: m.AI_SPEND_RISK_SECTION_COVERAGE,
				summary: m.AI_SPEND_RISK_COVERAGE_SUMMARY(coverage.silent, coverage.stale),
				table: {
					headers: [m.AI_SPEND_RISK_COL_SOURCE, m.AI_SPEND_RISK_COL_ENROLLED, m.AI_SPEND_RISK_COL_REPORTING],
					widths: [3, 1.2, 1.2],
					rows: [row(m.AI_SPEND_RISK_SOURCE_MACHINES, coverage.machines), row(m.AI_SPEND_RISK_SOURCE_BROWSERS, coverage.browsers), row(m.AI_SPEND_RISK_SOURCE_PROXIES, coverage.proxies)],
					truncated: null,
				},
				footnote: coverage.guardOn === null ? null : coverage.guardOn ? m.AI_SPEND_RISK_GUARD_ON : m.AI_SPEND_RISK_GUARD_OFF,
			})
		);
	}

	// 10. Recommendations
	sections.push(
		section({
			id: "recommendations",
			title: m.AI_SPEND_RISK_SECTION_RECOMMENDATIONS,
			summary: recommendations.length ? m.AI_SPEND_RISK_RECOMMENDATIONS_SUMMARY : m.AI_SPEND_RISK_NO_FINDINGS,
			table: recommendations.length
				? {
						headers: [m.AI_SPEND_RISK_COL_PRIORITY, m.AI_SPEND_RISK_COL_ACTION, m.AI_SPEND_RISK_COL_WHY],
						widths: [1.1, 3.4, 3.4],
						rows: recommendations.map((r): ReportCell[] => [{ text: m.AI_SPEND_RISK_PRIORITY_LABELS[r.priority], tone: PRIORITY_TONES[r.priority] }, r.action, r.finding]),
						truncated: null,
					}
				: null,
		})
	);

	// 11. The analyst's word on it, only when the analyst wrote one
	if (data.narrative) {
		sections.push(
			section({
				id: "analyst",
				title: m.AI_SPEND_RISK_SECTION_ANALYST,
				summary: data.narrative.text,
				footnote: m.AI_SPEND_RISK_ANALYST_FOOTNOTE(data.narrative.writtenAt.slice(0, 10)),
			})
		);
	}

	// 12. About this report
	sections.push(
		section({
			id: "about",
			title: m.AI_SPEND_RISK_SECTION_ABOUT,
			summary: m.AI_SPEND_RISK_ABOUT,
			footnote: options.showPeople ? m.AI_SPEND_RISK_ABOUT_NAMED : m.AI_SPEND_RISK_ABOUT_PSEUDONYMISED,
		})
	);

	const period = periodLabel(data);
	const start = localDay(data.period.start, data.period.zone);
	const end = localDay(data.period.end, data.period.zone);
	const model: ReportModel = {
		kicker: m.AI_SPEND_RISK_KICKER,
		title: m.AI_SPEND_RISK_TITLE,
		subtitle: m.AI_SPEND_RISK_SUBTITLE(data.organisationName, period),
		notice: { title: m.AI_SPEND_RISK_NOTICE_TITLE, text: m.AI_SPEND_RISK_NOTICE },
		details: [
			{ label: m.AI_SPEND_RISK_DETAIL_ORGANISATION, value: data.organisationName },
			{ label: m.AI_SPEND_RISK_DETAIL_ENVIRONMENT, value: data.environmentName },
			{ label: m.AI_SPEND_RISK_DETAIL_PERIOD, value: period },
			...(spend ? [{ label: m.AI_SPEND_RISK_DETAIL_SPEND, value: money(spend.total) }] : []),
			...(change === null ? [] : [{ label: m.AI_SPEND_RISK_DETAIL_CHANGE, value: `${change >= 0 ? "+" : ""}${pct(change)}`, tone: (change >= 0.25 ? "warn" : "neutral") as ReportTone }]),
			{ label: m.AI_SPEND_RISK_DETAIL_FINDINGS, value: String(recommendations.length), tone: recommendations.some((r) => r.priority === "high") ? "bad" : recommendations.length ? "warn" : "good" },
			{ label: m.AI_SPEND_RISK_DETAIL_GENERATED, value: `${data.generatedAt.toISOString().slice(0, 16).replace("T", " ")} UTC` },
		],
		packageId: `ai-spend-risk-${start}-${end}`,
		signature: { signed: false, keyId: null, text: "" },
		footer: m.AI_SPEND_RISK_FOOTER(data.organisationName, start, end),
		sections,
	};
	return { model, recommendations };
}
