/**
 * @jest-environment jsdom
 *
 * SHIELD: Compliance → Controls → Applicability: loading, failed, empty, the
 * Statement of Applicability table, the edit dialog (its guidance hint, a
 * justification required for not applicable, only changed fields sent), and
 * no edit form for a role that may only read.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
let mockSearch = "framework=iso_42001&view=applicability";
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
	useSearchParams: () => new URLSearchParams(mockSearch),
	usePathname: () => "/compliance/controls",
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn(), loading: jest.fn() } }));

type Reply = { body: any };
let routes: Record<string, Reply> = {};
const mockCalls: { url: string; method?: string; body?: string }[] = [];
jest.mock("@/utils/api", () => ({
	getRequestHeaders: () => ({}),
	getData: jest.fn(async ({ url, method, body }: { url: string; method?: string; body?: string }) => {
		mockCalls.push({ url, method, body });
		const key = `${method || "POST"} ${String(url).split("?")[0]}`;
		const reply = routes[key] || { body: { err: "Not found" } };
		return reply.body;
	}),
}));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import Controls from "@/components/(playground)/compliance/controls";
import getMessage from "@/constants/messages";
import { buildControlsReport } from "@/lib/platform/governance/controls/evaluate";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { goodEvidence, goodSoaEntry } from "../../../../test-support/controls-evidence";

const m = getMessage();

function report(canManageSoa: boolean, soa: Record<string, ReturnType<typeof goodSoaEntry>> = {}) {
	return { ...buildControlsReport({ ...goodEvidence(), soa: { iso_42001: soa } }, "30d", "iso_42001", []), canManageSoa };
}

let ping = "success";
beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return ping;
		if (selector === getCurrentProject) return { id: "proj_a" };
		return "production";
	});
	routes = {};
	mockCalls.length = 0;
	ping = "success";
	mockSearch = "framework=iso_42001&view=applicability";
});

describe("Controls → Applicability", () => {
	it("shows loading while the environment is not ready", () => {
		ping = "loading";
		render(<Controls />);
		expect(screen.getByText(/Loading/)).toBeTruthy();
	});

	it("says when the controls could not be loaded, with a retry", async () => {
		routes["GET /api/governance/controls"] = { body: { err: "Something went wrong." } };
		render(<Controls />);
		await waitFor(() => expect(screen.getByText("Something went wrong.")).toBeTruthy());
		expect(screen.getByRole("button", { name: m.CONTROLS_RETRY })).toBeTruthy();
	});

	it("explains an empty Statement of Applicability", async () => {
		const empty = report(true);
		empty.framework = { ...empty.framework, controls: [] };
		routes["GET /api/governance/controls"] = { body: { data: empty } };
		render(<Controls />);
		expect(await screen.findByText(m.SOA_EMPTY)).toBeTruthy();
	});

	it("lists all 38 controls with applicability, owner, last review and status", async () => {
		routes["GET /api/governance/controls"] = {
			body: { data: report(true, { "A.5.5": goodSoaEntry("A.5.5", { applicability: "not_applicable", justification: "No public-facing AI" }), "A.2.2": goodSoaEntry("A.2.2") }) },
		};
		render(<Controls />);
		const table = await screen.findByRole("table");
		expect(within(table).getAllByRole("row")).toHaveLength(39);
		expect(screen.getByRole("tab", { name: m.CONTROLS_VIEW_APPLICABILITY }).getAttribute("aria-selected")).toBe("true");
		expect(screen.getByText(m.SOA_SUMMARY(1, 1, 36))).toBeTruthy();
		expect(screen.getByText("No public-facing AI")).toBeTruthy();
		expect(screen.getAllByText(m.SOA_EVIDENCE_ATTESTED).length).toBeGreaterThan(0);
		expect(screen.getByText(m.SOA_EXCLUDED)).toBeTruthy();
	});

	it("opens the edit dialog with its guidance, requires a justification for not applicable, and sends only what changed", async () => {
		routes["GET /api/governance/controls"] = { body: { data: report(true) } };
		routes["PATCH /api/governance/controls/soa"] = { body: { data: { entry: goodSoaEntry("A.5.5"), changed: ["applicability"] } } };
		render(<Controls />);
		fireEvent.click(await screen.findByRole("button", { name: m.SOA_EDIT_LABEL("A.5.5") }));
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText(m.SOA_GUIDANCE["A.5.5"])).toBeTruthy();

		fireEvent.click(within(dialog).getByRole("radio", { name: m.SOA_APPLICABILITY_LABELS.not_applicable }));
		expect(within(dialog).getByRole("alert").textContent).toBe(m.SOA_JUSTIFICATION_REQUIRED);
		const save = within(dialog).getByRole("button", { name: m.SOA_SAVE }) as HTMLButtonElement;
		expect(save.disabled).toBe(true);

		fireEvent.change(within(dialog).getByLabelText(m.SOA_FIELD_JUSTIFICATION), { target: { value: "No public-facing AI" } });
		expect(save.disabled).toBe(false);
		fireEvent.click(save);
		await waitFor(() => expect(mockCalls.some((c) => c.method === "PATCH")).toBe(true));
		const sent = JSON.parse(mockCalls.find((c) => c.method === "PATCH")!.body!);
		expect(sent).toEqual({ framework: "iso_42001", controlId: "A.5.5", applicability: "not_applicable", justification: "No public-facing AI" });
	});

	it("offers no edit form to a role that may only read", async () => {
		routes["GET /api/governance/controls"] = { body: { data: report(false) } };
		render(<Controls />);
		const edit = (await screen.findByRole("button", { name: m.SOA_EDIT_LABEL("A.2.2") })) as HTMLButtonElement;
		expect(edit.disabled).toBe(true);
		expect(screen.getByText(m.SOA_READ_ONLY)).toBeTruthy();
	});

	it("shows the controls view by default, with a CSV export", async () => {
		mockSearch = "framework=iso_42001";
		routes["GET /api/governance/controls"] = { body: { data: report(true) } };
		render(<Controls />);
		expect(await screen.findByRole("button", { name: new RegExp(m.CONTROLS_EXPORT_CSV.replace(/[()]/g, "\\$&")) })).toBeTruthy();
		expect(screen.queryByRole("table")).toBeNull();
		fireEvent.click(screen.getByRole("tab", { name: m.CONTROLS_VIEW_APPLICABILITY }));
		expect(await screen.findByRole("table")).toBeTruthy();
	});
});
