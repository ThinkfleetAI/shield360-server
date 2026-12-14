/**
 * @jest-environment jsdom
 *
 * SHIELD: third-party vendor oversight — Compliance program → Vendors:
 * loading, error with retry, empty, the list with each vendor's due diligence
 * status and what is missing, the read-only state, an unrecorded vendor
 * opening the form prefilled, and one vendor's detail.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Vendors from "@/components/(playground)/vendors/vendors";
import getMessage from "@/constants/messages";
import { DEFAULT_STANDARD, VENDOR_DEFAULTS, type Vendor } from "@/lib/platform/governance/vendors/types";
import { UNRECORDED_FACTS, assessVendor, buildVendorRows, summariseVendorRows } from "@/lib/platform/governance/vendors/assess";

const m = getMessage();
const NOW = new Date("2026-10-28T12:00:00.000Z");
const recorded: Vendor = {
	...VENDOR_DEFAULTS,
	id: "vnd0000000001",
	vendorKey: "vendor:milliman",
	name: "Milliman",
	origin: "manual",
	category: "professional_services",
	professionalService: "actuarial",
	assetKeys: [],
	nextReviewAt: "2027-01-01",
	lastReviewedAt: "2026-01-01",
	auditRights: true,
	createdByUserId: null,
	updatedByUserId: null,
	createdAt: NOW.toISOString(),
	updatedAt: NOW.toISOString(),
};
const rows = buildVendorRows([recorded], [{ key: "vendor:mistral", name: "Mistral", owner: "", status: "approved", active: true, lastSeen: null }], DEFAULT_STANDARD, NOW);
const list = (patch: Record<string, unknown> = {}) => ({ rows, summary: summariseVendorRows(rows), standard: DEFAULT_STANDARD, inventoryRead: true, canManage: true, options: { systems: [], findings: [] }, ...patch });

type Route = (url: string, init?: RequestInit) => { ok?: boolean; body: unknown };
function serve(route: Route) {
	(global as any).fetch = jest.fn(async (url: string, init?: RequestInit) => {
		const r = route(url, init);
		return { ok: r.ok ?? true, json: async () => r.body };
	});
}
const defaults: Route = (url) => {
	if (url.startsWith("/api/governance/vendors/vnd0000000001"))
		return { body: { data: { vendor: recorded, assessment: assessVendor(recorded, DEFAULT_STANDARD, NOW), standard: DEFAULT_STANDARD, assetNames: {}, findings: [], canManage: true } } };
	return { body: { data: list() } };
};

describe("Vendors", () => {
	it("shows loading, then the list with the standard in force, each vendor's status and what is missing", async () => {
		serve(defaults);
		render(<Vendors />);
		expect(screen.getByText(m.VENDORS_LOADING)).toBeTruthy();
		await screen.findByText("Milliman");
		expect(screen.getByText("Mistral")).toBeTruthy();
		expect(screen.getByText(m.VENDORS_UNRECORDED_ACTION)).toBeTruthy();
		expect(within(screen.getByRole("table")).getAllByText(m.VENDORS_DD_STATUS_LABELS.missing)).toHaveLength(2);
		expect(screen.getByText(new RegExp(m.VENDORS_STANDARD_DEFAULT_IN_FORCE))).toBeTruthy();
		expect(screen.getByText(m.VENDORS_EXPORT_CSV).closest("a")!.getAttribute("href")).toBe("/api/governance/vendors/export?format=csv");
		expect(assessVendor(UNRECORDED_FACTS, DEFAULT_STANDARD, NOW).failing.length).toBeGreaterThan(0);
	});

	it("shows the error with a retry, and the empty state", async () => {
		serve(() => ({ ok: false, body: { err: "boom" } }));
		render(<Vendors />);
		await screen.findByText("boom");
		serve(() => ({ body: { data: list({ rows: [], summary: summariseVendorRows([]) }) } }));
		fireEvent.click(screen.getByText(m.VENDORS_RETRY));
		await screen.findByText(m.VENDORS_EMPTY);
	});

	it("is read-only without the manage permission: no add button, and an unrecorded vendor does not open the form", async () => {
		serve(() => ({ body: { data: list({ canManage: false, options: null }) } }));
		render(<Vendors />);
		await screen.findByText("Mistral");
		expect(screen.getByText(m.VENDORS_READ_ONLY)).toBeTruthy();
		expect(screen.queryByText(m.VENDORS_NEW)).toBeNull();
		fireEvent.click(screen.getByText("Mistral"));
		expect(screen.queryByText(m.VENDORS_FORM_NEW_TITLE)).toBeNull();
	});

	it("opens the form prefilled for an unrecorded vendor, and the detail for a recorded one", async () => {
		serve(defaults);
		render(<Vendors />);
		fireEvent.click(await screen.findByText("Mistral"));
		expect(screen.getAllByText(m.VENDORS_FORM_NEW_TITLE).length).toBeGreaterThan(0);
		expect((screen.getByDisplayValue("Mistral") as HTMLInputElement).disabled).toBe(true);
		fireEvent.click(screen.getByText(m.VENDORS_CANCEL));
		fireEvent.click(screen.getByText("Milliman"));
		await waitFor(() => expect(screen.getByText(m.VENDORS_SECTION_CONTRACT)).toBeTruthy());
		expect(screen.getAllByText(m.VENDORS_PROFESSIONAL_LABELS.actuarial).length).toBe(2);
	});
});
