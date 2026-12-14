/** @jest-environment node */
// SHIELD: trust center — live controls come only from the configured trust
// organization's environment, and carry no evidence, reasons or check counts.
const mockSnapshotFindFirst = jest.fn();
const mockSnapshotFindMany = jest.fn();
const mockConfigFindFirst = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		controlStatusSnapshot: { findFirst: (...a: unknown[]) => mockSnapshotFindFirst(...a), findMany: (...a: unknown[]) => mockSnapshotFindMany(...a) },
		databaseConfig: { findFirst: (...a: unknown[]) => mockConfigFindFirst(...a) },
	},
}));

import { NO_CONTROLS, iso42001Clause, publicStatus, readTrustControls, toTrustControls, trustEnvironment } from "@/lib/trust/controls";

const DAY = new Date("2026-11-17T00:00:00Z");
const WRITTEN = new Date("2026-11-18T00:05:00Z");
const row = (controlId: string, status: string, extra: Record<string, unknown> = {}) => ({ framework: "iso_42001", controlId, status, day: DAY, createdAt: WRITTEN, ...extra });

beforeEach(() => jest.clearAllMocks());

describe("toTrustControls", () => {
	it("maps statuses to public words and drops anything it does not know", () => {
		expect(publicStatus("met")).toBe("passing");
		expect(publicStatus("gap")).toBe("attention");
		expect(publicStatus("no_evidence")).toBe("attention");
		expect(publicStatus("not_applicable")).toBe("not_applicable");
		expect(publicStatus("other")).toBeNull();
		expect(iso42001Clause("A.10.3")).toBe("A.10");
	});

	it("gives each control only its id, title, category, status and day, in pack order", () => {
		const rows = [
			row("A.6.2.7", "gap", { reasons: ["audit.active"], checksGap: 2, evidenceRef: "https://internal/evidence" }),
			row("A.2.2", "met"),
			row("A.9.9.9", "met"),
			row("A.3.2", "not_applicable"),
		];
		const result = toTrustControls(rows, ["iso_42001"]);
		expect(result.available).toBe(true);
		expect(result.asOf).toBe("2026-11-17");
		expect(result.updatedAt).toBe(WRITTEN.toISOString());
		expect(result.controls.map((c) => c.controlId)).toEqual(["A.2.2", "A.3.2", "A.6.2.7"]);
		for (const control of result.controls) {
			expect(Object.keys(control).sort()).toEqual(["category", "controlId", "framework", "lastChecked", "status", "title"]);
		}
		expect(JSON.stringify(result)).not.toMatch(/audit\.active|internal\/evidence|checksGap/);
		expect(result.controls.find((c) => c.controlId === "A.6.2.7")).toMatchObject({ category: "A.6", status: "attention", lastChecked: "2026-11-17" });
		expect(result.summary).toEqual({ passing: 1, attention: 1, notApplicable: 1 });
	});

	it("is empty with no rows", () => {
		expect(toTrustControls([], ["iso_42001"])).toBe(NO_CONTROLS);
	});
});

describe("readTrustControls", () => {
	it("reads nothing when no trust organization is configured", async () => {
		expect(await readTrustControls({})).toBe(NO_CONTROLS);
		expect(mockSnapshotFindFirst).not.toHaveBeenCalled();
		expect(mockConfigFindFirst).not.toHaveBeenCalled();
	});

	it("refuses a named environment that is not the trust organization's", async () => {
		mockConfigFindFirst.mockResolvedValue(null);
		expect(await readTrustControls({ SHIELD360_TRUST_ORG_ID: "org-shield", SHIELD360_TRUST_DATABASE_CONFIG_ID: "cfg-customer" })).toBe(NO_CONTROLS);
		expect(mockConfigFindFirst).toHaveBeenCalledWith({ where: { id: "cfg-customer", project: { organisationId: "org-shield" } }, select: { id: true } });
		expect(mockSnapshotFindMany).not.toHaveBeenCalled();
	});

	it("picks the trust organization's newest environment and reads only its public columns for one day", async () => {
		mockSnapshotFindFirst.mockResolvedValueOnce({ databaseConfigId: "cfg-shield" }).mockResolvedValueOnce({ day: DAY });
		mockSnapshotFindMany.mockResolvedValue([row("A.2.2", "met")]);
		const result = await readTrustControls({ SHIELD360_TRUST_ORG_ID: "org-shield" });
		expect(result.controls).toHaveLength(1);
		expect(mockSnapshotFindFirst.mock.calls[0][0].where).toEqual({ databaseConfig: { project: { organisationId: "org-shield" } } });
		const query = mockSnapshotFindMany.mock.calls[0][0];
		expect(query.where).toEqual({ databaseConfigId: "cfg-shield", framework: { in: ["iso_42001"] }, day: DAY });
		expect(Object.keys(query.select).sort()).toEqual(["controlId", "createdAt", "day", "framework", "status"]);
	});

	it("ignores a malformed organization id", async () => {
		expect(await trustEnvironment({ SHIELD360_TRUST_ORG_ID: "org' OR 1=1" })).toBeNull();
	});
});
