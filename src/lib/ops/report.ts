import getMessage from "@/constants/messages";
import { managedProvider } from "@/lib/managed/providers";
import { isManagedTier } from "@/lib/managed/tiers";
import { opsProviderKey } from "@/lib/ops/config";
import { OpsError } from "@/lib/ops/customers";
import type { ManagedReportData } from "@/lib/reports/managed/managed-report";
import type { PostureData } from "@/lib/reports/posture/posture";

// SHIELD: operator console — the monthly managed service report for one
// customer, from the counts its relay sent (OpsCustomerMonth) and its latest
// CVE exposure, built by the same model as the report a customer generates
// in its own report center (lib/reports/managed/managed-report.ts). The
// sections the relay never carries (AI spend detail, attackers' addresses,
// the audit trail's detail) read "unavailable": that detail stays in the
// customer's install, where staff can read it under a provider grant.

const db = async () => (await import("@/lib/prisma")).default;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The report's data from what the console holds. Pure. */
export function opsReportData(input: { name: string; tier: string | null; month: string; data: Record<string, unknown>; snapshot: Record<string, unknown>; now: Date; providerName: string }): ManagedReportData {
	const m = getMessage();
	const tier = isManagedTier(input.tier) ? input.tier : "watch";
	const [year, mon] = input.month.split("-").map(Number);
	const start = new Date(Date.UTC(year, mon - 1, 1));
	const end = new Date(Date.UTC(year, mon, 1));
	const cves = Array.isArray(input.snapshot.cves) ? (input.snapshot.cves as Record<string, number>[]) : [];
	const total = (field: string) => cves.reduce((sum, c) => sum + (Number(c[field]) || 0), 0);
	const posture: PostureData | null =
		tier !== "watch" && cves.length
			? {
					organisationName: input.name,
					environmentName: m.OPS_ALL_ENVIRONMENTS,
					generatedAt: input.now,
					windowDays: 30,
					cves: { open: total("open"), kev: total("kev"), critical: total("critical"), high: total("high"), unprotected: total("unprotected"), monitor: total("monitor"), block: total("block"), upgradeOnly: total("upgradeOnly") },
					impacts: { found: total("impactsFound"), notified: 0 },
					alerts: null,
					findings: null,
					unavailable: [],
				}
			: null;
	return {
		tier,
		providerName: input.providerName,
		organisationName: input.name,
		environmentName: m.OPS_ALL_ENVIRONMENTS,
		period: { key: input.month, start, end },
		generatedAt: input.now,
		spendSections: null,
		findings: isObject(input.data.findings) ? (input.data.findings as ManagedReportData["findings"]) : null,
		actions: isObject(input.data.actions) ? (input.data.actions as ManagedReportData["actions"]) : null,
		attacks: tier !== "watch" && isObject(input.data.attacks) ? (input.data.attacks as ManagedReportData["attacks"]) : null,
		posture,
		attackers: null,
		evidence: null,
		quarter: null,
	};
}

/** The report as a standalone HTML page, and its file name. */
export async function buildOpsReport(customerId: string, month: string, now = new Date()): Promise<{ html: string; fileName: string }> {
	if (!MONTH.test(month)) throw new OpsError("invalid", 400);
	const prisma = await db();
	const [customer, row] = await Promise.all([
		prisma.opsCustomer.findUnique({ where: { id: customerId }, select: { id: true, name: true, tier: true, snapshot: true } }),
		prisma.opsCustomerMonth.findUnique({ where: { customerId_month: { customerId, month } }, select: { data: true } }),
	]);
	if (!customer) throw new OpsError("not_found", 404);
	if (!row) throw new OpsError("no_data", 404);
	const providerName = managedProvider(opsProviderKey())?.name ?? opsProviderKey();
	const data = opsReportData({ name: customer.name, tier: customer.tier, month, data: isObject(row.data) ? row.data : {}, snapshot: isObject(customer.snapshot) ? customer.snapshot : {}, now, providerName });
	const { buildManagedReportModel } = await import("@/lib/reports/managed/managed-report");
	const { renderReportHtml } = await import("@/lib/platform/governance/evidence-package/report");
	const html = renderReportHtml(buildManagedReportModel(data));
	const slug = customer.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "customer";
	return { html, fileName: `managed-report-${slug}-${month}.html` };
}
