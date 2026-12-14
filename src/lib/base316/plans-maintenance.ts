import prisma from "@/lib/prisma";
import { usesBase316 } from "@/lib/base316/config";
import { withLease } from "@/lib/scheduler/lease";
import { runIdleCleanup } from "@/lib/base316/idle-cleanup";
import { RETIRED_DATABASE_GRACE_DAYS } from "@/lib/base316/plans";

// The daily plans job (hosted SaaS): warn and close idle free organisations,
// finish moving upgraded organisations to the paid ClickHouse server, drop
// free-server databases whose grace has passed, and prune handled-delivery
// receipts. Once across the fleet, under a lease.

const LEASE = "plans-maintenance";
const LEASE_TTL_MS = 10 * 60_000;
const RECEIPT_DAYS = 90;

export async function pruneWebhookReceipts(now = new Date()): Promise<number> {
	const before = new Date(now.getTime() - RECEIPT_DAYS * 24 * 60 * 60 * 1000);
	return (await prisma.billingWebhookEvent.deleteMany({ where: { receivedAt: { lt: before } } })).count;
}

/** Paid organisations whose tenant databases are still on the free server. */
export async function finishUpgrades(): Promise<number> {
	const { freeClickHouseAdmin } = await import("@/lib/tenancy/clickhouse-admin");
	const free = freeClickHouseAdmin();
	if (!free) return 0;
	const stranded = await prisma.databaseConfig.findMany({
		where: {
			host: free.host,
			port: free.port,
			project: {
				organisation: {
					terminatedAt: null,
					planRecord: { plan: { in: ["team", "enterprise"] }, status: { in: ["active", "trialing", "past_due"] } },
				},
			},
		},
		select: { project: { select: { organisationId: true } } },
		take: 200,
	});
	const organisations = Array.from(new Set(stranded.map((c) => c.project?.organisationId).filter((id): id is string => !!id)));
	const { retargetOrganisation } = await import("@/lib/tenancy/retarget");
	for (const organisationId of organisations) await retargetOrganisation(organisationId, "paid", RETIRED_DATABASE_GRACE_DAYS);
	return organisations.length;
}

export async function runPlansMaintenance(now = new Date()) {
	if (!usesBase316()) return { ran: false, reason: "not-hosted" };
	const outcome = await withLease(LEASE, LEASE_TTL_MS, async () => {
		const idle = await runIdleCleanup(now);
		const receiptsPruned = await pruneWebhookReceipts(now);
		const upgradesFinished = await finishUpgrades();
		const { dropRetiredDatabases } = await import("@/lib/tenancy/retarget");
		const retired = await dropRetiredDatabases(now);
		return { idle, receiptsPruned, upgradesFinished, retired };
	});
	return outcome.ran ? { ran: true, ...outcome.result } : { ran: false, reason: "lease-held" };
}
