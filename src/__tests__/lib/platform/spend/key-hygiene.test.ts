/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { assessKeys, HygieneEvidence, keyHygiene, ListedKey } from "@/lib/platform/spend/key-hygiene";
import { vendorHintHashes } from "@/lib/platform/spend/key-hints";

const read = intelligenceDataCollector as jest.Mock;
const NOW = new Date("2026-09-27T00:00:00Z");

// Key shapes as each vendor publishes them, assembled so no scanner flags them.
const TENANT_KEY = "db-1-fingerprint-key";
const OPENAI = vendorHintHashes(TENANT_KEY, "openai", "sk-" + "abc...WXYZ");
const ANTHROPIC = vendorHintHashes(TENANT_KEY, "anthropic", "sk-ant-api03-" + "tPF...iAAA");

function key(overrides: Partial<ListedKey> = {}): ListedKey {
	return {
		source: "openai_costs",
		keyId: "key_1",
		product: "OpenAI API",
		name: "billing-bot",
		...OPENAI,
		project: "Default project",
		ownerEmail: "ana@example.com",
		ownerName: "Ana",
		status: "active",
		createdAt: "2026-01-01T00:00:00Z",
		lastUsedAt: "2026-09-20T00:00:00Z",
		...overrides,
	};
}

function evidence(overrides: Partial<HygieneEvidence> = {}): HygieneEvidence {
	return {
		keys: [key()],
		lastBilled: new Map(),
		historySince: new Map(),
		people: new Map([["ana@example.com", true]]),
		observed: [],
		...overrides,
	};
}

describe("assessing vendor keys", () => {
	it("leaves out a key with a present owner and recent use", () => {
		expect(assessKeys(evidence(), NOW)).toEqual([]);
	});

	it("flags a key whose owner's account is disabled, as high", () => {
		const [item] = assessKeys(evidence({ people: new Map([["ana@example.com", false]]) }), NOW);
		expect(item.issues).toEqual(["owner-disabled"]);
		expect(item.severity).toBe("high");
	});

	it("flags an owner the connected directory does not know, but only when a directory is connected", () => {
		const unknown = evidence({ people: new Map([["someone.else@example.com", true]]) });
		expect(assessKeys(unknown, NOW)[0].issues).toEqual(["owner-not-in-directory"]);
		expect(assessKeys(evidence({ people: new Map() }), NOW)).toEqual([]);
	});

	it("matches the owner case-insensitively", () => {
		expect(assessKeys(evidence({ keys: [key({ ownerEmail: "Ana@Example.com" })] }), NOW)).toEqual([]);
	});

	it("calls a key stale on the vendor's last-used date, or on the last day it was billed, whichever is later", () => {
		const old = key({ lastUsedAt: "2026-05-01T00:00:00Z" });
		expect(assessKeys(evidence({ keys: [old] }), NOW)[0].issues).toEqual(["stale"]);
		// Billed last week: the vendor's own date is simply behind.
		expect(assessKeys(evidence({ keys: [old], lastBilled: new Map([["key_1", "2026-09-20"]]) }), NOW)).toEqual([]);
	});

	it("reports the later of the two as the key's last activity", () => {
		const [item] = assessKeys(
			evidence({ keys: [key({ lastUsedAt: "2026-03-01T00:00:00Z" })], lastBilled: new Map([["key_1", "2026-04-02"]]) }),
			NOW
		);
		expect(item.lastActivity).toBe("2026-04-02T00:00:00.000Z");
	});

	it("reads ClickHouse's own timestamp format", () => {
		const [item] = assessKeys(evidence({ keys: [key({ lastUsedAt: "2026-03-01 10:20:30.000" })] }), NOW);
		expect(item.lastActivity).toBe("2026-03-01T10:20:30.000Z");
	});

	it("calls an OpenAI key never used when the vendor reports no use since it was created", () => {
		const never = key({ lastUsedAt: null, createdAt: "2026-07-01T00:00:00Z" });
		expect(assessKeys(evidence({ keys: [never] }), NOW)[0].issues).toEqual(["never-used"]);
	});

	it("gives a new key time to be put to use", () => {
		const fresh = key({ lastUsedAt: null, createdAt: "2026-09-10T00:00:00Z" });
		expect(assessKeys(evidence({ keys: [fresh] }), NOW)).toEqual([]);
	});

	describe("a vendor that reports no last-used date", () => {
		const anthropic = key({
			source: "anthropic_costs",
			product: "Anthropic API",
			...ANTHROPIC,
			ownerEmail: "",
			ownerName: "",
			lastUsedAt: null,
			createdAt: "2025-01-01T00:00:00Z",
		});

		it("claims nothing about use without billing history to show it", () => {
			const items = assessKeys(evidence({ keys: [anthropic], observed: [ANTHROPIC] }), NOW);
			expect(items).toEqual([]);
		});

		it("claims silence only as far back as the billing history reaches", () => {
			// Two weeks of history is not enough to say a year-old key is unused.
			const short = evidence({ keys: [anthropic], observed: [ANTHROPIC], historySince: new Map([["anthropic_costs", "2026-09-13"]]) });
			expect(assessKeys(short, NOW)).toEqual([]);
			const long = evidence({ keys: [anthropic], observed: [ANTHROPIC], historySince: new Map([["anthropic_costs", "2026-06-01"]]) });
			expect(assessKeys(long, NOW)[0].issues).toEqual(["never-used"]);
		});

		it("calls a key with no owner and no computer using it unowned", () => {
			expect(assessKeys(evidence({ keys: [anthropic] }), NOW)[0].issues).toEqual(["unowned"]);
		});

		it("does not call a key unowned when a reporting computer uses it", () => {
			// The collector's hashes of the same key: hint and shape agree.
			expect(assessKeys(evidence({ keys: [anthropic], observed: [{ ...ANTHROPIC }] }), NOW)).toEqual([]);
		});

		it("does not count a different key, or an unhashed listing, as in use", () => {
			const other = vendorHintHashes(TENANT_KEY, "anthropic", "sk-ant-api03-" + "tPF...ZZZZ");
			expect(assessKeys(evidence({ keys: [anthropic], observed: [other] }), NOW)[0].issues).toEqual(["unowned"]);
			const unhashed = { ...anthropic, hintHash: "", shapeHash: "" };
			expect(assessKeys(evidence({ keys: [unhashed], observed: [{ hintHash: "", shapeHash: "" }] }), NOW)[0].issues).toEqual(["unowned"]);
		});
	});

	it("treats a service account's name as an owner", () => {
		expect(assessKeys(evidence({ keys: [key({ ownerEmail: "", ownerName: "ci-bot" })] }), NOW)).toEqual([]);
	});

	it("ignores keys the vendor no longer accepts", () => {
		const revoked = key({ status: "Inactive", lastUsedAt: "2025-01-01T00:00:00Z" });
		expect(assessKeys(evidence({ keys: [revoked] }), NOW)).toEqual([]);
	});

	it("lists the worst first, and the longest idle first within a severity", () => {
		const items = assessKeys(
			evidence({
				keys: [
					key({ keyId: "recent-stale", lastUsedAt: "2026-06-01T00:00:00Z" }),
					key({ keyId: "gone", ownerEmail: "left@example.com" }),
					key({ keyId: "old-stale", lastUsedAt: "2026-01-15T00:00:00Z" }),
				],
				people: new Map([
					["ana@example.com", true],
					["left@example.com", false],
				]),
			}),
			NOW
		);
		expect(items.map((i) => i.keyId)).toEqual(["gone", "old-stale", "recent-stale"]);
	});
});

