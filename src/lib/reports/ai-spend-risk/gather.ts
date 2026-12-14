import prisma from "@/lib/prisma";
import type { MetricParams } from "@/lib/platform/common";
import { environmentName } from "@/lib/platform/governance/report-format";
import { getSpendReport, type SpendReport } from "@/lib/platform/collector/spend-report";
import { financeLedger } from "@/lib/platform/finance/ledger";
import { reconcileSpend } from "@/lib/platform/spend/reconcile";
import { vendorSpend } from "@/lib/platform/spend/read";
import { getInventory } from "@/lib/platform/governance/inventory";
import { listAccountIdentities, summariseAccounts } from "@/lib/platform/ai-accounts/read";
import { getGuardEventsReport } from "@/lib/platform/compliance/guard-events";
import { getInjectionEventsReport } from "@/lib/platform/compliance/injection-events";
import { listCollectorDevices } from "@/lib/platform/collector/enrollment";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import { collectorFeeds } from "@/lib/platform/analyst/checks/data";
import { toFindingViewFor } from "@/lib/platform/analyst/findings";
import { departmentsByUser } from "@/lib/platform/identity/read";
import { consoleLog } from "@/utils/log";
import type { ReportPeriod } from "./period";
import type { AiSpendRiskData, ReportBudget, ReportCoverage, ReportSpend, ReportTools } from "./types";

// SHIELD: the AI spend & risk report's reads. Each section comes from the
// source its own page reads — the cost ledger (the same total as Home,
// Finance and Costs), reconciliation, vendor seats, the AI inventory, AI
// account identity, guard and injection events, budgets, the fleet — and only
// its aggregates are kept: event rows, snippets, masked values and account
// identifiers are dropped here and never reach the report. A source that
// cannot be read leaves its section null; the rest of the report still stands.
//
// One environment (database config): the organisation's data is isolated per
// project database, and the report says which environment it covers.

export type ReportTarget = { organisationId: string; projectId: string; databaseConfigId: string };

/** Days of check-ins with no data before a collector counts as silent (the analyst's auditor uses the same). */
export const SILENT_DAYS = 3;
/** An enrolled device not seen for this long before the period's end is stale. */
export const STALE_DAYS = 7;
const DAY_MS = 86_400_000;

const cents = (v: number) => Math.round((Number(v) || 0) * 100) / 100;

