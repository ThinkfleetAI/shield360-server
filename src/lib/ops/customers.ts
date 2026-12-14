import { formatConnection, hashEnrolCode, newEnrolCode, relayKeyFingerprint } from "@/lib/managed/relay/protocol";
import { ensureConsoleKey } from "@/lib/ops/keys";
import { opsPublicUrl } from "@/lib/ops/config";

// SHIELD: operator console — the customers whose relays report here.
//
// An admin adds a customer (a name, and for a self-hosted install the licence
// and deployment ids its batches must carry) and gets a connection string to
// hand to the customer's admin, once: this console's address, the customer's
// id, a one-time enrolment code (kept here only as a hash, valid for 7 days)
// and this console's public key. Issuing a new string forgets the customer's
// pinned key, so their relay enrols again. A disabled customer's batches are
// refused and nothing is delivered to it.
//
// The overview is the customer's latest snapshot as its relay sent it, and
// what is open for it in the queue: no other source.

const db = async () => (await import("@/lib/prisma")).default;
const ENROL_TTL_MS = 7 * 86_400_000;
const LICENCE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export class OpsError extends Error {
	constructor(readonly code: string, readonly status = 400) {
		super(code);
	}
}

export type CustomerInput = { name: string; licenseId: string | null; deploymentId: string | null };

/** Reads `{ name, licenseId?, deploymentId? }`; null when malformed. */
export function parseCustomerInput(body: unknown): CustomerInput | null {
	if (!body || typeof body !== "object" || Array.isArray(body)) return null;
	const raw = body as Record<string, unknown>;
	const name = typeof raw.name === "string" ? raw.name.replace(/[\u0000-\u001F\u007F]/g, "").trim() : "";
	if (!name || name.length > 120) return null;
	const optional = (value: unknown): string | null | undefined => {
		if (value === undefined || value === null || value === "") return null;
		return typeof value === "string" && LICENCE_ID.test(value.trim()) ? value.trim() : undefined;
	};
	const licenseId = optional(raw.licenseId);
	const deploymentId = optional(raw.deploymentId);
	if (licenseId === undefined || deploymentId === undefined) return null;
	return { name, licenseId, deploymentId };
}

async function connectionFor(customerId: string, now: Date): Promise<{ connection: string; codeHash: string; expiresAt: Date }> {
	const url = opsPublicUrl();
	if (!url) throw new OpsError("public_url_missing", 409);
	const key = await ensureConsoleKey();
	const code = newEnrolCode();
	return { connection: formatConnection({ url, customerId, code, consoleKey: key.publicKey }), codeHash: hashEnrolCode(code), expiresAt: new Date(now.getTime() + ENROL_TTL_MS) };
}

export async function createCustomer(input: CustomerInput, createdByUserId: string, now = new Date()) {
	const prisma = await db();
	if (!opsPublicUrl()) throw new OpsError("public_url_missing", 409);
	const created = await prisma.opsCustomer.create({ data: { name: input.name, licenseId: input.licenseId, deploymentId: input.deploymentId, createdByUserId }, select: { id: true } });
	const issued = await connectionFor(created.id, now);
	await prisma.opsCustomer.update({ where: { id: created.id }, data: { enrolCodeHash: issued.codeHash, enrolExpiresAt: issued.expiresAt } });
	return { id: created.id, connection: issued.connection, enrolExpiresAt: issued.expiresAt.toISOString() };
}

/** A new connection string: the customer's pinned key is forgotten and its relay enrols again. */
export async function reissueConnection(customerId: string, now = new Date()) {
	const prisma = await db();
	const customer = await prisma.opsCustomer.findUnique({ where: { id: customerId }, select: { id: true } });
	if (!customer) throw new OpsError("not_found", 404);
	const issued = await connectionFor(customer.id, now);
	await prisma.opsCustomer.update({
		where: { id: customer.id },
		data: { enrolCodeHash: issued.codeHash, enrolExpiresAt: issued.expiresAt, publicKey: null, keyPinnedAt: null, lastSeq: 0 },
	});
	return { id: customer.id, connection: issued.connection, enrolExpiresAt: issued.expiresAt.toISOString() };
}