describe("reading the evidence", () => {
	const TENANT = "db-1";

	beforeEach(() => {
		read.mockReset();
		read.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("shield360_vendor_keys")) {
				return {
					data: [
						{
							source: "openai_costs",
							key_id: "key_1",
							product: "OpenAI API",
							name: "old",
							hint: "",
							hint_hash: OPENAI.hintHash,
							shape_hash: OPENAI.shapeHash,
							project: "p",
							owner_email: "ana@example.com",
							owner_name: "Ana",
							status: "active",
							created_at: "2026-01-01 00:00:00.000",
							last_used_at: "\\N",
						},
					],
				};
			}
			if (query.includes("min(day)")) return { data: [{ source: "openai_costs", day: "2026-01-01" }] };
			if (query.includes("shield360_directory_people")) {
				// Listed by two connectors; the live account decides.
				return { data: [{ upn: "ana@example.com", email: "ana@example.com", enabled: 0 }, { upn: "", email: "ana@example.com", enabled: 1 }] };
			}
			return { data: [] };
		});
	});

	it("scopes every query to the tenant", async () => {
		await keyHygiene(TENANT, NOW);
		expect(read).toHaveBeenCalled();
		for (const [{ query }] of read.mock.calls) expect(query).toContain(tenantPredicate(TENANT));
	});

	it("assesses what it read", async () => {
		const report = await keyHygiene(TENANT, NOW);
		expect(report).toMatchObject({ connected: true, directoryConnected: true, checked: 1, staleAfterDays: 90 });
		expect(report.items.map((i) => [i.keyId, i.issues])).toEqual([["key_1", ["never-used"]]]);
		expect(report.items[0].token).toBe(`[key_hint:fp_${OPENAI.hintHash.slice(0, 8)}]`);
		expect(JSON.stringify(report)).not.toContain("WXYZ");
	});

	it("reads a tenant with no tables yet as not connected", async () => {
		read.mockResolvedValue({ err: "UNKNOWN_TABLE" });
		expect(await keyHygiene(TENANT, NOW)).toMatchObject({ connected: false, directoryConnected: false, checked: 0, items: [] });
	});
});
