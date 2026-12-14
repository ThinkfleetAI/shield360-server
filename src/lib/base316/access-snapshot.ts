import prisma from "@/lib/prisma";
import { usesBase316 } from "@/lib/base316/config";
import { planSnapshot, touchOrganisationActivity } from "@/lib/base316/plan-record";
import { SOLD_FEATURES, planIncludes } from "@/lib/base316/plans";
import type { EnterpriseFeatureAccessSnapshot } from "@/lib/enterprise-feature-access";

// What the hosted app shows as included, for the current organisation. Sent
// from the server layout to the client provider, so the sidebar and pages can
// show locks and limits without asking again. Presentation only: every route
// enforces its own feature and limit checks.

export async function hostedAccessSnapshot(): Promise<EnterpriseFeatureAccessSnapshot | null> {
	if (!usesBase316()) return null;
	const { getCurrentUser } = await import("@/lib/session");
	const user = await getCurrentUser();
	if (!user?.id) return null;

	const membership = await prisma.organisationUser.findFirst({
		where: { userId: user.id, isCurrent: true },
		select: { role: true, organisation: { select: { id: true, name: true } } },
	});
	const organisation = membership?.organisation;
	if (!organisation) return null;

	// Somebody looking at the app is the activity idle cleanup counts.
	await touchOrganisationActivity(organisation.id);

	const { isDemoOrganisationId } = await import("@/lib/demo/config");
	if (isDemoOrganisationId(organisation.id)) return null;

	const snapshot = await planSnapshot(organisation.id);
	if (!snapshot) return null;

	// SHIELD: product modules — a feature also needs its module.
	const { entitlementsFor } = await import("@/lib/modules/entitlements");
	const entitlements = await entitlementsFor(organisation.id);
	const holds = (module: string) => module === "core" || !entitlements.known || (entitlements.modules as string[]).includes(module);
	// A discovery feature also counts at the module's read-only discovery tier.
	const reaches = (feature: (typeof SOLD_FEATURES)[number]) =>
		holds(feature.module) || (Boolean(feature.discovery) && (entitlements.discover as string[]).includes(feature.module));

	const access: Record<string, boolean> = {};
	const locked: string[] = [];
	for (const feature of SOLD_FEATURES) {
		const included = planIncludes(snapshot.effectivePlan, feature.id, snapshot.saasTier, snapshot.saasCatalog) !== false && reaches(feature);
		access[feature.id] = included;
		if (!included) locked.push(...(feature.routePrefixes || []));
	}

	return {
		accounts: [
			{
				id: organisation.id,
				name: organisation.name,
				role: membership.role,
				plan: snapshot.effectivePlan,
				status: snapshot.status,
				isCurrent: true,
			},
		],
		selectedAccountId: organisation.id,
		accessByAccountId: { [organisation.id]: access },
		lockedRoutePrefixes: locked,
		plan: {
			key: snapshot.effectivePlan,
			status: snapshot.status,
			trialEndsAt: snapshot.trialEndsAt?.toISOString() ?? null,
			currentPeriodEnd: snapshot.currentPeriodEnd?.toISOString() ?? null,
			cancelAtPeriodEnd: snapshot.cancelAtPeriodEnd,
			limits: { ...snapshot.limits },
		},
	};
}