export async function setCustomerStatus(customerId: string, status: "active" | "disabled") {
	const prisma = await db();
	const updated = await prisma.opsCustomer.updateMany({ where: { id: customerId }, data: { status } });
	if (!updated.count) throw new OpsError("not_found", 404);
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const list = (snapshot: Record<string, unknown>, name: string) => (Array.isArray(snapshot[name]) ? (snapshot[name] as Record<string, unknown>[]) : []);
const sum = (rows: Record<string, unknown>[], field: string) => rows.reduce((total, r) => total + (typeof r[field] === "number" ? (r[field] as number) : 0), 0);

export type CustomerHealth = "healthy" | "attention" | "disconnected" | "waiting";

/** How a customer's relay itself is doing: never sent, sending, late, silent. Pure. */
export function relayHealth(lastBatchAt: Date | null, now = new Date()): CustomerHealth {
	if (!lastBatchAt) return "waiting";
	const age = now.getTime() - lastBatchAt.getTime();
	if (age <= 15 * 60_000) return "healthy";
	if (age <= 6 * 3_600_000) return "attention";
	return "disconnected";
}

/** The overview's scores, from the snapshot alone. Pure. */
export function scoresOf(snapshot: Record<string, unknown>) {
	const cves = list(snapshot, "cves");
	const health = list(snapshot, "health");
	const findings = list(snapshot, "findings");
	const sensors = { healthy: sum(health, "healthy"), attention: sum(health, "attention"), disconnected: sum(health, "disconnected") };
	const sensorTotal = sensors.healthy + sensors.attention + sensors.disconnected;
	const responded = findings.filter((f) => f.dueAt && f.firstResponseAt);
	const met = responded.filter((f) => Date.parse(f.firstResponseAt as string) <= Date.parse(f.dueAt as string)).length;
	return {
		cves: cves.length ? { open: sum(cves, "open"), kev: sum(cves, "kev"), critical: sum(cves, "critical"), unprotected: sum(cves, "unprotected"), block: sum(cves, "block") } : null,
		sensors: sensorTotal ? { ...sensors, total: sensorTotal } : null,
		findingsMetTarget: responded.length ? { met, of: responded.length } : null,
	};
}

export async function listCustomers(now = new Date()) {
	const prisma = await db();
	const [customers, open] = await Promise.all([
		prisma.opsCustomer.findMany({ orderBy: { name: "asc" }, take: 500, select: { id: true, name: true, status: true, tier: true, lastBatchAt: true, keyPinnedAt: true, enrolExpiresAt: true, licenseId: true } }),
		prisma.opsItem.groupBy({ by: ["customerId", "severity"], where: { status: "open" }, _count: { _all: true } }),
	]);
	return customers.map((c) => {
		const mine = open.filter((o) => o.customerId === c.id);
		const of = (severity: string) => mine.find((o) => o.severity === severity)?._count._all ?? 0;
		return {
			id: c.id,
			name: c.name,
			status: c.status,
			tier: c.tier,
			selfHosted: !!c.licenseId,
			enrolled: !!c.keyPinnedAt,
			enrolExpiresAt: c.enrolExpiresAt?.toISOString() ?? null,
			lastBatchAt: c.lastBatchAt?.toISOString() ?? null,
			relay: relayHealth(c.lastBatchAt, now),
			open: { total: mine.reduce((t, o) => t + o._count._all, 0), critical: of("critical"), high: of("high") },
		};
	});
}

export async function customerOverview(customerId: string, now = new Date()) {
	const prisma = await db();
	const customer = await prisma.opsCustomer.findUnique({
		where: { id: customerId },
		select: { id: true, name: true, status: true, tier: true, licenseId: true, deploymentId: true, publicKey: true, keyPinnedAt: true, enrolExpiresAt: true, lastBatchAt: true, lastSeq: true, snapshot: true, createdAt: true },
	});
	if (!customer) return null;
	const snapshot = isObject(customer.snapshot) ? customer.snapshot : {};
	const [outbound, months] = await Promise.all([
		prisma.opsOutbound.findMany({ where: { customerId }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, type: true, createdByName: true, createdAt: true, deliveredAt: true, ackedAt: true, outcome: true, reason: true, resultRef: true, expiresAt: true } }),
		prisma.opsCustomerMonth.findMany({ where: { customerId }, orderBy: { month: "desc" }, take: 13, select: { month: true } }),
	]);
	return {
		id: customer.id,
		name: customer.name,
		status: customer.status,
		tier: customer.tier,
		selfHosted: !!customer.licenseId,
		licenseId: customer.licenseId,
		deploymentId: customer.deploymentId,
		enrolled: !!customer.keyPinnedAt,
		keyFingerprint: customer.publicKey ? relayKeyFingerprint(customer.publicKey) : null,
		enrolExpiresAt: customer.enrolExpiresAt?.toISOString() ?? null,
		lastBatchAt: customer.lastBatchAt?.toISOString() ?? null,
		relay: relayHealth(customer.lastBatchAt, now),
		grant: isObject(snapshot.grant) ? snapshot.grant : null,
		funnel: isObject(snapshot.funnel) ? snapshot.funnel : null,
		health: list(snapshot, "health"),
		cves: list(snapshot, "cves"),
		environments: list(snapshot, "environments"),
		findings: list(snapshot, "findings"),
		playbooks: list(snapshot, "playbooks"),
		actions: list(snapshot, "actions"),
		scores: scoresOf(snapshot),
		months: months.map((m) => m.month),
		outbound: outbound.map((o) => ({
			id: o.id,
			type: o.type,
			createdByName: o.createdByName,
			createdAt: o.createdAt.toISOString(),
			deliveredAt: o.deliveredAt?.toISOString() ?? null,
			ackedAt: o.ackedAt?.toISOString() ?? null,
			outcome: o.outcome,
			reason: o.reason,
			resultRef: o.resultRef,
			expired: !o.ackedAt && o.expiresAt.getTime() <= now.getTime(),
		})),
	};
}
