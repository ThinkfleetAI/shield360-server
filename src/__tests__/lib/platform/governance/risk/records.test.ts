/**
 * @jest-environment node
 *
 * The risk register's rows: what a person may send, the rules for accepting
 * and closing a risk, that a risk in another database config is never found
 * or changed, and that a person's export and erasure reach the free text
 * that names them.
 */
const { createRiskDb } = require("../../../../fixtures/risk-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));

import {
	MAX_ACCEPTANCE_DAYS,
	createRisk,
	eraseRisksNamingPerson,
	getRiskRow,
	isRiskId,
	parseRiskCreate,
	parseRiskUpdate,
	parseThreshold,
	risksNamingPerson,
	saveScoreThreshold,
	getScoreThreshold,
	toView,
	updateRisk,
} from "@/lib/platform/governance/risk/records";

const NOW = new Date("2026-09-30T12:00:00.000Z");
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000).toISOString().slice(0, 10);
const valid = { title: "Customer data in a vendor's model", category: "vendor", likelihood: 3, impact: 4 };

beforeEach(() => {
	mockHolder.db = createRiskDb();
});

async function seed(patch: Record<string, unknown> = {}, tenant = "cfg_a") {
	const [, fields] = parseRiskCreate({ ...valid, ...patch }, NOW);
	return createRisk(tenant, fields!, "user_a", NOW);
}

