import prisma from "@/lib/prisma";
import { WORKER_ID } from "@/lib/scheduler/worker";

// Doing something once across the whole fleet.
//
// Some work must happen exactly once however many pods start — migrating every
// tenant's ClickHouse schema after a deploy, for instance. A lease names the
// pod doing it and when that claim runs out. The holder renews it while it
// works; if the holder dies, the lease lapses and another pod may take over.
//
// A lease rather than a PostgreSQL advisory lock held in a transaction: a
// transaction left open across minutes of ClickHouse work is idle-in-transaction
// to PostgreSQL, which managed databases are commonly configured to terminate —
// silently releasing the lock mid-task.

/**
 * Takes the lease if it is free or has lapsed, or renews it if we hold it.
 *
 * One statement: inserting a new lease and taking over an expired one are the
 * same conditional upsert, so two pods racing for a free lease cannot both win.
 */
export async function acquireLease(
	name: string,
	ttlMs: number,
	holder: string = WORKER_ID
): Promise<boolean> {
	const rows = await prisma.$queryRaw<{ holder: string }[]>`
		INSERT INTO lease (name, holder, expires_at)
		VALUES (${name}, ${holder}, now() + (${ttlMs} * interval '1 millisecond'))
		ON CONFLICT (name) DO UPDATE
		SET holder = EXCLUDED.holder, expires_at = EXCLUDED.expires_at
		WHERE lease.expires_at < now() OR lease.holder = EXCLUDED.holder
		RETURNING holder`;
	return rows.length === 1 && rows[0].holder === holder;
}

/** Gives the lease up early, if we still hold it. */
export async function releaseLease(name: string, holder: string = WORKER_ID): Promise<void> {
	await prisma.lease.deleteMany({ where: { name, holder } });
}

export type LeaseOutcome<T> =
	| { ran: true; result: T }
	| { ran: false; heldBy: string | null };

/**
 * Runs `task` only if this pod can take the lease, and keeps the lease while it
 * runs.
 *
 * When another pod holds it, `task` does not run at all — that pod is already
 * doing the work, and doing it twice is what the lease exists to prevent. The
 * caller decides whether that is fine or worth reporting.
 */
export async function withLease<T>(
	name: string,
	ttlMs: number,
	task: () => Promise<T>
): Promise<LeaseOutcome<T>> {
	if (!(await acquireLease(name, ttlMs))) {
		const current = await prisma.lease.findUnique({ where: { name } });
		return { ran: false, heldBy: current?.holder ?? null };
	}

	// Renew well inside the TTL, so a long task never lets the lease lapse
	// while it is still working.
	const renew = setInterval(() => {
		acquireLease(name, ttlMs).catch(() => undefined);
	}, Math.max(1_000, Math.floor(ttlMs / 3)));
	renew.unref();

	try {
		return { ran: true, result: await task() };
	} finally {
		clearInterval(renew);
		await releaseLease(name).catch(() => undefined);
	}
}
