/**
 * @jest-environment node
 *
 * SHIELD: activity provenance integrity — GET /api/provenance/verify, the
 * export's integrity evidence and the offline verifier. Verifying needs
 * provenance.read; the tenant is the API key's own database config whatever
 * the query names; malformed ranges are refused with 400 before anything is
 * read; a tampered record is reported with the seq where the chain breaks;
 * and an export verifies offline with tools/provenance/verify-export.mjs, and
 * stops verifying once it is changed.
 */
const mockDb = {
	provenanceChainHead: { findUnique: jest.fn() },
	provenanceCheckpoint: { findMany: jest.fn(), findFirst: jest.fn() },
	attestationKey: { findUnique: jest.fn() },
	retiredAttestationKey: { findMany: jest.fn() },
	provenanceTombstone: { findMany: jest.fn() },
	auditEvent: { findMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn(async () => [null, { createdByUserId: "user_key_owner", databaseConfigId: "cfg_b" }]) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "api_key", actorId: "key_1", organisationId: "org_b" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { execFileSync } from "child_process";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import * as Verify from "@/app/api/provenance/verify/route";
import * as Export from "@/app/api/provenance/export/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/constants/shield360-context";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN } from "@/constants/route";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { appendToChain, checkpointTenant } from "@/lib/platform/provenance/ledger";
import type { StoredCheckpoint } from "@/lib/platform/provenance/chain";
import { memoryChain, memoryTable, newKey, readBack, sample, tombstoneOf } from "../../../../../test-support/provenance-chain";

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
	async text() {
		return typeof this.body === "string" ? this.body : JSON.stringify(this.body);
	}
}
(globalThis as any).Response = FullResponse;

const TENANT = "cfg_b";
const SCRIPT = join(__dirname, "../../../../../../../tools/provenance/verify-export.mjs");
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const asKey = (permissions: string[]) =>
	mocked(currentPrincipal).mockResolvedValue({ kind: "api_key", userId: "user_key_owner", organisationId: "org_b", permissions: new Set(permissions) });
const keyed = (path: string) =>
	new Request(`http://localhost${path}`, { method: "GET", headers: { Authorization: "Bearer s360_test_key", [MIDDLEWARE_DATABASE_CONFIG_HEADER]: TENANT } });

let rows: Record<string, unknown>[] = [];
let checkpoints: StoredCheckpoint[] = [];
let queries: string[] = [];
let key = newKey();
let headNow: { lastSeq: bigint; lastChainHash: string };

const asDb = (cp: StoredCheckpoint) => ({ ...cp, fromSeq: BigInt(cp.fromSeq), toSeq: BigInt(cp.toSeq), issuedAt: new Date(cp.issuedAt) });

// SHIELD: recording switched on for these tests (enabled.ts); the kill switch is tested below.
beforeAll(() => {
	process.env.PROVENANCE_ENABLED = "true";
});
afterAll(() => {
	delete process.env.PROVENANCE_ENABLED;
});

beforeAll(async () => {
	// A real chain of 12 records for the key's tenant, 10 of them under a signed checkpoint.
	const chain = memoryChain();
	const table = memoryTable();
	const records = Array.from({ length: 12 }, (_, i) => sample(i + 1, { tenantId: TENANT }));
	await appendToChain(TENANT, records.slice(0, 10), { chain: chain.store, store: table.store, checkpointDue: () => undefined });
	await checkpointTenant(TENANT, { chain: chain.store, key: async () => key, audit: false });
	await appendToChain(TENANT, records.slice(10), { chain: chain.store, store: table.store, checkpointDue: () => undefined });
	rows = table.rows.map(readBack).sort((a, b) => Number(a.seq) - Number(b.seq));
	checkpoints = chain.checkpoints;
	headNow = chain.heads.get(TENANT)!;
	mockDb.provenanceChainHead.findUnique.mockImplementation(async () => ({ lastSeq: headNow.lastSeq, lastChainHash: headNow.lastChainHash }));
});

