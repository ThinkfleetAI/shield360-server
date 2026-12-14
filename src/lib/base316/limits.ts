import prisma from "@/lib/prisma";
import { usesBase316 } from "@/lib/base316/config";
import { resolvePlanRecord, snapshotOf, syncPlanFromBase316 } from "@/lib/base316/plan-record";
import { COVERED_RESOURCES, type LimitDenial, type LimitedResource } from "@/lib/billing/limits";
import { FIXED_ACCESS_ROLE_KEYS } from "@/lib/rbac/catalog";
import { DEMO_COLLEAGUE_ID_PREFIX } from "@/lib/demo/config";

// Counting what an organisation uses against what its plan allows. Reached
// only through lib/billing/limits, and only in the cloud edition.
//
// Downgrades never delete. An organisation over a limit after moving to a
// smaller plan keeps every member, project and device it has; it simply
// cannot add more until it is back under, or upgrades.
//
// When the plan cannot be known — no local record and Base316 unreachable —
// limits are not enforced (fail open). Every organisation created since plans
// existed has a record, so this only affects an older one during an outage,
// and refusing a member or a device then would charge our outage to them.

export async function usage(organisationId: string, resource: LimitedResource): Promise<number> {
	switch (resource) {
		case "seats": {
			// Dashboard members, not monitored people: the quantity bought is
			// monitored people, and a paid plan's cap here is only an abuse
			// guard (plans.ts MEMBER_GUARD); Personal is one person.
			// Outstanding invitations hold a seat: otherwise inviting ten people
			// to a three-seat plan succeeds and the accepts fail. Auditors hold
			// no seat (read-only, one environment, time-limited, capped per
			// organisation), the same rule as licensing's countSeatsUsed. SHIELD:
			// managed services — nor do a monitoring provider's staff.
			const notAuditor = { organisationId, role: { notIn: FIXED_ACCESS_ROLE_KEYS } };
			const [members, invited] = await Promise.all([
				// SHIELD: demo — the demo's synthetic colleague accounts hold no seat.
				prisma.organisationUser.count({ where: { ...notAuditor, NOT: { userId: { startsWith: DEMO_COLLEAGUE_ID_PREFIX } } } }),
				prisma.organisationInvitedUser.count({ where: notAuditor }),
			]);
			return members + invited;
		}
		case "projects":
			return prisma.project.count({ where: { organisationId } });
		case "devices":
			// SHIELD: security-first pricing — computers only (collector, browser
			// and IDE extensions): servers are `hosts`, and Edge and proxies are
			// never capped.
			return prisma.collectorDevice.count({
				where: { revokedAt: null, kind: { in: [...COMPUTER_DEVICE_KINDS] }, databaseConfig: { project: { organisationId } } },
			});
		// SHIELD: security-first pricing — the covered types Free caps.
		case "hosts": {
			// Servers in host_agents active in the last 30 days (a host agent enrolls as a collector device of kind "host").
			const configs = await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } });
			if (!configs.length) return 0;
			const since = new Date(Date.now() - 30 * 86_400_000);
			const rows = await prisma.hostAgent.findMany({
				where: { databaseConfigId: { in: configs.map((c) => c.id) }, OR: [{ lastHeartbeatAt: { gte: since } }, { firstSeenAt: { gte: since } }] },
				select: { hostname: true },
				take: 100_000,
			});
			return new Set(rows.map((r) => r.hostname.trim().toLowerCase()).filter(Boolean)).size;
		}
		case "mailboxes": {
			// People with a live Outlook add-in sign-in: each one is a monitored mailbox.
			const rows = await prisma.officeAddinSession.findMany({
				where: { host: "outlook", revokedAt: null, expiresAt: { gt: new Date() }, databaseConfig: { project: { organisationId } } },
				distinct: ["userId"],
				select: { userId: true },
				take: 100_000,
			});
			return rows.length;
		}
		case "aiAgents": {
			const configs = await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } });
			if (!configs.length) return 0;
			return prisma.agentIdentity.count({ where: { revokedAt: null, databaseConfigId: { in: configs.map((c) => c.id) } } });
		}
	}
}

/** SHIELD: security-first pricing — the collector device kinds that are computers. */
export const COMPUTER_DEVICE_KINDS = ["machine", "browser", "ide"] as const;

// The stored plan changes only when a Base316 webhook arrives. One that never
// came (missed, or sent before webhooks were set up) would hold a paying
// organisation to Personal's limits for good, while the billing page, which
// asks Base316 directly, shows the plan it pays for. So before refusing, the
// plan is read from Base316 again: at most once a minute per organisation.
const RECHECK_MS = 60_000;
const rechecked = new Map<string, number>();

/** Test hook: forget when each organisation was last re-checked. */
export function resetPlanRecheck() {
	rechecked.clear();
}

async function recheckPlan(organisationId: string) {
	const last = rechecked.get(organisationId);
	if (last !== undefined && Date.now() - last < RECHECK_MS) return null;
	rechecked.set(organisationId, Date.now());
	return syncPlanFromBase316(organisationId);
}

/** Whether `resource` is a covered type that `record`'s paid plan bills rather than caps. */
function paidCovered(record: Parameters<typeof snapshotOf>[0], resource: LimitedResource): boolean {
	if (!COVERED_RESOURCES.includes(resource)) return false;
	const snapshot = snapshotOf(record);
	return snapshot.effectivePlan !== "personal" && !snapshot.standalone;
}

export async function checkCloudPlanLimit(
	organisationId: string,
	resource: LimitedResource,
	adding: number
): Promise<LimitDenial | null> {
	if (!usesBase316()) return null;
	// The demo organisation is everybody's, and read-only already.
	const { isDemoOrganisationId } = await import("@/lib/demo/config");
	if (isDemoOrganisationId(organisationId)) return null;

	const record = await resolvePlanRecord(organisationId);
	if (!record) return null;
	// SHIELD: four-pillar billing — computers past the included count are billed
	// on a paid plan, never refused: only Free caps them. SHIELD: security-first
	// pricing — the same for servers, mailboxes and AI agents; a standalone
	// product covers only its own unit, so it is capped like Free for the rest.
	if (paidCovered(record, resource)) return null;
	const allowedBy = (plan: typeof record) => snapshotOf(plan).limits[resource];
	if (allowedBy(record) === null) return null;

	const used = await usage(organisationId, resource);
	const fits = (allowed: number | null) =>
		allowed === null || (adding === 0 ? used <= allowed : used + adding <= allowed);
	if (fits(allowedBy(record))) return null;

	// Refusing on a stored plan Base316 may have moved past: ask it first.
	// Base316 not answering keeps the stored plan's answer.
	const fresh = await recheckPlan(organisationId).catch(() => null);
	if (fresh && fresh.plan !== record.plan) {
		console.warn(
			`Plan of ${organisationId} was ${record.plan} here but ${fresh.plan} in Base316: a subscription webhook did not arrive.`
		);
	}
	if (fresh && paidCovered(fresh, resource)) return null;
	const allowed = allowedBy(fresh ?? record);
	if (fits(allowed)) return null;
	return { resource, allowed: allowed as number, used };
}
