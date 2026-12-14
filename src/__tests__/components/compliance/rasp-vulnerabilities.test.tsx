/**
 * @jest-environment jsdom
 *
 * SHIELD: passive IAST — Detections → Vulnerabilities: each finding with its
 * route, input location, sink and code location; the read-only view for
 * people who cannot manage policies; the empty, forbidden and error states.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));

import { act, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import RaspVulnerabilities from "@/components/(playground)/compliance/rasp-vulnerabilities";
import getMessage from "@/constants/messages";
import { getDatabaseConfigList, getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import type { RaspVulnerability } from "@/lib/security/rasp/vulnerability-types";

const m = getMessage();
const FILTER = { timeLimit: { start: "2026-10-29T00:00:00.000Z", end: "2026-10-30T00:00:00.000Z" } };
const finding = (over: Partial<RaspVulnerability> = {}): RaspVulnerability => ({
	fingerprint: "da11ad3b5371d315b296e0052f8148ae",
	rule: "vuln.sql_concat",
	sink: "pg.query",
	inputKey: "query.id",
	route: "/api/orders/:id",
	method: "GET",
	position: "number",
	location: "src/routes/orders.ts:42",
	language: "node",
	apps: ["orders-api"],
	environments: ["staging"],
	firstSeen: "2026-10-02 10:00:00.000",
	lastSeen: "2026-10-29 10:00:00.000",
	count: 12,
	status: "open",
	note: "",
	statusUpdatedAt: null,
	seenSinceFixed: false,
	...over,
});

let reply: () => { status: number; body: unknown };

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getFilterDetails) return FILTER;
		return undefined;
	});
	reply = () => ({ status: 200, body: { data: { vulnerabilities: [finding(), finding({ fingerprint: "b".repeat(32), rule: "vuln.path_from_input", status: "fixed", seenSinceFixed: true, location: "" })], canManage: false, unavailable: false } } });
	global.fetch = jest.fn(async () => {
		const r = reply();
		return { ok: r.status < 400, status: r.status, json: async () => r.body, headers: new Headers() } as Response;
	}) as unknown as typeof fetch;
});

it("shows each finding with where it is and what to do, read-only without permission", async () => {
	render(<RaspVulnerabilities />);
	await waitFor(() => expect(screen.getByText(m.RASP_VULN_RULE_LABEL["vuln.sql_concat"])).toBeInTheDocument());
	expect(screen.getAllByText("GET /api/orders/:id")).toHaveLength(2);
	expect(screen.getAllByText(m.RASP_VULN_INPUT_TO_SINK("query.id", "pg.query")).length).toBeGreaterThan(0);
	expect(screen.getByText("src/routes/orders.ts:42")).toBeInTheDocument();
	expect(screen.getByText(m.RASP_VULN_ADVICE["vuln.sql_concat"])).toBeInTheDocument();
	expect(screen.getByText(m.RASP_VULN_SEEN_AGAIN)).toBeInTheDocument();
	expect(screen.getByText(m.RASP_VULN_NO_LOCATION)).toBeInTheDocument();
	expect(screen.getByText(m.RASP_VULN_READ_ONLY)).toBeInTheDocument();
	// The look-back is at least 30 days, whatever the filter says.
	const url = new URL(String((global.fetch as jest.Mock).mock.calls[0][0]), "http://x");
	expect(new Date(url.searchParams.get("end")!).getTime() - new Date(url.searchParams.get("start")!).getTime()).toBeGreaterThanOrEqual(30 * 86_400_000);
});

it("explains how to turn it on when nothing was found", async () => {
	reply = () => ({ status: 200, body: { data: { vulnerabilities: [], canManage: true, unavailable: false } } });
	render(<RaspVulnerabilities />);
	await waitFor(() => expect(screen.getByText(m.RASP_VULN_EMPTY)).toBeInTheDocument());
	expect(screen.getByText(m.RASP_VULN_EMPTY_HINT)).toBeInTheDocument();
});

it("says when access is refused", async () => {
	reply = () => ({ status: 403, body: {} });
	render(<RaspVulnerabilities />);
	await waitFor(() => expect(screen.getByText(m.RASP_VULN_FORBIDDEN)).toBeInTheDocument());
});

it("offers a retry when loading fails", async () => {
	reply = () => ({ status: 500, body: {} });
	render(<RaspVulnerabilities />);
	await waitFor(() => expect(screen.getByText(m.RASP_VULN_LOAD_FAILED)).toBeInTheDocument());
	expect(screen.getByRole("button", { name: m.RASP_VULN_RETRY })).toBeInTheDocument();
});

it("still loads, and offers a retry, when the database ping failed", async () => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "failure";
		if (selector === getFilterDetails) return FILTER;
		return undefined;
	});
	reply = () => ({ status: 500, body: {} });
	render(<RaspVulnerabilities />);
	await waitFor(() => expect(screen.getByText(m.RASP_VULN_LOAD_FAILED)).toBeInTheDocument());
	expect(screen.getByRole("button", { name: m.RASP_VULN_RETRY })).toBeInTheDocument();
});

it("ignores an older environment's answer that arrives after the current one", async () => {
	let current = "cfg_a";
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getFilterDetails) return FILTER;
		if (selector === getDatabaseConfigList) return [{ id: "cfg_a", isCurrent: current === "cfg_a" }, { id: "cfg_b", isCurrent: current === "cfg_b" }];
		return undefined;
	});
	const pending: ((body: unknown) => void)[] = [];
	global.fetch = jest.fn(
		() =>
			new Promise((resolve) => {
				pending.push((body) => resolve({ ok: true, status: 200, json: async () => body, headers: new Headers() } as Response));
			})
	) as unknown as typeof fetch;
	const view = render(<RaspVulnerabilities />);
	await waitFor(() => expect(pending).toHaveLength(1));
	current = "cfg_b";
	view.rerender(<RaspVulnerabilities />);
	await waitFor(() => expect(pending).toHaveLength(2));
	await act(async () => pending[1]({ data: { vulnerabilities: [finding({ route: "/b/route" })], canManage: false, unavailable: false } }));
	await act(async () => pending[0]({ data: { vulnerabilities: [finding({ route: "/a/route" })], canManage: true, unavailable: false } }));
	expect(screen.getByText("GET /b/route")).toBeInTheDocument();
	expect(screen.queryByText("GET /a/route")).not.toBeInTheDocument();
	expect(screen.getByText(m.RASP_VULN_READ_ONLY)).toBeInTheDocument();
});