let served: Record<string, unknown>[] = [];
let tombstones: Record<string, unknown>[] = [];
let audits: string[] = [];
beforeEach(() => {
	tombstones = [];
	audits = [];
	jest.clearAllMocks();
	queries = [];
	served = rows.map((r) => ({ ...r }));
	asKey(["provenance.read", "provenance.export"]);
	mockDb.provenanceCheckpoint.findMany.mockImplementation(async () => checkpoints.map(asDb));
	mockDb.provenanceCheckpoint.findFirst.mockImplementation(async (args: { where: { toSeq?: unknown; issuedAt?: { lt: Date } } }) => {
		if (args.where.toSeq) return null;
		const eligible = checkpoints.filter((c) => !args.where.issuedAt || new Date(c.issuedAt) < args.where.issuedAt.lt);
		return eligible.length ? asDb(eligible[eligible.length - 1]) : null;
	});
	mockDb.provenanceTombstone.findMany.mockImplementation(async () => tombstones);
	mockDb.auditEvent.findMany.mockImplementation(async () => audits.map((id) => ({ id, action: "provenance.erasure" })));
	mockDb.attestationKey.findUnique.mockResolvedValue({ keyId: key.keyId, publicKeyPem: key.publicKeyPem });
	mockDb.retiredAttestationKey.findMany.mockResolvedValue([]);
	mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) => {
		queries.push(query);
		if (query.includes("min(seq)")) return { data: [{ lo: "1", hi: "12", n: 12 }] };
		if (query.includes("count() AS n")) return { data: [{ n: 0 }] };
		const at = /seq = (\d+)/.exec(query);
		if (at) return { data: served.filter((r) => r.seq === at[1]) };
		const range = /seq >= (\d+) AND seq <= (\d+)/.exec(query);
		if (range) return { data: served.filter((r) => Number(r.seq) >= Number(range[1]) && Number(r.seq) <= Number(range[2])) };
		if (query.includes("GROUP BY sid")) return { data: [] };
		return { data: served };
	});
});

it("is reachable with an API key through the middleware", () => {
	expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).toContain("/api/provenance/verify");
});

it("verifies the key's own chain, whatever the query names, with every query scoped to it", async () => {
	const response = await Verify.GET(keyed("/api/provenance/verify?tenantId=cfg_a&databaseConfigId=cfg_a"));
	expect(response.status).toBe(200);
	const { data } = await response.json();
	expect(data).toMatchObject({ ok: true, from: "1", to: "12", checked: 12, firstBrokenSeq: null, uncheckpointed: 2, checkpoints: { checked: 1, valid: 1 } });
	for (const q of queries) {
		expect(q).toContain(tenantPredicate(TENANT));
		expect(q).not.toContain("cfg_a");
	}
	expect(mockDb.provenanceChainHead.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: TENANT } }));
});

it("verifies a sequence range and a time window", async () => {
	const range = await (await Verify.GET(keyed("/api/provenance/verify?from=3&to=10"))).json();
	expect(range.data).toMatchObject({ ok: true, from: "3", to: "10", checked: 8 });
	const window = await (await Verify.GET(keyed("/api/provenance/verify?start=2026-09-20T00:00:00Z&end=2026-09-21T00:00:00Z"))).json();
	expect(window.data).toMatchObject({ ok: true, from: "1", to: "12" });
});

it("reports the seq where a tampered chain breaks", async () => {
	served[6] = { ...served[6], action_text: "rm -rf /" };
	const { data } = await (await Verify.GET(keyed("/api/provenance/verify"))).json();
	expect(data).toMatchObject({ ok: false, firstBrokenSeq: "7" });
	expect(data.counts.record_hash).toBe(1);
	served = served.filter((r) => r.seq !== "9");
	const gone = await (await Verify.GET(keyed("/api/provenance/verify?from=8&to=12"))).json();
	expect(gone.data).toMatchObject({ ok: false, firstBrokenSeq: "9" });
});

// SHIELD: lawful removal is not tampering.
it("reads an erased record as lawful when its tombstone's audit event exists, and as tampering when it does not", async () => {
	const gone = served.find((r) => r.seq === "6")!;
	served = served.filter((r) => r.seq !== "6");
	tombstones = [{ ...tombstoneOf(gone), seq: BigInt(6), reason: "erasure" }];
	audits = ["audit_erasure_1"];
	const lawful = (await (await Verify.GET(keyed("/api/provenance/verify"))).json()).data;
	expect(lawful).toMatchObject({ ok: true, erased: { count: 1, auditEventIds: ["audit_erasure_1"] }, categories: { erased: 1, tampered: 0 }, checkpoints: { valid: 1 } });
	expect(mockDb.auditEvent.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ action: { in: ["provenance.erasure", "provenance.write_failed"] }, databaseConfigId: TENANT }) }));

	audits = [];
	const forged = (await (await Verify.GET(keyed("/api/provenance/verify"))).json()).data;
	expect(forged).toMatchObject({ ok: false, firstBrokenSeq: "6", counts: { tombstone_unaudited: 1 } });
});

