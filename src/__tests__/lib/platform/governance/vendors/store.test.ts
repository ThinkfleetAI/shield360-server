/**
 * @jest-environment node
 *
 * Third-party vendor oversight, the store: every read and write is one
 * environment's (an id from another finds nothing); a vendor is recorded once;
 * linked findings must be the environment's own; the next review follows from
 * the last; and the procurement standard is the organisation's, drafted by one
 * person and approved by another, every version kept. And the daily reminders,
 * raised once per date.
 */
const { createVendorsDb } = require("../../../../fixtures/vendors-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/modules/jobs", () => ({ moduleJobGate: () => ({ allows: async () => true, allowsConfig: async () => true }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { VendorError } from "@/lib/platform/governance/vendors/errors";
import {
	approveStandardDraft,
	createVendor,
	deleteVendor,
	discardStandardDraft,
	getVendor,
	inForce,
	listStandards,
	listVendors,
	saveStandardDraft,
	standardForConfig,
	updateVendor,
} from "@/lib/platform/governance/vendors/store";
import { earliestLapse, runVendorReminders } from "@/lib/platform/governance/vendors/reminders";

const CFG_A = "cfg_a_00000001";
const CFG_B = "cfg_b_00000001";

beforeEach(() => {
	mockHolder.db = createVendorsDb({
		configs: [
			{ id: CFG_A, organisationId: "org_a", projectId: "prj_a" },
			{ id: CFG_B, organisationId: "org_b", projectId: "prj_b" },
		],
		findings: [
			{ id: "fnda00000001", databaseConfigId: CFG_A },
			{ id: "fndb00000001", databaseConfigId: CFG_B },
		],
	});
});

const refused = async (p: Promise<unknown>) => {
	try {
		await p;
	} catch (err) {
		return err as VendorError;
	}
	throw new Error("expected a refusal");
};

describe("vendor records", () => {
	it("records a vendor the inventory saw by its key, and one added by hand by its name", async () => {
		const seen = await createVendor(CFG_A, "user_a", { vendorKey: "vendor:openai", name: "OpenAI", category: "ai_provider" });
		expect(seen).toMatchObject({ vendorKey: "vendor:openai", origin: "inventory", createdByUserId: "user_a" });
		const manual = await createVendor(CFG_A, "user_a", { name: "Milliman, Inc.", category: "professional_services", professionalService: "actuarial" });
		expect(manual).toMatchObject({ vendorKey: "vendor:millimaninc", origin: "manual", professionalService: "actuarial" });
	});

	it("refuses a vendor already recorded in the environment, but not in another", async () => {
		await createVendor(CFG_A, "user_a", { name: "Acme", category: "data_provider" });
		const err = await refused(createVendor(CFG_A, "user_a", { name: "ACME", category: "data_provider" }));
		expect(err.status).toBe(409);
		await expect(createVendor(CFG_B, "user_b", { name: "Acme", category: "data_provider" })).resolves.toMatchObject({ vendorKey: "vendor:acme" });
	});

	it("refuses a bad key or field with the field named", async () => {
		expect((await refused(createVendor(CFG_A, "user_a", { vendorKey: "tool:cursor", name: "Cursor", category: "ai_provider" }))).field).toBe("vendorKey");
		expect((await refused(createVendor(CFG_A, "user_a", { name: "Acme", category: "bank" }))).field).toBe("category");
	});

	it("links only the environment's own findings", async () => {
		await expect(createVendor(CFG_A, "user_a", { name: "Acme", category: "other", findingIds: ["fnda00000001"] })).resolves.toMatchObject({ findingIds: ["fnda00000001"] });
		const err = await refused(createVendor(CFG_A, "user_a", { name: "Beta", category: "other", findingIds: ["fndb00000001"] }));
		expect([err.status, err.field]).toEqual([400, "findingIds"]);
	});

	it("never reads, changes or removes another environment's record", async () => {
		const v = await createVendor(CFG_A, "user_a", { name: "Acme", category: "other" });
		expect(await getVendor(CFG_B, v.id)).toBeNull();
		expect(await listVendors(CFG_B)).toEqual([]);
		expect((await refused(updateVendor(CFG_B, v.id, "user_b", { services: "x" }))).status).toBe(404);
		expect((await refused(deleteVendor(CFG_B, v.id))).status).toBe(404);
		expect(await getVendor(CFG_A, v.id)).toMatchObject({ services: "" });
	});

	it("changes fields, names what changed, dates the next review and ignores the key and environment in the body", async () => {
		const v = await createVendor(CFG_A, "user_a", { name: "Acme", category: "ai_provider" });
		const { vendor, changed } = await updateVendor(CFG_A, v.id, "user_b", {
			lastReviewedAt: "2026-06-01",
			reviewCadenceMonths: 6,
			systems: [{ assetKey: "model:pricing-glm-v3", role: "supplies" }],
			vendorKey: "vendor:other",
			databaseConfigId: CFG_B,
		});
		expect(changed.sort()).toEqual(["lastReviewedAt", "reviewCadenceMonths", "systems"]);
		expect(vendor).toMatchObject({ vendorKey: "vendor:acme", nextReviewAt: "2026-12-01", assetKeys: ["model:pricing-glm-v3"], updatedByUserId: "user_b" });
		expect((await updateVendor(CFG_A, v.id, "user_b", { lastReviewedAt: "2026-06-01" })).changed).toEqual([]);
	});

	it("removes a record", async () => {
		const v = await createVendor(CFG_A, "user_a", { name: "Acme", category: "other" });
		await deleteVendor(CFG_A, v.id);
		expect(await listVendors(CFG_A)).toEqual([]);
	});
});

describe("the procurement standard", () => {
	const NOW = new Date("2026-10-28T12:00:00.000Z");

	it("is the default baseline until a version is approved", async () => {
		expect(await standardForConfig(CFG_A, NOW)).toMatchObject({ version: null });
		await saveStandardDraft("org_a", "user_a", { requirements: ["questionnaire"] });
		expect(await standardForConfig(CFG_A, NOW)).toMatchObject({ version: null });
	});

	it("keeps one draft, changed in place, and needs a second person to approve it", async () => {
		const first = await saveStandardDraft("org_a", "user_a", { requirements: ["questionnaire", "audit_rights"], effectiveDate: "2026-10-01" });
		expect(first).toMatchObject({ created: true, standard: { version: 1, status: "draft" } });
		const again = await saveStandardDraft("org_a", "user_a", { materialOnly: true });
		expect(again).toMatchObject({ created: false, changed: ["materialOnly"], standard: { version: 1, requirements: ["questionnaire", "audit_rights"] } });
		expect((await refused(approveStandardDraft("org_a", "user_a", NOW))).status).toBe(403);
		const approved = await approveStandardDraft("org_a", "user_b", NOW);
		expect(approved).toMatchObject({ status: "approved", approvedByUserId: "user_b", effectiveDate: "2026-10-01" });
		expect(await standardForConfig(CFG_A, NOW)).toMatchObject({ version: 1, materialOnly: true, requirements: ["questionnaire", "audit_rights"] });
	});

	it("starts the next draft from the latest version and keeps the approved one in force until the new one's effective date", async () => {
		await saveStandardDraft("org_a", "user_a", { requirements: ["questionnaire"], effectiveDate: "2026-01-01" });
		await approveStandardDraft("org_a", "user_b", NOW);
		const next = await saveStandardDraft("org_a", "user_b", { requirements: ["questionnaire", "insurance"], effectiveDate: "2027-01-01" });
		expect(next.standard).toMatchObject({ version: 2, status: "draft" });
		await approveStandardDraft("org_a", "user_a", NOW);
		const versions = await listStandards("org_a");
		expect(versions.map((v) => [v.version, v.status])).toEqual([
			[2, "approved"],
			[1, "approved"],
		]);
		expect(inForce(versions, NOW).version).toBe(1);
		expect(inForce(versions, new Date("2027-01-02T00:00:00Z")).version).toBe(2);
	});

	it("approves a draft with no effective date from today, refuses one with no requirement, and discards a draft", async () => {
		await saveStandardDraft("org_a", "user_a", { requirements: [] });
		expect((await refused(approveStandardDraft("org_a", "user_b", NOW))).field).toBe("requirements");
		await saveStandardDraft("org_a", "user_a", { requirements: ["insurance"] });
		expect(await approveStandardDraft("org_a", "user_b", NOW)).toMatchObject({ effectiveDate: "2026-10-28" });
		await saveStandardDraft("org_a", "user_a", { summary: "next" });
		await discardStandardDraft("org_a");
		expect((await refused(discardStandardDraft("org_a"))).status).toBe(404);
	});

	it("is per organization", async () => {
		await saveStandardDraft("org_a", "user_a", { requirements: ["insurance"] });
		await approveStandardDraft("org_a", "user_b", NOW);
		expect(await standardForConfig(CFG_B, NOW)).toMatchObject({ version: null });
		expect(await listStandards("org_b")).toEqual([]);
	});
});

describe("reminders", () => {
	const NOW = new Date("2026-10-28T06:00:00.000Z");
	const emit = jest.fn(async (event: Record<string, unknown>) => void event);

	beforeEach(() => emit.mockClear());

	it("pick the earliest lapse among dated evidence", () => {
		expect(
			earliestLapse({
				assuranceReports: [{ type: "soc2_type2", periodStart: null, periodEnd: "2025-11-15", expiresAt: null }],
				insuranceExpiresAt: new Date("2027-01-01"),
				questionnaireDate: null,
				contractEnd: new Date("2026-11-01"),
				autoRenews: true,
			})
		).toEqual({ item: "assurance_report", day: "2026-11-15" });
		expect(earliestLapse({ assuranceReports: [], insuranceExpiresAt: null, questionnaireDate: null, contractEnd: null, autoRenews: false })).toBeNull();
	});

	it("raise an overdue review and lapsing evidence once per date, with the vendor's plain name and no typed text", async () => {
		const v = await createVendor(CFG_A, "user_a", {
			name: "Acme AI",
			category: "ai_provider",
			lastReviewedAt: "2025-09-01",
			insuranceExpiresAt: "2026-11-10",
			services: "Prices Jane Doe's policy",
		});
		const first = await runVendorReminders(NOW, { emit });
		expect(first).toMatchObject({ reviews: { overdue: 1, alerts: 1 }, expiring: { due: 1, alerts: 1 }, failed: 0 });
		const events = emit.mock.calls.map(([e]) => e);
		expect(events.map((e) => e.kind).sort()).toEqual(["vendor.evidence_expiring", "vendor.review_overdue"]);
		for (const e of events) {
			expect(e).toMatchObject({ organisationId: "org_a", projectId: "prj_a", databaseConfigId: CFG_A, link: `/compliance/vendors?vendor=${v.id}` });
			expect(String(e.title)).toContain("Acme AI");
			expect(JSON.stringify(e)).not.toContain("Jane");
		}
		expect((await runVendorReminders(NOW, { emit })).reviews.alerts + (await runVendorReminders(NOW, { emit })).expiring.alerts).toBe(0);
		expect(emit).toHaveBeenCalledTimes(2);
	});

	it("raise nothing for an offboarded vendor, and leave out a name that is not plain", async () => {
		await createVendor(CFG_A, "user_a", { name: "Gone", category: "other", status: "offboarded", lastReviewedAt: "2024-01-01" });
		await createVendor(CFG_A, "user_a", { name: "<script>", category: "other", lastReviewedAt: "2024-01-01" });
		await runVendorReminders(NOW, { emit });
		expect(emit).toHaveBeenCalledTimes(1);
		expect(String(emit.mock.calls[0][0].title)).toMatch(/^A vendor:/);
	});
});
