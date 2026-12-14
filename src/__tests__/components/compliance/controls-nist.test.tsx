/**
 * @jest-environment jsdom
 *
 * SHIELD: Compliance → Controls for the NIST AI RMF: all 72 subcategories
 * grouped function → category, the coverage line and the source, the search
 * filter and its empty state, the attestation dialog (framework text, guidance,
 * only changed fields sent with the NIST framework id) and no edit form for a
 * role that may only read.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
let mockSearch = "framework=nist_ai_rmf";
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
	return { ...buildControlsReport({ ...goodEvidence(), soa: { nist_ai_rmf: soa } }, "30d", "nist_ai_rmf", []), canManageSoa };
}

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getCurrentProject) return { id: "proj_a" };
		return "production";
	});
	routes = {};
	mockCalls.length = 0;
	mockSearch = "framework=nist_ai_rmf";
});

describe("Controls → NIST AI RMF", () => {
	it("groups all 72 subcategories by function and category, with the coverage and the source", async () => {
		const data = report(true, { "GOVERN-2.2": goodSoaEntry("GOVERN-2.2", { framework: "nist_ai_rmf" }) });
		routes["GET /api/governance/controls"] = { body: { data } };
		render(<Controls />);
		expect(await screen.findByText(m.CONTROLS_PANEL_TITLE("NIST AI RMF", 72))).toBeTruthy();
		for (const fn of ["Govern", "Map", "Measure", "Manage"]) expect(screen.getByRole("heading", { name: fn })).toBeTruthy();
		expect(screen.getAllByRole("region")).toHaveLength(19);
		const c = data.framework.coverage!;
		expect(c.controls).toBe(72);
		expect(screen.getByText(m.CONTROLS_COVERAGE("nist_ai_rmf", 72, 72, c.observed, c.attestedOnly))).toBeTruthy();
		expect(screen.getByText(m.CONTROLS_COVERAGE_DECIDED("nist_ai_rmf", 1, 72, 0, c.partial))).toBeTruthy();
		const source = screen.getByRole("link", { name: /NIST AI 100-1/ });
		expect(source.getAttribute("href")).toBe("https://doi.org/10.6028/NIST.AI.100-1");
	});

	it("filters by text, and says when nothing matches", async () => {
		routes["GET /api/governance/controls"] = { body: { data: report(true) } };
		render(<Controls />);
		const search = await screen.findByRole("searchbox", { name: m.CONTROLS_SEARCH });
		fireEvent.change(search, { target: { value: "environmental impact" } });
		expect(screen.getAllByRole("region")).toHaveLength(1);
		expect(screen.getByText("Environmental impact is assessed")).toBeTruthy();
		fireEvent.change(search, { target: { value: "no such subcategory" } });
		expect(screen.getByText(m.CONTROLS_NO_FILTER_MATCHES)).toBeTruthy();
	});

	it("shows the framework's own wording when a subcategory is opened", async () => {
		routes["GET /api/governance/controls"] = { body: { data: report(true) } };
		render(<Controls />);
		fireEvent.click(await screen.findByText("Personnel and partners receive AI risk management training"));
		expect(screen.getByText(/^The organization's personnel and partners receive AI risk management training/)).toBeTruthy();
	});

	it("attests a subcategory from the applicability view, with its guidance, sending only what changed", async () => {
		mockSearch = "framework=nist_ai_rmf&view=applicability";
		routes["GET /api/governance/controls"] = { body: { data: report(true) } };
		routes["PATCH /api/governance/controls/soa"] = { body: { data: { entry: goodSoaEntry("GOVERN-3.1", { framework: "nist_ai_rmf" }), changed: ["owner"] } } };
		render(<Controls />);
		const table = await screen.findByRole("table");
		// 72 subcategories, 19 category headings and the header row.
		expect(within(table).getAllByRole("row")).toHaveLength(72 + 19 + 1);
		fireEvent.click(screen.getByRole("button", { name: m.SOA_EDIT_LABEL("GOVERN-3.1") }));
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText(m.NIST_AI_RMF_GUIDANCE["GOVERN-3.1"])).toBeTruthy();
		expect(within(dialog).getByText(/^Decision-making related to mapping, measuring, and managing AI risks/)).toBeTruthy();
		fireEvent.change(within(dialog).getByLabelText(m.SOA_FIELD_OWNER), { target: { value: "AI steering group" } });
		fireEvent.click(within(dialog).getByRole("button", { name: m.SOA_SAVE }));
		await waitFor(() => expect(mockCalls.some((c) => c.method === "PATCH")).toBe(true));
		expect(JSON.parse(mockCalls.find((c) => c.method === "PATCH")!.body!)).toEqual({ framework: "nist_ai_rmf", controlId: "GOVERN-3.1", owner: "AI steering group" });
	});

	it("offers no edit form to a role that may only read", async () => {
		mockSearch = "framework=nist_ai_rmf&view=applicability";
		routes["GET /api/governance/controls"] = { body: { data: report(false) } };
		render(<Controls />);
		const edit = (await screen.findByRole("button", { name: m.SOA_EDIT_LABEL("MAP-3.1") })) as HTMLButtonElement;
		expect(edit.disabled).toBe(true);
		expect(screen.getByText(m.SOA_READ_ONLY)).toBeTruthy();
	});
});