it("reads records below the retention horizon as expired by policy", async () => {
	// A chain whose first checkpoint was signed more than the retention period ago.
	const chain = memoryChain();
	const table = memoryTable();
	const deps = { chain: chain.store, store: table.store, checkpointDue: () => undefined };
	await appendToChain(TENANT, [1, 2, 3, 4, 5].map((i) => sample(i, { tenantId: TENANT })), deps);
	await checkpointTenant(TENANT, { chain: chain.store, key: async () => key, audit: false, now: () => new Date("2018-01-01T00:00:00Z") });
	await appendToChain(TENANT, [6, 7, 8].map((i) => sample(i, { tenantId: TENANT })), deps);
	const saved = { checkpoints, headNow };
	checkpoints = chain.checkpoints;
	headNow = chain.heads.get(TENANT)!;
	served = table.rows.map(readBack).filter((r) => Number(r.seq) > 5);
	try {
		const { data } = await (await Verify.GET(keyed("/api/provenance/verify"))).json();
		expect(data).toMatchObject({ ok: true, checked: 3, expired: { count: 5, throughSeq: "5" }, categories: { expired: 5, tampered: 0, signatureFailures: 0 }, checkpoints: { valid: 1 } });
		// Offline too: the export carries the horizon and the checkpoint's hash to resume from.
		const text = await (await Export.GET(keyed("/api/provenance/export?format=json&from=1&to=8"))).text();
		const file = join(mkdtempSync(join(tmpdir(), "provenance-expired-")), "expired.json");
		writeFileSync(file, text);
		const offline = JSON.parse(execFileSync(process.execPath, [SCRIPT, file, "--json"], { encoding: "utf8" }));
		expect(offline).toMatchObject({ ok: true, checked: 3, expired: { count: 5, throughSeq: "5" }, checkpoints: { valid: 1 } });
		served = served.filter((r) => r.seq !== "7");
		expect((await (await Verify.GET(keyed("/api/provenance/verify"))).json()).data).toMatchObject({ ok: false, firstBrokenSeq: "7" });
	} finally {
		({ checkpoints, headNow } = saved);
	}
});

it("refuses a key without provenance.read", async () => {
	asKey(["inventory.read"]);
	expect((await Verify.GET(keyed("/api/provenance/verify"))).status).toBe(403);
	expect(queries).toEqual([]);
});

it("refuses malformed ranges with 400 before reading anything", async () => {
	for (const q of ["from=5&to=2", "from=abc&to=3", "from=1", "from=0&to=3", "from=1&to=200001", "start=yesterday&end=today", "start=2026-09-02&end=2026-09-01"]) {
		expect([q, (await Verify.GET(keyed(`/api/provenance/verify?${q}`))).status]).toEqual([q, 400]);
	}
	expect(queries).toEqual([]);
	expect(mockDb.provenanceChainHead.findUnique).not.toHaveBeenCalled();
});