describe("parseRiskCreate", () => {
	it("needs a title, a category, likelihood and impact from 1 to 5", () => {
		expect(parseRiskCreate(valid, NOW)[0]).toBeNull();
		expect(parseRiskCreate({ ...valid, title: "  " }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskCreate({ ...valid, category: "weather" }, NOW)[0]).toEqual(expect.any(String));
		for (const bad of [0, 6, 2.5, "3", null]) expect(parseRiskCreate({ ...valid, likelihood: bad }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskCreate({ title: "x", category: "other" }, NOW)[0]).toEqual(expect.any(String));
	});

	it("refuses anything but an object, over-long text, control characters in a title, and bad asset keys", () => {
		for (const body of [null, [], "risk", 3]) expect(parseRiskCreate(body, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskCreate({ ...valid, title: "x".repeat(201) }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskCreate({ ...valid, title: "a\u0000b" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskCreate({ ...valid, assetKeys: ["cursor"] }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskCreate({ ...valid, assetKeys: Array.from({ length: 21 }, (_, i) => `tool:t${i}`) }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskCreate({ ...valid, assetKeys: ["tool:cursor", "tool:cursor"] }, NOW)[1]?.assetKeys).toEqual(["tool:cursor"]);
	});

	it("starts a risk open or being treated, never accepted or closed", () => {
		expect(parseRiskCreate({ ...valid, status: "treating" }, NOW)[0]).toBeNull();
		expect(parseRiskCreate({ ...valid, status: "accepted" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskCreate({ ...valid, status: "closed" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskCreate({ ...valid, acceptanceRationale: "fine" }, NOW)[0]).toEqual(expect.any(String));
	});

	it("ignores a database config id in the body", () => {
		const [, fields] = parseRiskCreate({ ...valid, databaseConfigId: "cfg_b" }, NOW);
		expect(fields).not.toHaveProperty("databaseConfigId");
	});
});

describe("parseRiskUpdate", () => {
	it("needs a valid id and something to change", () => {
		expect(isRiskId("cm1abcdefghij")).toBe(true);
		for (const id of ["", "x", "../../etc", "a b c d e f g h", "x".repeat(65), 7]) expect(isRiskId(id)).toBe(false);
		expect(parseRiskUpdate({ id: "../oops", owner: "x" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskUpdate({ id: "cm1abcdefghij" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskUpdate({ id: "cm1abcdefghij", status: "solved" }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskUpdate({ id: "cm1abcdefghij", treatment: "ignore" }, NOW)[0]).toEqual(expect.any(String));
	});

	it("accepts an expiry after today and within the limit only", () => {
		const id = "cm1abcdefghij";
		expect(parseRiskUpdate({ id, status: "accepted", acceptanceExpiresAt: day(30) }, NOW)[0]).toBeNull();
		expect(parseRiskUpdate({ id, acceptanceExpiresAt: day(0) }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskUpdate({ id, acceptanceExpiresAt: day(-3) }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskUpdate({ id, acceptanceExpiresAt: day(MAX_ACCEPTANCE_DAYS + 2) }, NOW)[0]).toEqual(expect.any(String));
		expect(parseRiskUpdate({ id, acceptanceExpiresAt: "soon" }, NOW)[0]).toEqual(expect.any(String));
	});
});

describe("updateRisk", () => {
	it("refuses to accept a risk without a rationale and an expiry, and stamps who accepted it", async () => {
		const risk = await seed();
		const expiry = new Date(`${day(30)}T00:00:00Z`);
		const [noReason] = await updateRisk("cfg_a", risk.id, { status: "accepted", acceptanceExpiresAt: expiry }, "user_b", NOW);
		expect(noReason).toEqual({ err: expect.any(String), status: 400 });
		const [noExpiry] = await updateRisk("cfg_a", risk.id, { status: "accepted", acceptanceRationale: "Covered by contract" }, "user_b", NOW);
		expect(noExpiry).toEqual({ err: expect.any(String), status: 400 });

		const [err, saved] = await updateRisk("cfg_a", risk.id, { status: "accepted", acceptanceRationale: "Covered by contract", acceptanceExpiresAt: expiry }, "user_b", NOW);
		expect(err).toBeNull();
		expect(saved!.after).toEqual(expect.objectContaining({ status: "accepted", acceptedByUserId: "user_b", acceptedAt: NOW.toISOString(), acceptanceExpiresAt: expiry.toISOString(), treatment: "accept" }));
		expect(saved!.changed).toEqual(expect.arrayContaining(["status", "acceptanceRationale", "acceptanceExpiresAt", "acceptedByUserId"]));
	});

	it("refuses acceptance fields on a risk that is not being accepted, and clears the acceptance when a person withdraws it", async () => {
		const risk = await seed();
		const [refused] = await updateRisk("cfg_a", risk.id, { acceptanceRationale: "why" }, "user_b", NOW);
		expect(refused?.status).toBe(400);

		await updateRisk("cfg_a", risk.id, { status: "accepted", acceptanceRationale: "why", acceptanceExpiresAt: new Date(`${day(10)}T00:00:00Z`) }, "user_b", NOW);
		const [, saved] = await updateRisk("cfg_a", risk.id, { status: "treating" }, "user_b", NOW);
		expect(saved!.after).toEqual(expect.objectContaining({ status: "treating", acceptanceRationale: "", acceptanceExpiresAt: null, acceptedByUserId: null, acceptanceLapsed: false }));
	});

	it("stamps closedAt on closing and clears it on reopening", async () => {
		const risk = await seed();
		const [, closed] = await updateRisk("cfg_a", risk.id, { status: "closed" }, "user_b", NOW);
		expect(closed!.after.closedAt).toBe(NOW.toISOString());
		const [, reopened] = await updateRisk("cfg_a", risk.id, { status: "open" }, "user_b", NOW);
		expect(reopened!.after.closedAt).toBeNull();
	});

	it("never finds or changes a risk in another database config", async () => {
		const theirs = await seed({ title: "Theirs" }, "cfg_b");
		expect(await getRiskRow("cfg_a", theirs.id)).toBeNull();
		const [err] = await updateRisk("cfg_a", theirs.id, { owner: "me" }, "user_a", NOW);
		expect(err).toEqual({ err: expect.any(String), status: 404 });
		expect(mockHolder.db.aiRisk.rows.find((r: { id: string }) => r.id === theirs.id).owner).toBe("");
	});

	it("reports nothing changed when nothing did", async () => {
		const risk = await seed({ owner: "Sec" });
		const [, saved] = await updateRisk("cfg_a", risk.id, { owner: "Sec" }, "user_a", NOW);
		expect(saved!.changed).toEqual([]);
	});
});

describe("toView", () => {
	it("keeps evidence links inside Shield360 and marks a lapsed acceptance", async () => {
		const risk = await seed();
		const row = mockHolder.db.aiRisk.rows.find((r: { id: string }) => r.id === risk.id);
		Object.assign(row, { evidence: { count: 1, unit: "events", link: "https://evil.test/x", facts: {} }, acceptanceExpiresAt: new Date("2026-09-01"), status: "open" });
		const view = toView(row, NOW);
		expect(view.evidence?.link).toBe("");
		expect(view.acceptanceLapsed).toBe(true);
		Object.assign(row, { evidence: { count: 1, unit: "events", link: "//evil.test", facts: {} } });
		expect(toView(row, NOW).evidence?.link).toBe("");
	});
});

describe("threshold", () => {
	it("takes a whole number from 1 to 100, defaulting to 70", async () => {
		expect(await getScoreThreshold("cfg_a")).toBe(70);
		for (const bad of [0, 101, 50.5, "60", null]) expect(parseThreshold({ scoreThreshold: bad })[0]).toEqual(expect.any(String));
		expect(parseThreshold({ scoreThreshold: 55 })).toEqual([null, 55]);
		expect(await saveScoreThreshold("cfg_a", 55, "user_a")).toEqual({ before: 70, after: 55 });
		expect(await getScoreThreshold("cfg_a")).toBe(55);
		expect(await getScoreThreshold("cfg_b")).toBe(70);
	});
});

describe("people", () => {
	const identity = { names: ["ana"], emails: ["ana@acme.test"] };

	it("finds the risks whose free text names the person as a whole word, in the given configs only", async () => {
		await seed({ title: "Ana's laptop sends code to AI" });
		await seed({ owner: "ana@acme.test" });
		await seed({ title: "Key management", description: "banana" });
		await seed({ title: "Ana elsewhere" }, "cfg_other");
		const found = await risksNamingPerson(["cfg_a"], identity);
		expect(found.map((r) => r.title).sort()).toEqual(["Ana's laptop sends code to AI", "Customer data in a vendor's model"]);
		expect(found.every((r) => r.databaseConfigId === "cfg_a")).toBe(true);
	});

	it("erases only the fields that name the person, keeping the risk and a neutral title", async () => {
		const named = await seed({ title: "Ana's laptop", treatmentPlan: "Ask Ana", owner: "Security" });
		const count = await eraseRisksNamingPerson(["cfg_a"], identity);
		expect(count).toBe(1);
		const row = mockHolder.db.aiRisk.rows.find((r: { id: string }) => r.id === named.id);
		expect(row).toEqual(expect.objectContaining({ treatmentPlan: "", owner: "Security", category: "vendor" }));
		expect(row.title).not.toMatch(/ana/i);
		expect(await risksNamingPerson(["cfg_a"], identity)).toEqual([]);
	});
});
