import prisma from "@/lib/prisma";
import { licenseRequired } from "@/lib/licensing/required";
import { DEPLOYMENT_SCOPE, planProductionApps, snapshotId, viewOf } from "@/lib/usage/store";
import { MONITORED_EMPLOYEE_MODULES, monthOf, planAllowances, shiftMonth } from "@/lib/usage/shared";
import { TRUE_UP_HISTORY_MONTHS, trueUpView, type TrueUpChannel, type TrueUpTerms, type TrueUpView } from "@/lib/usage/true-up";

// SHIELD: usage true-up — what Settings → True-up reads for one organisation.
// Server only. Unlike the admin banner, a licence or plan that cannot be read
// throws: a true-up page that silently said "no limit" would mislead.

type Resolved = { channel: TrueUpChannel; scope: "organisation" | "deployment"; terms: TrueUpTerms; contractEndsAt: string | null };

const NONE: TrueUpTerms = { source: "none", users: null, apps: null };

async function resolveTerms(organisationId: string): Promise<Resolved> {
	if (licenseRequired()) {
		const { getLicenseStatus } = await import("@/lib/licensing/status");
		const license = (await getLicenseStatus()).license;
		if (!license) return { channel: "self-hosted", scope: "deployment", terms: NONE, contractEndsAt: null };
		// The per-user quantity only: a company-wide headcount is not trued up (lib/usage/true-up.ts).
		const terms: TrueUpTerms = {
			source: license.users || license.apps || license.companyWide ? "license" : "none",
			users: license.users ?? null,
			apps: license.apps ?? null,
			...(license.companyWide ? { companyWide: license.companyWide } : {}),
		};
		return { channel: "self-hosted", scope: "deployment", terms, contractEndsAt: license.expiresAt ?? null };
	}
	const { moduleChannel, entitlementsFor } = await import("@/lib/modules/entitlements");
	if (moduleChannel() !== "hosted") return { channel: null, scope: "organisation", terms: NONE, contractEndsAt: null };
	const { grants } = await entitlementsFor(organisationId);
	// SHIELD: plans (SaaS) — the apps the plan allows, base tier plus add-ons.
	const plan = planAllowances(grants, await planProductionApps(organisationId));
	// The renewal: the soonest period end of a subscription to a module sold per monitored employee.
	const ends = grants
		.filter((grant) => grant.source === "subscription" && MONITORED_EMPLOYEE_MODULES.includes(grant.module) && grant.endsAt)
		.map((grant) => grant.endsAt as string)
		.sort();
	return { channel: "hosted", scope: "organisation", terms: { source: plan.source, users: plan.users, apps: plan.apps }, contractEndsAt: ends[0] ?? null };
}

/** The true-up view for the organisation (its own counts, or the install's where a licence covers it). */
export async function trueUpFor(organisationId: string, now: Date = new Date()): Promise<TrueUpView> {
	const current = monthOf(now);
	const months = Array.from({ length: TRUE_UP_HISTORY_MONTHS }, (_, i) => shiftMonth(current, i));
	const resolved = await resolveTerms(organisationId);
	const own = await prisma.usageSnapshot.findMany({ where: { organisationId, month: { in: months } } });
	const measured =
		resolved.scope === "deployment"
			? await prisma.usageSnapshot.findMany({ where: { id: { in: months.map((month) => snapshotId(DEPLOYMENT_SCOPE, month)) } } })
			: own;
	return trueUpView({
		now,
		channel: resolved.channel,
		scope: resolved.scope,
		terms: resolved.terms,
		months: measured.map(viewOf),
		appMonths: own.map(viewOf),
		contractEndsAt: resolved.contractEndsAt,
	});
}