describe("the export, verified offline", () => {
	const dir = mkdtempSync(join(tmpdir(), "provenance-export-"));
	const run = (file: string, ...args: string[]): { status: number; out: string } => {
		try {
			return { status: 0, out: execFileSync(process.execPath, [SCRIPT, file, ...args], { encoding: "utf8" }) };
		} catch (err) {
			const e = err as { status: number; stdout: string };
			return { status: e.status, out: e.stdout };
		}
	};

	it("carries chain hashes, the covering checkpoint and its public key, and verifies with the offline script", async () => {
		const response = await Export.GET(keyed("/api/provenance/export?format=json&from=1&to=12"));
		expect(response.status).toBe(200);
		const text = await response.text();
		const body = JSON.parse(text);
		expect(body.records).toHaveLength(12);
		expect(body.records[0]).toMatchObject({ seq: "1", prevChainHash: "0".repeat(64) });
		expect(body.integrity).toMatchObject({ tenantId: TENANT, checkpoints: [expect.objectContaining({ fromSeq: "1", toSeq: "10", keyId: key.keyId })], publicKeys: { [key.keyId]: key.publicKeyPem } });
		const file = join(dir, "export.json");
		writeFileSync(file, text);
		const ok = run(file, "--json");
		expect(ok.status).toBe(0);
		expect(JSON.parse(ok.out)).toMatchObject({ ok: true, checked: 12, contentHashesChecked: true, checkpoints: { checked: 1, valid: 1 }, unsigned: 2, gaps: 0 });

		const trusted = join(dir, "trusted.pem");
		writeFileSync(trusted, key.publicKeyPem);
		expect(run(file, "--trusted-key", trusted).status).toBe(0);
		const other = join(dir, "other.pem");
		writeFileSync(other, newKey().publicKeyPem);
		expect(run(file, "--trusted-key", other).status).toBe(1);

		const tampered = { ...body, records: body.records.map((r: Record<string, unknown>, i: number) => (i === 4 ? { ...r, person: "mallory" } : r)) };
		writeFileSync(join(dir, "tampered.json"), JSON.stringify(tampered));
		const bad = run(join(dir, "tampered.json"), "--json");
		expect(bad.status).toBe(1);
		// The record's own hash, and so its chain hash, no longer match.
		expect(JSON.parse(bad.out).failures).toEqual([
			{ kind: "record_hash", seq: "5", recordId: body.records[4].recordId },
			{ kind: "chain_hash", seq: "5" },
		]);

		const forged = { ...body, integrity: { ...body.integrity, checkpoints: [{ ...body.integrity.checkpoints[0], lastChainHash: "a".repeat(64) }] } };
		writeFileSync(join(dir, "forged.json"), JSON.stringify(forged));
		expect(JSON.parse(run(join(dir, "forged.json"), "--json").out).failures).toEqual([expect.objectContaining({ kind: "checkpoint", reason: "payload_mismatch" })]);
	});

	it("reports an erased record as lawful offline, through its tombstone", async () => {
		const gone = served.find((r) => r.seq === "4")!;
		served = served.filter((r) => r.seq !== "4");
		tombstones = [{ ...tombstoneOf(gone), seq: BigInt(4), reason: "erasure" }];
		const text = await (await Export.GET(keyed("/api/provenance/export?format=json&from=1&to=12"))).text();
		expect(JSON.parse(text).integrity.tombstones).toEqual([expect.objectContaining({ seq: "4", auditEventId: "audit_erasure_1", reason: "erasure" })]);
		writeFileSync(join(dir, "erased.json"), text);
		const ok = JSON.parse(run(join(dir, "erased.json"), "--json").out);
		expect(ok).toMatchObject({ ok: true, checked: 11, erased: { count: 1, auditEventIds: ["audit_erasure_1"] }, categories: { erased: 1, tampered: 0 } });
		const withoutTombstone = JSON.parse(text);
		withoutTombstone.integrity.tombstones = [];
		writeFileSync(join(dir, "deleted.json"), JSON.stringify(withoutTombstone));
		const bad = JSON.parse(run(join(dir, "deleted.json"), "--json").out);
		expect(bad).toMatchObject({ ok: false, failures: [{ kind: "missing", seq: "4" }] });
	});

	it("verifies the chain and checkpoint of a CSV export, and finds a removed row", async () => {
		const text = await (await Export.GET(keyed("/api/provenance/export?format=csv&from=1&to=12"))).text();
		expect(text.split("\r\n")[0]).toContain("seq,prev_chain_hash,chain_hash,checkpoint_payload,checkpoint_signature,checkpoint_public_key");
		const file = join(dir, "export.csv");
		writeFileSync(file, text);
		const csvResult = JSON.parse(run(file, "--json").out);
		expect(csvResult.failures).toEqual([]);
		expect(csvResult).toMatchObject({ ok: true, checked: 12, contentHashesChecked: false, checkpoints: { valid: 1 } });
		const lines = text.split("\r\n");
		writeFileSync(join(dir, "gap.csv"), [...lines.slice(0, 4), ...lines.slice(5)].join("\r\n"));
		const gap = JSON.parse(run(join(dir, "gap.csv"), "--json").out);
		expect(gap).toMatchObject({ checked: 11, gaps: 1 });
		const swapped = text.replace(String(served[2].chain_hash), "c".repeat(64));
		writeFileSync(join(dir, "swapped.csv"), swapped);
		expect(run(join(dir, "swapped.csv")).status).toBe(1);
	});
});
