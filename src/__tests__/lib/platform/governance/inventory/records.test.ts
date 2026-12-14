/**
 * @jest-environment node
 */
// What people record about an inventory asset: what a change must look like,
// that it stays in its own database config, and that a rating always says why.
const { createInventoryDb } = require("../../../../fixtures/inventory-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));

import { loadRecords, parseHumanFieldsUpdate, saveRecord, textNames, MAX_NOTES } from "@/lib/platform/governance/inventory/records";

const NOW = new Date("2026-09-28T12:00:00Z");

beforeEach(() => {
	mockHolder.db = createInventoryDb();
});

describe("parseHumanFieldsUpdate", () => {
	it("accepts the fields it knows, trimmed, and keeps fields left out", () => {
		expect(
			parseHumanFieldsUpdate({ key: "tool:cursor", owner: "  Platform team ", riskRating: "high", riskRationale: "Sends code out", reviewedAt: "2026-09-27", statusOverride: "under_review" }, NOW)
		).toEqual([
			null,
			{
				key: "tool:cursor",
				patch: { owner: "Platform team", riskRating: "high", riskRationale: "Sends code out", reviewedAt: new Date("2026-09-27T00:00:00Z"), statusOverride: "under_review" },
			},
		]);
		expect(parseHumanFieldsUpdate({ key: "tool:cursor", notes: "x" }, NOW)[1]?.patch).toEqual({ notes: "x" });
		// Empty clears a rating, a status and a review date.
		expect(parseHumanFieldsUpdate({ key: "tool:cursor", riskRating: "", statusOverride: null, reviewedAt: null }, NOW)[1]?.patch).toEqual({
			riskRating: null,
			statusOverride: null,
			reviewedAt: null,
		});
	});

	it("ignores a database config id in the body: the tenant is always the caller's", () => {
		expect(parseHumanFieldsUpdate({ key: "tool:cursor", owner: "A", databaseConfigId: "cfg_other" }, NOW)[1]).toEqual({ key: "tool:cursor", patch: { owner: "A" } });
	});

	it.each([
		["a list", []],
		["no body", null],
		["a bad key", { key: "cursor", owner: "A" }],
		["a key of an unknown kind", { key: "secret:x", owner: "A" }],
		["a rating it does not know", { key: "tool:cursor", riskRating: "extreme" }],
		["a status it does not know", { key: "tool:cursor", statusOverride: "approved" }],
		["owner that is not text", { key: "tool:cursor", owner: 3 }],
		["notes too long", { key: "tool:cursor", notes: "x".repeat(MAX_NOTES + 1) }],
		["a review date that is not a date", { key: "tool:cursor", reviewedAt: "last week" }],
		["a review date in the future", { key: "tool:cursor", reviewedAt: "2026-12-01" }],
		["nothing to change", { key: "tool:cursor" }],
	])("refuses %s", (_label, body) => {
		const [err, update] = parseHumanFieldsUpdate(body, NOW);
		expect(update).toBeNull();
		expect(typeof err).toBe("string");
	});
});

describe("saveRecord", () => {
	it("creates the entry, says what changed, and reads it back per config", async () => {
		const [err, saved] = await saveRecord("cfg_a", "tool:cursor", { owner: "Platform team", notes: "" }, "user_1");
		expect(err).toBeNull();
		expect(saved?.before).toBeNull();
		expect(saved?.changed).toEqual(["owner"]);
		expect(saved?.after).toEqual(expect.objectContaining({ owner: "Platform team", updatedByUserId: "user_1" }));
		expect((await loadRecords("cfg_a")).get("tool:cursor")?.owner).toBe("Platform team");
		expect((await loadRecords("cfg_b")).size).toBe(0);
	});

	it("never touches another config's entry for the same asset", async () => {
		await saveRecord("cfg_b", "tool:cursor", { owner: "Other org" }, "user_2");
		await saveRecord("cfg_a", "tool:cursor", { owner: "Platform team" }, "user_1");
		expect((await loadRecords("cfg_b")).get("tool:cursor")?.owner).toBe("Other org");
		expect(mockHolder.db.aiInventoryRecord.rows).toHaveLength(2);
	});

	it("refuses a risk rating without a rationale, including one left from before", async () => {
		expect((await saveRecord("cfg_a", "tool:cursor", { riskRating: "high" }, "u"))[0]).toMatch(/why/i);
		await saveRecord("cfg_a", "tool:cursor", { riskRating: "high", riskRationale: "Sends code out" }, "u");
		expect((await saveRecord("cfg_a", "tool:cursor", { riskRationale: "" }, "u"))[0]).toMatch(/why/i);
		const [, cleared] = await saveRecord("cfg_a", "tool:cursor", { riskRating: null, riskRationale: "" }, "u");
		expect(cleared?.changed.sort()).toEqual(["riskRating", "riskRationale"]);
		expect(cleared?.before?.riskRating).toBe("high");
	});

	it("reports nothing changed when the values are the same", async () => {
		await saveRecord("cfg_a", "tool:cursor", { owner: "A", reviewedAt: new Date("2026-09-01T00:00:00Z") }, "u");
		const [, again] = await saveRecord("cfg_a", "tool:cursor", { owner: "A", reviewedAt: new Date("2026-09-01T00:00:00Z") }, "u");
		expect(again?.changed).toEqual([]);
	});
});

describe("textNames", () => {
	it("finds a person named as a whole word, in any case", () => {
		expect(textNames("Ask Ana before renewing", ["ana"])).toBe(true);
		expect(textNames("owner: ana@acme.test", ["ana@acme.test"])).toBe(true);
		expect(textNames("Signed off by management", ["ana"])).toBe(false);
		expect(textNames("", ["ana"])).toBe(false);
	});
});

describe("accountability and decisions", () => {
	it("accepts a business owner, purpose, use case, conditions and a future expiry", () => {
		const [err, update] = parseHumanFieldsUpdate(
			{ key: "tool:cursor", businessOwner: " Head of Support ", purpose: "Draft replies", useCase: "Customer support", statusOverride: "exception", conditions: "No customer data", decisionExpiresAt: "2026-12-31" },
			NOW
		);
		expect(err).toBeNull();
		expect(update?.patch).toEqual({
			businessOwner: "Head of Support",
			purpose: "Draft replies",
			useCase: "Customer support",
			statusOverride: "exception",
			conditions: "No customer data",
			decisionExpiresAt: new Date("2026-12-31T00:00:00Z"),
		});
		expect(parseHumanFieldsUpdate({ key: "tool:cursor", statusOverride: "rejected" }, NOW)[1]?.patch).toEqual({ statusOverride: "rejected" });
	});

	it.each([
		["an expiry today or earlier", { decisionExpiresAt: "2026-09-28" }],
		["an expiry years ahead", { decisionExpiresAt: "2031-01-01" }],
		["an expiry that is not a date", { decisionExpiresAt: "soon" }],
		["a use case that is too long", { useCase: "x".repeat(201) }],
		["a purpose that is not text", { purpose: 5 }],
	])("refuses %s", (_label, fields) => {
		const [err, update] = parseHumanFieldsUpdate({ key: "tool:cursor", ...fields }, NOW);
		expect(update).toBeNull();
		expect(typeof err).toBe("string");
	});

	it("stamps who decided and when, and only when the decision changes", async () => {
		const [, first] = await saveRecord("cfg_a", "tool:cursor", { statusOverride: "exception", conditions: "No customer data" }, "user_1", NOW);
		expect(first?.after).toEqual(expect.objectContaining({ statusOverride: "exception", decidedByUserId: "user_1", decidedAt: NOW.toISOString() }));

		const later = new Date("2026-09-29T12:00:00Z");
		const [, notes] = await saveRecord("cfg_a", "tool:cursor", { notes: "Checked" }, "user_2", later);
		expect(notes?.after).toEqual(expect.objectContaining({ decidedByUserId: "user_1", decidedAt: NOW.toISOString(), updatedByUserId: "user_2" }));

		const [, renewed] = await saveRecord("cfg_a", "tool:cursor", { decisionExpiresAt: new Date("2027-03-31T00:00:00Z") }, "user_2", later);
		expect(renewed?.changed).toEqual(["decisionExpiresAt"]);
		expect(renewed?.after).toEqual(expect.objectContaining({ decidedByUserId: "user_2", decidedAt: later.toISOString() }));
	});

	it("refuses conditions or an expiry with no status for them to qualify", async () => {
		expect((await saveRecord("cfg_a", "tool:cursor", { conditions: "Only on test data" }, "u", NOW))[0]).toMatch(/status/i);
		expect((await saveRecord("cfg_a", "tool:cursor", { decisionExpiresAt: new Date("2026-12-31T00:00:00Z") }, "u", NOW))[0]).toMatch(/status/i);
		expect(mockHolder.db.aiInventoryRecord.rows).toHaveLength(0);
	});

	it("clears the conditions, expiry and decider when the status goes back to the approved list", async () => {
		await saveRecord("cfg_a", "tool:cursor", { statusOverride: "exception", conditions: "Test data only", decisionExpiresAt: new Date("2026-12-31T00:00:00Z") }, "user_1", NOW);
		const [err, cleared] = await saveRecord("cfg_a", "tool:cursor", { statusOverride: null }, "user_1", NOW);
		expect(err).toBeNull();
		expect(cleared?.changed.sort()).toEqual(["conditions", "decisionExpiresAt", "statusOverride"]);
		expect(cleared?.after).toEqual(expect.objectContaining({ statusOverride: null, conditions: "", decisionExpiresAt: null, decidedByUserId: null, decidedAt: null }));
	});
});
