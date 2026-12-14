/**
 * @jest-environment jsdom
 *
 * SHIELD: evidence packages — the panel on Compliance → Controls says whether
 * packages are signed or unsigned, turns Generate off for a role that may not
 * use it and for a period the route would refuse, lists earlier packages, and
 * offers a retry when they could not be loaded. "Download PDF report" asks
 * the route for the same environment, framework and period as a PDF, and is
 * turned off whenever Generate is.
 */
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn(), loading: jest.fn() } }));
let reply: { body: any } = { body: { err: "Not found" } };
jest.mock("@/utils/api", () => ({
	getRequestHeaders: () => ({}),
	getData: jest.fn(async () => reply.body),
}));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import EvidencePackage, { rangeDays } from "@/components/(playground)/compliance/evidence-package";
import getMessage from "@/constants/messages";

const m = getMessage();
const history = (patch: Record<string, unknown> = {}) => ({
	body: {
		data: {
			packages: [{ id: "evp_1", framework: "iso_42001", from: "2026-07-01", to: "2026-09-29", signed: true, keyId: "2026-10", manifestSha256: "ab", createdAt: "2026-10-01T00:00:00.000Z" }],
			signing: { enabled: false, keyId: null },
			canGenerate: true,
			...patch,
		},
	},
});

describe("EvidencePackage", () => {
	it("says packages are unsigned when no key is configured, and lists earlier ones", async () => {
		reply = history();
		render(<EvidencePackage framework="iso_42001" frameworkName="ISO/IEC 42001" />);
		expect(await screen.findByText(m.EVIDENCE_SIGNING_OFF)).toBeTruthy();
		// SHIELD: a short form of the id, the full id on hover.
		expect(screen.getByText(m.EVIDENCE_PACKAGE_SHORT("evp_1"))).toBeTruthy();
		expect(screen.getByTitle(m.EVIDENCE_PACKAGE_FULL_ID("evp_1"))).toBeTruthy();
		expect(screen.getByRole("button", { name: m.EVIDENCE_GENERATE })).not.toHaveProperty("disabled", true);
	});

	it("says which key signs them when one is configured", async () => {
		reply = history({ signing: { enabled: true, keyId: "2026-10" } });
		render(<EvidencePackage framework="iso_42001" frameworkName="ISO/IEC 42001" />);
		expect(await screen.findByText(m.EVIDENCE_SIGNING_ON("2026-10"))).toBeTruthy();
	});

	it("turns Generate off for a role without the permission", async () => {
		reply = history({ canGenerate: false });
		render(<EvidencePackage framework="iso_42001" frameworkName="ISO/IEC 42001" />);
		expect(await screen.findByText(m.EVIDENCE_NOT_ALLOWED)).toBeTruthy();
		expect(screen.getByRole("button", { name: m.EVIDENCE_GENERATE })).toHaveProperty("disabled", true);
	});

	it("turns Generate off for a period longer than 366 days", async () => {
		reply = history();
		render(<EvidencePackage framework="iso_42001" frameworkName="ISO/IEC 42001" />);
		await screen.findByText(m.EVIDENCE_SIGNING_OFF);
		fireEvent.change(screen.getByLabelText(m.EVIDENCE_FROM), { target: { value: "2020-01-01" } });
		expect(screen.getByText(m.EVIDENCE_RANGE_HINT(366))).toBeTruthy();
		expect(screen.getByRole("button", { name: m.EVIDENCE_GENERATE })).toHaveProperty("disabled", true);
		expect(rangeDays("2026-01-01", "2026-01-31")).toBe(31);
	});

	it("downloads the PDF report for the framework and period on screen", async () => {
		reply = history();
		const fetchMock = jest.fn(async () => ({
			ok: true,
			blob: async () => new Blob(["%PDF-"]),
			headers: new Headers({ "Content-Disposition": 'attachment; filename="report.pdf"', "X-Shield360-Evidence-Signed": "false" }),
		}));
		const created = jest.fn(() => "blob:report");
		Object.assign(globalThis, { fetch: fetchMock });
		Object.assign(URL, { createObjectURL: created, revokeObjectURL: jest.fn() });
		const click = jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
		render(<EvidencePackage framework="iso_42001" frameworkName="ISO/IEC 42001" />);
		await screen.findByText(m.EVIDENCE_SIGNING_OFF);
		fireEvent.change(screen.getByLabelText(m.EVIDENCE_FROM), { target: { value: "2026-07-01" } });
		fireEvent.click(screen.getByRole("button", { name: m.EVIDENCE_DOWNLOAD_PDF }));
		await waitFor(() => expect(toast.success).toHaveBeenCalledWith(m.EVIDENCE_PDF_DOWNLOADED, expect.anything()));
		const url = new URL(String((fetchMock.mock.calls[0] as unknown[])[0]), "http://localhost");
		expect(url.pathname).toBe("/api/governance/evidence-package");
		expect(Object.fromEntries(url.searchParams)).toEqual(expect.objectContaining({ framework: "iso_42001", from: "2026-07-01", format: "pdf" }));
		expect(created).toHaveBeenCalled();
		expect(click).toHaveBeenCalled();
		click.mockRestore();
	});

	it("turns the PDF download off with Generate", async () => {
		reply = history({ canGenerate: false });
		render(<EvidencePackage framework="iso_42001" frameworkName="ISO/IEC 42001" />);
		await screen.findByText(m.EVIDENCE_NOT_ALLOWED);
		expect(screen.getByRole("button", { name: m.EVIDENCE_DOWNLOAD_PDF })).toHaveProperty("disabled", true);
	});

	it("offers a retry when earlier packages could not be loaded", async () => {
		reply = { body: { err: "Operation failed!" } };
		render(<EvidencePackage framework="iso_42001" frameworkName="ISO/IEC 42001" />);
		expect(await screen.findByText(m.EVIDENCE_HISTORY_FAILED)).toBeTruthy();
		expect(screen.getByRole("button", { name: m.EVIDENCE_RELOAD })).toBeTruthy();
	});
});
