/**
 * @jest-environment node
 *
 * SHIELD: operator console — receiving relay batches: enrolment pins the
 * customer's key only with the one-time code; afterwards only that key
 * verifies (tampered, wrong key and a different offered key are refused);
 * stale and future batches are refused; a resent batch is a duplicate that
 * changes nothing, a replayed older sequence is refused; a self-hosted
 * customer's batches must carry its licence, in force; and one customer's
 * key, queue and messages never touch another's.
 */
type Row = Record<string, any>;
const store: { customers: Row[]; batches: Row[]; items: Row[]; outbound: Row[]; months: Row[] } = { customers: [], batches: [], items: [], outbound: [], months: [] };

function matches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([key, want]) => {
		const have = row[key];
		if (key === "customerId_batchId") return row.customerId === want.customerId && row.batchId === want.batchId;
		if (want && typeof want === "object" && !(want instanceof Date) && !Array.isArray(want)) {
			if ("lt" in want) return typeof have === "number" ? have < want.lt : have instanceof Date && have.getTime() < want.lt.getTime();
			if ("gt" in want) return have instanceof Date && have.getTime() > want.gt.getTime();
			if ("in" in want) return want.in.includes(have);
			return false;
		}
		return have === want;
	});
}

var mockDb: Row = {
	opsCustomer: {
		findUnique: jest.fn(async ({ where }: Row) => store.customers.find((c) => c.id === where.id) ?? null),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const rows = store.customers.filter((c) => matches(c, where));
			rows.forEach((r) => Object.assign(r, data));
			return { count: rows.length };
		}),
	},
	opsBatch: {
		findUnique: jest.fn(async ({ where }: Row) => store.batches.find((b) => matches(b, where)) ?? null),
		create: jest.fn(async ({ data }: Row) => {
			if (store.batches.some((b) => b.customerId === data.customerId && b.batchId === data.batchId)) throw Object.assign(new Error("dup"), { code: "P2002" });
			store.batches.push(data);
			return data;
		}),
		deleteMany: jest.fn(async () => ({ count: 0 })),
	},
	opsItem: {
		findMany: jest.fn(async ({ where }: Row) => store.items.filter((i) => i.customerId === where.customerId && where.kind.in.includes(i.kind))),
		createMany: jest.fn(async ({ data }: Row) => {
			store.items.push(...data.map((d: Row, n: number) => ({ id: `it_${store.items.length + n}`, ...d })));
			return { count: data.length };
		}),
		update: jest.fn(async ({ where, data }: Row) => Object.assign(store.items.find((i) => i.id === where.id)!, data)),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const rows = store.items.filter((i) => i.customerId === where.customerId && where.id.in.includes(i.id));
			rows.forEach((r) => Object.assign(r, data));
			return { count: rows.length };
		}),
	},
	opsOutbound: {
		findMany: jest.fn(async ({ where }: Row) => store.outbound.filter((o) => o.customerId === where.customerId && o.ackedAt === null && o.expiresAt > where.expiresAt.gt)),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const rows = store.outbound.filter((o) => o.customerId === where.customerId && (where.id?.in ? where.id.in.includes(o.id) : o.id === where.id) && (where.ackedAt === undefined || o.ackedAt === where.ackedAt));
			rows.forEach((r) => Object.assign(r, data));
			return { count: rows.length };
		}),
	},
	opsCustomerMonth: { upsert: jest.fn(async ({ create }: Row) => store.months.push(create)) },
	$transaction: jest.fn(async (fn: (tx: Row) => Promise<unknown>) => fn(mockDb)),
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));

import { generateRelayKeyPair, hashEnrolCode, newEnrolCode, signRelayToken } from "@/lib/managed/relay/protocol";
import { receiveBatch } from "@/lib/ops/ingest";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const keyA = generateRelayKeyPair();
const keyB = generateRelayKeyPair();
const codeA = newEnrolCode();

function customer(id: string, over: Row = {}): Row {
	return { id, status: "active", licenseId: null, deploymentId: null, enrolCodeHash: null, enrolExpiresAt: null, publicKey: null, keyPinnedAt: null, lastSeq: 0, snapshot: {}, ...over };
}