async function settle<T>(what: string, read: Promise<T>): Promise<T | null> {
	try {
		return await read;
	} catch (err) {
		consoleLog(`AI spend & risk report: ${what} could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
		return null;
	}
}

/** The analyst's markdown as plain prose: no headings, emphasis, code or link targets. */
export function plainProse(markdown: string, max = 4_000): string {
	return String(markdown || "")
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^#+\s*/gm, "")
		.replace(/^\s*[-*+]\s+/gm, "• ")
		.replace(/[*_`~]/g, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim()
		.slice(0, max);
}

export function spendSection(report: SpendReport, ledger: Awaited<ReturnType<typeof financeLedger>>, departments: Map<string, string>): ReportSpend {
	const rows = (breakdown: SpendReport["byTool"]) =>
		breakdown.rows
			.filter((r) => r.key && (r.withSubscriptions > 0 || r.responses > 0))
			.map((r) => ({ label: r.key, amount: cents(r.withSubscriptions), responses: r.responses }))
			.sort((a, b) => b.amount - a.amount || b.responses - a.responses);
	const people = report.byPerson.rows.filter((r) => r.key && r.key !== "unknown" && (r.withSubscriptions > 0 || r.responses > 0));
	return {
		total: ledger.total,
		previousTotal: ledger.previousTotal,
		estimated: ledger.estimated,
		billedShare: ledger.billedShare,
		parts: ledger.parts.map((p) => ({ key: p.key, amount: p.amount, basis: p.basis })),
		byVendor: ledger.byVendor.map((v) => ({ label: v.label, amount: v.amount })),
		byTool: rows(report.byTool),
		byModel: rows(report.byModel),
		byTeam: rows(report.byDepartment).filter((r) => r.amount > 0).map(({ label, amount }) => ({ label, amount })),
		topSpenders: people
			.map((r) => ({ key: r.key, department: departments.get(r.key) || "", amount: cents(r.withSubscriptions), responses: r.responses }))
			.filter((r) => r.amount > 0)
			.sort((a, b) => b.amount - a.amount),
		people: people.length,
		unpricedResponses: report.totals.unpricedResponses,
	};
}

/** Types whose names are never listed: a key's name or an agent's may carry a person's or a secret's. */
const UNNAMED_TYPES = new Set(["api_key", "agent"]);

export function toolsSection(inventory: Awaited<ReturnType<typeof getInventory>> | null, report: SpendReport | null): ReportTools | null {
	if (!inventory) return null;
	const s = inventory.summary;
	const unapproved = inventory.assets
		.filter((a) => a.active && !UNNAMED_TYPES.has(a.type) && (a.status === "not_approved" || a.status === "rejected" || a.status === "under_review"))
		.map((a) => ({ name: a.name, type: a.type, vendor: a.vendor, status: a.status, people: Math.max(a.people.length, a.reportedUsers || 0) }))
		.sort((a, b) => b.people - a.people || a.name.localeCompare(b.name));
	const shadow = (report?.shadow?.items || [])
		.filter((item) => item.status === "shadow")
		.map((item) => ({ name: item.name, vendor: item.vendor, people: item.people.length, value: cents(item.value) }))
		.sort((a, b) => b.people - a.people || b.value - a.value);
	return {
		policyEnabled: inventory.policyEnabled,
		total: s.total,
		active: s.active,
		byType: { ...s.byType },
		notApproved: s.notApproved,
		unreviewed: s.unreviewed,
		rejectedInUse: s.rejectedInUse,
		highRisk: s.highRisk,
		unapproved,
		shadow,
	};
}

export function coverageSection(
	devices: Awaited<ReturnType<typeof listCollectorDevices>> | null,
	feeds: Awaited<ReturnType<typeof collectorFeeds>> | null,
	guard: string | null,
	period: ReportPeriod,
	now: Date
): ReportCoverage | null {
	if (!devices) return null;
	const until = Math.min(period.end.getTime(), now.getTime());
	const tally = (kind: string) => {
		const enrolled = devices.filter((d) => d.kind === kind && d.enrolledAt.getTime() <= until && (!d.revokedAt || d.revokedAt.getTime() > period.start.getTime()));
		return {
			enrolled,
			counts: { enrolled: enrolled.length, reporting: enrolled.filter((d) => d.lastSeenAt && d.lastSeenAt.getTime() >= period.start.getTime()).length },
		};
	};
	const machines = tally("machine");
	const browsers = tally("browser");
	const proxies = tally("proxy");
	const stale = [...machines.enrolled, ...browsers.enrolled].filter((d) => !d.revokedAt && (!d.lastSeenAt || d.lastSeenAt.getTime() < until - STALE_DAYS * DAY_MS)).length;
	return {
		machines: machines.counts,
		browsers: browsers.counts,
		proxies: proxies.counts,
		silent: (feeds || []).filter((f) => f.heartbeatDays >= SILENT_DAYS && f.dataRows === 0).length,
		stale,
		guardOn: guard === null ? null : guard !== "off",
	};
}

export async function gatherAiSpendRiskData(
	target: ReportTarget,
	period: ReportPeriod,
	options: { showPeople: boolean; params?: MetricParams; now?: Date }
): Promise<AiSpendRiskData> {
	const now = options.now ?? new Date();
	const tenantId = target.databaseConfigId;
	const window = { start: period.start, end: period.end };
	const zone = period.zone;
	// Read once: the ledger and the reconciliation price the same window's usage.
	const reportRead = getSpendReport(window, tenantId, {}, zone);
	reportRead.catch(() => undefined);
	// Without a request (the monthly email) there is no session for the SDK
	// apps' part of the estimate; that part reads as zero rather than another environment's.
	const params = options.params ?? ({ timeLimit: { start: window.start.toISOString(), end: window.end.toISOString(), type: "CUSTOM" } } as unknown as MetricParams);

	const [names, report, ledger, reconciliation, vendor, inventory, accountRows, guard, injection, budgetRows, devices, feeds, policy, departments, narrativeRow] = await Promise.all([
		settle(
			"names",
			Promise.all([
				prisma.organisation.findUnique({ where: { id: target.organisationId }, select: { name: true } }),
				prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { environment: true, project: { select: { name: true } } } }),
			])
		),
		settle("spend report", reportRead),
		settle("ledger", financeLedger(tenantId, window, zone, { report: reportRead })),
		settle("reconciliation", reconcileSpend(tenantId, window, params, { report: reportRead })),
		settle("vendor seats", vendorSpend(tenantId, window)),
		settle("inventory", getInventory(tenantId, now)),
		// Never decrypted, never priced: only the kind of each account is counted.
		settle("AI accounts", listAccountIdentities(tenantId, { window, limit: 5000 }, { decrypt: () => "", spend: async () => new Map() })),
		settle("data protection", getGuardEventsReport(tenantId, window, {}, zone)),
		settle("prompt injection", getInjectionEventsReport(tenantId, window, {}, zone)),
		settle(
			"budgets",
			prisma.budget.findMany({
				where: { organisationId: target.organisationId, projectId: target.projectId, databaseConfigId: tenantId, enabled: true },
				select: { name: true, scopeType: true, period: true, amountUsd: true, status: true, snapshot: true },
				orderBy: [{ createdAt: "asc" }],
			})
		),
		settle("fleet", listCollectorDevices(tenantId)),
		settle("collector feeds", collectorFeeds(tenantId, window)),
		settle("collector policy", getCollectorPolicy(tenantId)),
		departmentsByUser(tenantId).catch(() => new Map<string, string>()),
		// Only a briefing the analyst wrote (a model was configured), not the template.
		settle(
			"analyst briefing",
			prisma.analystFinding.findFirst({
				where: { databaseConfigId: tenantId, kind: "narrative", provider: { not: null }, createdAt: { gte: period.start, lte: period.end } },
				orderBy: [{ createdAt: "desc" }, { id: "desc" }],
			})
		),
	]);

	const [organisation, config] = names ?? [null, null];
	const budgets: ReportBudget[] | null = budgetRows
		? budgetRows.map((b) => {
				const snapshot = (b.snapshot && typeof b.snapshot === "object" ? b.snapshot : {}) as { spent?: unknown; forecast?: { point?: unknown } | null };
				const spent = Number(snapshot.spent);
				const forecast = Number(snapshot.forecast?.point);
				return {
					name: b.name,
					scopeType: b.scopeType,
					period: b.period,
					amount: Number(b.amountUsd) || 0,
					spent: Number.isFinite(spent) ? cents(spent) : null,
					forecast: Number.isFinite(forecast) ? cents(forecast) : null,
					status: b.status,
				};
			})
		: null;
	const accounts = accountRows ? summariseAccounts(accountRows) : null;
	const narrative = narrativeRow ? toFindingViewFor(narrativeRow as Parameters<typeof toFindingViewFor>[0], options.showPeople) : null;

	return {
		organisationName: organisation?.name || "",
		environmentName: environmentName(config?.project?.name, config?.environment) || tenantId,
		period,
		generatedAt: now,
		currency: ledger?.currency || reconciliation?.currency || "USD",
		spend: report && ledger ? spendSection(report, ledger, departments) : null,
		reconciliation: reconciliation
			? {
					connected: reconciliation.connected,
					api: reconciliation.api,
					byVendor: reconciliation.byVendor.map((v) => ({ label: v.label, actual: v.actual, estimate: v.estimate, variance: v.variance, variancePct: v.variancePct })),
					reasons: { ...reconciliation.reasons },
				}
			: null,
		seats:
			vendor || report
				? {
						products: (vendor?.seats || []).map((s) => ({ product: s.product, assigned: s.assigned, active30: s.active30, idle: s.idle, unknown: s.unknown, monthlyCost: cents(s.monthlyCost) })),
						idleSeats: (vendor?.seats || []).reduce((n, s) => n + (Number(s.idle) || 0), 0),
						idleMonthlyCost: cents((vendor?.idleSeats || []).reduce((n, s) => n + (Number(s.monthlyCost) || 0), 0)),
						unassignedSeatCost: cents(report?.totals.unassignedSeatCost ?? 0),
					}
				: null,
		tools: toolsSection(inventory, report),
		accounts: accounts
			? {
					total: accounts.total,
					company: accounts.company,
					personal: accounts.personal,
					otherOrg: accounts.otherOrg,
					unknown: accounts.unknown,
					riskPeople: accounts.riskPeople,
					riskMachines: accounts.riskMachines,
					byTool: Object.entries(accounts.byTool)
						.map(([tool, c]) => ({ tool, personal: c.personal, otherOrg: c.otherOrg }))
						.sort((a, b) => b.personal + b.otherOrg - (a.personal + a.otherOrg) || a.tool.localeCompare(b.tool)),
				}
			: null,
		dataProtection: guard
			? {
					events: guard.summary.events,
					blocked: guard.summary.blocked,
					redacted: guard.summary.redacted,
					warned: guard.summary.warned,
					warnedSent: guard.summary.warnedSent,
					people: guard.summary.people,
					byKind: guard.byKind.map((k) => ({ kind: k.kind, events: k.events, blocked: k.blocked })),
				}
			: null,
		injection: injection
			? {
					events: injection.summary.events,
					blocked: injection.summary.blocked,
					warned: injection.summary.warned,
					unenforced: injection.summary.unenforced,
					byCategory: injection.byCategory.map((c) => ({ category: c.category, events: c.events, blocked: c.blocked })),
				}
			: null,
		budgets,
		coverage: coverageSection(devices, feeds, policy ? String(policy.agentGuard || "off") : null, period, now),
		narrative: narrative && narrative.summary ? { text: plainProse(narrative.summary), writtenAt: narrative.createdAt } : null,
	};
}
