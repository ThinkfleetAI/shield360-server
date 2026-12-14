/** @jest-environment node */
// SHIELD: trust center — the public page's data: nothing from a customer
// organization, controls only from the trust organization, no evidence, and
// no policy text before it is approved.
const mockControls = jest.fn();
jest.mock("@/lib/trust/controls", () => ({
	...jest.requireActual("@/lib/trust/controls"),
	readTrustControls: (...a: unknown[]) => mockControls(...a),
}));
const mockPolicyRows: Record<string, unknown>[] = [];
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		trustComplianceStatus: { findMany: jest.fn(async () => [{ key: "iso_42001", status: "audit_in_progress", note: "Stage 1 booked", updatedAt: new Date(), updatedByUserId: "u-admin" }]) },
		trustPolicyState: { findMany: jest.fn(async () => mockPolicyRows) },
	},
}));

import { renderToStaticMarkup } from "react-dom/server";
import TrustPage from "@/components/trust/trust-page";
import getMessage from "@/constants/messages";
import { NO_CONTROLS } from "@/lib/trust/controls";
import { clearTrustCenterCache, publicPolicyText, readTrustCenter } from "@/lib/trust/public";

const saved = { ...process.env };
const m = getMessage();

beforeEach(() => {
	jest.clearAllMocks();
	clearTrustCenterCache();
	mockPolicyRows.length = 0;
	process.env.SHIELD360_EDITION = "cloud";
	mockControls.mockResolvedValue({
		available: true,
		asOf: "2026-11-17",
		updatedAt: "2026-11-18T00:05:00.000Z",
		controls: [{ framework: "iso_42001", controlId: "A.2.2", title: "AI policy", category: "A.2", status: "passing", lastChecked: "2026-11-17" }],
		summary: { passing: 1, attention: 0, notApplicable: 0 },
	});
});
afterAll(() => {
	process.env = saved;
});

describe("readTrustCenter", () => {
	it("does not exist outside the cloud edition", async () => {
		process.env.SHIELD360_EDITION = "enterprise";
		expect(await readTrustCenter()).toBeNull();
		expect(mockControls).not.toHaveBeenCalled();
	});

	it("holds only Shield360's own statuses, the trust organization's controls, the catalog and the site key", async () => {
		const data = (await readTrustCenter())!;
		expect(Object.keys(data).sort()).toEqual(["botCheckSiteKey", "compliance", "controls", "policies", "subprocessors"]);
		expect(data.compliance.find((c) => c.key === "iso_42001")).toEqual({ key: "iso_42001", status: "audit_in_progress", note: "Stage 1 booked" });
		// Who changed it is not public.
		expect(JSON.stringify(data)).not.toContain("u-admin");
		expect(data.policies.every((p) => p.visibility === "coming_soon")).toBe(true);
		expect(data.botCheckSiteKey).toBeNull();
	});

	it("keeps a failing controls read from breaking the page", async () => {
		mockControls.mockRejectedValue(new Error("db down"));
		expect((await readTrustCenter())!.controls).toBe(NO_CONTROLS);
	});

	it("reads the database at most once a minute", async () => {
		await readTrustCenter(1_000);
		await readTrustCenter(30_000);
		expect(mockControls).toHaveBeenCalledTimes(1);
		await readTrustCenter(62_000);
		expect(mockControls).toHaveBeenCalledTimes(2);
	});
});

describe("publicPolicyText", () => {
	it("serves no draft, even when a row says it is approved and public", async () => {
		mockPolicyRows.push({ slug: "information-security", approved: true, access: "public", approvedAt: new Date() });
		expect(await publicPolicyText("information-security")).toBeNull();
		expect(await publicPolicyText("not-a-policy")).toBeNull();
	});
});

describe("the page", () => {
	it("shows every section honestly, with the form off and the policies coming soon", async () => {
		const html = renderToStaticMarkup(TrustPage({ data: (await readTrustCenter())!, now: Date.parse("2026-11-18T01:05:00Z") }));
		for (const id of Object.keys(m.TRUST_NAV)) expect(html).toContain(`id="${id}"`);
		expect(html).toContain(m.TRUST_NO_CERTIFICATION_NOTE);
		expect(html).toContain("A.2.2");
		expect(html).toContain(m.TRUST_CONTROLS_UPDATED("1 hour ago"));
		expect(html).toContain(m.TRUST_RESOURCES_COMING_SOON_NOTE);
		expect(html).toContain(m.TRUST_REQUEST_FORM_OFF(m.TRUST_SECURITY_EMAIL).replace(/'/g, "&#x27;"));
		expect(html).toContain(m.TRUST_SUBPROCESSORS.clickhouse_cloud!.name);
		expect(html).toContain(`mailto:${m.TRUST_SECURITY_EMAIL}?`);
		expect(html).not.toContain("developers@shield360.ai");
		expect(html).not.toContain("/trust/policies/");
	});
});