let seq = 0;
const batch = (key: { privateKey: string; publicKey: string }, over: Row = {}) =>
	signRelayToken(
		{
			v: 1,
			kind: "batch",
			customerId: "cust_a",
			batchId: `b${++seq}`,
			seq,
			issuedAt: NOW.toISOString(),
			licence: null,
			acks: [],
			summary: { grant: { tier: "guard" }, alerts: [{ id: "al_1", severity: "critical", status: "firing", firedAt: NOW.toISOString() }], leak: { secret: "x" } },
			...over,
		},
		key.privateKey
	);

beforeEach(() => {
	seq = 0;
	store.customers = [customer("cust_a", { enrolCodeHash: hashEnrolCode(codeA), enrolExpiresAt: new Date(NOW.getTime() + 86_400_000) }), customer("cust_b", { publicKey: keyB.publicKey, keyPinnedAt: NOW })];
	store.batches = [];
	store.items = [];
	store.outbound = [
		{ id: "m_a", customerId: "cust_a", token: "token-for-a", ackedAt: null, expiresAt: new Date(NOW.getTime() + 3_600_000), deliveredAt: null },
		{ id: "m_b", customerId: "cust_b", token: "token-for-b", ackedAt: null, expiresAt: new Date(NOW.getTime() + 3_600_000), deliveredAt: null },
	];
	store.months = [];
});

const pinA = async () => {
	const outcome = await receiveBatch(batch(keyA, { publicKey: keyA.publicKey, enrol: codeA }), NOW);
	expect(outcome).toMatchObject({ ok: true, pinned: true });
};

describe("enrolment", () => {
	it("pins the offered key with the right code, and clears the code", async () => {
		await pinA();
		expect(store.customers[0]).toMatchObject({ publicKey: keyA.publicKey, enrolCodeHash: null, lastSeq: 1 });
	});

	it("refuses a wrong or expired code, and a batch without a key", async () => {
		expect(await receiveBatch(batch(keyA, { publicKey: keyA.publicKey, enrol: newEnrolCode() }), NOW)).toMatchObject({ ok: false, reason: "enrol_invalid" });
		expect(await receiveBatch(batch(keyA), NOW)).toMatchObject({ ok: false, reason: "key_required" });
		store.customers[0].enrolExpiresAt = new Date(NOW.getTime() - 1);
		expect(await receiveBatch(batch(keyA, { publicKey: keyA.publicKey, enrol: codeA }), NOW)).toMatchObject({ ok: false, reason: "enrol_invalid" });
		expect(store.customers[0].publicKey).toBeNull();
	});

	it("refuses a batch signed by another key than the one it offers", async () => {
		expect(await receiveBatch(batch(keyB, { publicKey: keyA.publicKey, enrol: codeA }), NOW)).toMatchObject({ ok: false, reason: "bad_signature" });
	});
});

