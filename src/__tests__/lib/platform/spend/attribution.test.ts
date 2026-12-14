/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { attributeKeySpend, spendByPerson } from "@/lib/platform/spend/attribution";
import { keyHintToken, vendorHintHashes } from "@/lib/platform/spend/key-hints";
import { splitByKey } from "@/lib/platform/spend/sources/api-vendors";
import { cost } from "@/lib/platform/spend/types";

const read = intelligenceDataCollector as jest.Mock;
const window = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-09-19T00:00:00Z") };

// Key shapes as each vendor publishes them, assembled so no scanner flags them.
const ANTHROPIC_VENDOR_HINT = "sk-ant-api03-" + "tPF...iAAA";
const OPENAI_VENDOR_HINT = "sk-" + "abc...WXYZ";
const TENANT_KEY = "tenant-a-fingerprint-key";
const anthropic = vendorHintHashes(TENANT_KEY, "anthropic", ANTHROPIC_VENDOR_HINT);
const openai = vendorHintHashes(TENANT_KEY, "openai", OPENAI_VENDOR_HINT);
const stray = vendorHintHashes(TENANT_KEY, "openai", "sk-" + "zzz...QQQQ");

describe("dividing a day's cost between keys", () => {
	const row = cost({ day: "2026-09-18", product: "Anthropic API", amount: 10, item: "claude-opus-5" });

	it("splits by tokens and still adds up to the bill", () => {
		const parts = splitByKey(row, new Map([["key-a", 750], ["key-b", 250]]));
		expect(parts.map((p) => [p.keyId, p.amount])).toEqual([["key-a", 7.5], ["key-b", 2.5]]);
		expect(parts.reduce((sum, p) => sum + p.amount, 0)).toBe(10);
	});

	it("never loses a fraction of a cent", () => {
		const parts = splitByKey(row, new Map([["a", 1], ["b", 1], ["c", 1]]));
		expect(parts.reduce((sum, p) => sum + p.amount, 0)).toBe(10);
	});

	it("leaves a cost with no usage whole and unattributed", () => {
		expect(splitByKey(row, undefined)).toEqual([row]);
		expect(splitByKey(row, new Map([["a", 0]]))).toEqual([row]);
	});
});

describe("attributeKeySpend", () => {
	const spendRows = [
		{ key_id: "key-1", product: "Anthropic API", amount: 12.5, days: 3, models: ["claude-opus-5"] },
		{ key_id: "key-2", product: "OpenAI API", amount: 4, days: 1, models: ["gpt-5.5, input_tokens"] },
		{ key_id: "", product: "Anthropic API", amount: 1.5, days: 1, models: [] },
	];
	const keyRows = [
		{ key_id: "key-1", product: "Anthropic API", name: "app key", hint_hash: anthropic.hintHash, shape_hash: anthropic.shapeHash, project: "Default workspace", owner_email: "" },
		{ key_id: "key-2", product: "OpenAI API", name: "ci", hint_hash: openai.hintHash, shape_hash: openai.shapeHash, project: "Acme", owner_email: "ana@acme.test" },
	];
	const observations = [
		{
			provider: "anthropic",
			process: "node",
			user_name: "ryan",
			host_name: "mac-1",
			fingerprints: JSON.stringify([{ provider: "anthropic", variable: "ANTHROPIC_API_KEY", ...anthropic }]),
			seen_at: "2026-09-18 10:00:00",
		},
		{
			provider: "openai",
			process: "python",
			user_name: "bo",
			host_name: "mac-2",
			fingerprints: JSON.stringify([{ provider: "openai", variable: "OPENAI_API_KEY", ...stray }]),
			seen_at: "2026-09-17 09:00:00",
		},
	];

	beforeEach(() => {
		jest.clearAllMocks();
		read.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("shield360_vendor_costs")) return { data: spendRows, err: null };
			if (query.includes("shield360_vendor_keys")) return { data: keyRows, err: null };
			if (query.includes("network_observations")) return { data: observations, err: null };
			return { data: [], err: null };
		});
	});

	it("never names an aggregate after a column the query also filters on", async () => {
		await attributeKeySpend("tenant-a", window);
		const query = read.mock.calls.map(([p]) => p.query as string).find((q) => q.includes("network_observations"))!;
		// Named last_seen, max(last_seen) turned the WHERE on last_seen into an
		// aggregate, and ClickHouse refused the query (ILLEGAL_AGGREGATION).
		expect(query).toMatch(/WHERE[\s\S]*last_seen >=/);
		expect(query).not.toMatch(/\)\s+AS last_seen\b/);
	});

	it("puts a bill on the machine and process that used the key", async () => {
		const result = await attributeKeySpend("tenant-a", window);
		const key = result.keys.find((k) => k.keyId === "key-1")!;
		expect(key).toMatchObject({ amount: 12.5, attribution: "observed", project: "Default workspace", token: keyHintToken(anthropic.hintHash) });
		expect(key.uses).toEqual([{ userName: "ryan", hostName: "mac-1", process: "node", lastSeen: "2026-09-18 10:00:00" }]);
	});

	it("falls back to the owner the vendor names", async () => {
		const result = await attributeKeySpend("tenant-a", window);
		expect(result.keys.find((k) => k.keyId === "key-2")).toMatchObject({ attribution: "vendor", ownerEmail: "ana@acme.test", uses: [] });
	});

	it("leaves seat charges out: they are API spend of no key", async () => {
		// SHIELD: a seat invoice has no key, so counted here it read as API use
		// "not tied to a key" (and Reconciliation's "billed against no key").
		await attributeKeySpend("tenant-a", window);
		const query = read.mock.calls.map(([p]) => p.query as string).find((q) => q.includes("shield360_vendor_costs"))!;
		expect(query).toContain("item != 'seats'");
	});

	it("keeps spend with no key apart rather than spreading it", async () => {
		const result = await attributeKeySpend("tenant-a", window);
		expect(result.unkeyed).toBe(1.5);
		expect(result.total).toBe(18);
		expect(result.attributed).toBe(16.5);
	});

	it("reports keys in use that no connected account bills", async () => {
		const result = await attributeKeySpend("tenant-a", window);
		expect(result.unknownKeys).toEqual([
			{ provider: "openai", variable: "OPENAI_API_KEY", token: keyHintToken(stray.hintHash), uses: [{ userName: "bo", hostName: "mac-2", process: "python", lastSeen: "2026-09-17 09:00:00" }] },
		]);
	});

	it("neither matches nor shows hints from collectors that predate hashing", async () => {
		read.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("shield360_vendor_costs")) return { data: spendRows, err: null };
			if (query.includes("shield360_vendor_keys")) return { data: keyRows, err: null };
			if (query.includes("network_observations"))
				return { data: [{ ...observations[0], fingerprints: JSON.stringify([{ provider: "anthropic", hint: ANTHROPIC_VENDOR_HINT, last4: "iAAA" }]) }], err: null };
			return { data: [], err: null };
		});
		const result = await attributeKeySpend("tenant-a", window);
		expect(result.unknownKeys).toEqual([]);
		expect(result.keys.find((k) => k.keyId === "key-1")?.attribution).toBe("none");
		expect(JSON.stringify(result)).not.toContain("iAAA");
	});

	it("shows a key by its id and fingerprint, never a character of it", async () => {
		const result = await attributeKeySpend("tenant-a", window);
		const out = JSON.stringify(result);
		for (const tail of ["iAAA", "WXYZ", "QQQQ", "tPF"]) expect(out).not.toContain(tail);
		for (const k of result.keys) expect(k.token).toMatch(/^\[key_hint:fp_[0-9a-f]{8}\]$/);
	});

	it("scopes every query to the tenant", async () => {
		await attributeKeySpend("tenant-a", window);
		for (const [params] of read.mock.calls) expect(params.query).toContain("database_config_id = 'tenant-a'");
	});
});

describe("spendByPerson", () => {
	it("splits a shared key between the people using it, rather than guessing", () => {
		const people = spendByPerson({
			connected: true,
			total: 30,
			attributed: 30,
			unkeyed: 0,
			unknownKeys: [],
			keys: [
				{
					keyId: "k1", product: "", name: "", token: "", project: "", ownerEmail: "", amount: 10, days: 1, models: [], attribution: "observed",
					uses: [
						{ userName: "ana", hostName: "m1", process: "node", lastSeen: "" },
						{ userName: "bo", hostName: "m2", process: "node", lastSeen: "" },
					],
				},
				{ keyId: "k2", product: "", name: "", token: "", project: "", ownerEmail: "ana@acme.test", amount: 20, days: 1, models: [], attribution: "vendor", uses: [] },
			],
		});
		expect(people).toEqual([
			{ userName: "ana@acme.test", amount: 20, keys: 1 },
			{ userName: "ana", amount: 5, keys: 1 },
			{ userName: "bo", amount: 5, keys: 1 },
		]);
	});
});