describe("after enrolment", () => {
	beforeEach(pinA);

	it("accepts the pinned key, stores the snapshot through the allow-list and fills the queue", async () => {
		const outcome = await receiveBatch(batch(keyA), NOW);
		expect(outcome).toMatchObject({ ok: true, duplicate: false });
		expect(store.customers[0].snapshot.leak).toBeUndefined();
		expect(store.customers[0].tier).toBe("guard");
		expect(store.items.filter((i) => i.customerId === "cust_a")).toHaveLength(1);
	});

	it("refuses a wrong key, a tampered batch and another offered key", async () => {
		expect(await receiveBatch(batch(keyB), NOW)).toMatchObject({ ok: false, reason: "bad_signature" });
		const token = batch(keyA);
		const [prefix, , signature] = token.split(".");
		const forged = Buffer.from(JSON.stringify({ v: 1, kind: "batch", customerId: "cust_a", batchId: "evil", seq: 99, issuedAt: NOW.toISOString(), licence: null, acks: [], summary: {} })).toString("base64url");
		expect(await receiveBatch(`${prefix}.${forged}.${signature}`, NOW)).toMatchObject({ ok: false, reason: "bad_signature" });
		expect(await receiveBatch(batch(keyB, { publicKey: keyB.publicKey }), NOW)).toMatchObject({ ok: false, reason: "key_mismatch" });
	});

	it("answers a resent batch as a duplicate and refuses an older sequence", async () => {
		const token = batch(keyA);
		expect(await receiveBatch(token, NOW)).toMatchObject({ ok: true, duplicate: false });
		const lastSeq = store.customers[0].lastSeq;
		expect(await receiveBatch(token, NOW)).toMatchObject({ ok: true, duplicate: true });
		expect(store.customers[0].lastSeq).toBe(lastSeq);
		const older = signRelayToken({ v: 1, kind: "batch", customerId: "cust_a", batchId: "fresh-id", seq: 1, issuedAt: NOW.toISOString(), licence: null, acks: [], summary: {} }, keyA.privateKey);
		expect(await receiveBatch(older, NOW)).toMatchObject({ ok: false, reason: "replayed" });
	});

	it("refuses stale and future batches", async () => {
		expect(await receiveBatch(batch(keyA, { issuedAt: new Date(NOW.getTime() - 20 * 60_000).toISOString() }), NOW)).toMatchObject({ ok: false, reason: "expired" });
		expect(await receiveBatch(batch(keyA, { issuedAt: new Date(NOW.getTime() + 20 * 60_000).toISOString() }), NOW)).toMatchObject({ ok: false, reason: "future" });
	});

	it("refuses everything from a disabled customer", async () => {
		store.customers[0].status = "disabled";
		expect(await receiveBatch(batch(keyA), NOW)).toMatchObject({ ok: false, reason: "disabled" });
	});

	it("records acknowledgements only for the customer's own messages", async () => {
		await receiveBatch(batch(keyA, { acks: [{ id: "m_a", outcome: "applied", ref: "f_1" }, { id: "m_b", outcome: "refused", reason: "x" }] }), NOW);
		expect(store.outbound.find((o) => o.id === "m_a")).toMatchObject({ outcome: "applied", resultRef: "f_1" });
		expect(store.outbound.find((o) => o.id === "m_b")?.ackedAt).toBeNull();
	});
});

describe("tenant isolation", () => {
	beforeEach(pinA);

	it("a batch naming another customer does not verify with the sender's key", async () => {
		expect(await receiveBatch(batch(keyA, { customerId: "cust_b" }), NOW)).toMatchObject({ ok: false, reason: "bad_signature" });
		expect(store.items.filter((i) => i.customerId === "cust_b")).toHaveLength(0);
	});

	it("hands each customer only its own messages", async () => {
		const outcome = await receiveBatch(batch(keyA), NOW);
		expect(outcome.ok && outcome.inbound).toEqual(["token-for-a"]);
		const forB = await receiveBatch(batch(keyB, { customerId: "cust_b" }), NOW);
		expect(forB.ok && forB.inbound).toEqual(["token-for-b"]);
	});

	it("refuses an unknown customer", async () => {
		expect(await receiveBatch(batch(keyA, { customerId: "cust_x" }), NOW)).toMatchObject({ ok: false, reason: "unknown_customer" });
	});
});

describe("self-hosted licence binding", () => {
	beforeEach(async () => {
		await pinA();
		Object.assign(store.customers[0], { licenseId: "lic_1", deploymentId: "dep_1" });
	});
	const licence = (over: Row = {}) => ({ id: "lic_1", deploymentId: "dep_1", expiresAt: "2027-06-01T00:00:00.000Z", graceDays: 30, ...over });

	it("accepts the registered licence in force", async () => {
		expect(await receiveBatch(batch(keyA, { licence: licence() }), NOW)).toMatchObject({ ok: true });
	});

	it("refuses no licence, another licence, another deployment, an expired licence", async () => {
		expect(await receiveBatch(batch(keyA), NOW)).toMatchObject({ ok: false, reason: "licence" });
		expect(await receiveBatch(batch(keyA, { licence: licence({ id: "lic_2" }) }), NOW)).toMatchObject({ ok: false, reason: "licence" });
		expect(await receiveBatch(batch(keyA, { licence: licence({ deploymentId: "dep_2" }) }), NOW)).toMatchObject({ ok: false, reason: "licence" });
		expect(await receiveBatch(batch(keyA, { licence: licence({ expiresAt: "2026-09-01T00:00:00.000Z" }) }), NOW)).toMatchObject({ ok: false, reason: "licence" });
	});
});

it("refuses what is not a batch", async () => {
	expect(await receiveBatch("nope", NOW)).toEqual({ ok: false, reason: "malformed" });
	expect(await receiveBatch(signRelayToken({ v: 1, kind: "inbound" }, keyA.privateKey), NOW)).toEqual({ ok: false, reason: "malformed" });
});
