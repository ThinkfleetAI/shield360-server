/**
 * @jest-environment jsdom
 *
 * SHIELD: app overview — the Overview tab's health cards: what needs a look
 * linking to the tab with the detail, a part the role cannot see saying so,
 * and a new window read again.
 */
jest.mock("@/store", () => ({ useRootStore: () => "success" }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: "ping" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import AppHealth from "@/components/(playground)/agents/app-health";
import getMessage from "@/constants/messages";

const m = getMessage();
const DATA = {
	app: "checkout",
	range: "24h",
	generatedAt: "",
	performance: { state: "ok", data: { requests: 1000, errorRate: 0.08, p95: 450, apdex: 0.8, previous: { requests: 900, errorRate: 0.01, p95: 400 }, topErrors: [{ operation: "POST /pay", type: "Timeout", message: "upstream", count: 12 }] } },
	problems: { state: "ok", data: { open: 1, critical: 1, items: [{ id: "pr1", title: "Checkout errors", severity: "critical", startedAt: "2026-11-17T10:00:00Z" }] } },
	logs: { state: "denied" },
	security: { state: "ok", data: { waf: "monitor", runtime: "monitoring", guard: null, vulnerabilities: { open: 0, reappeared: 0 }, code: { open: 0, p1: 0, secrets: 0 } } },
};

beforeEach(() => {
	global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: DATA }) })) as unknown as typeof fetch;
});

it("shows what needs a look, linked to where it is fixed, and each part", async () => {
	render(<AppHealth app="checkout" agentKey="k1" />);
	await waitFor(() => expect(screen.getByText(m.APP_OVERVIEW_ATTENTION)).toBeInTheDocument());
	expect(screen.getByRole("link", { name: m.APP_OVERVIEW_ATTN_ERRORS("8.0%") })).toHaveAttribute("href", "/agents/k1?tab=performance");
	// SHIELD: workspace isolation — problems are Engineering's page: named, not linked.
	expect(screen.getByText(m.APP_OVERVIEW_ATTN_PROBLEMS(1))).toBeTruthy();
	expect(screen.queryByRole("link", { name: m.APP_OVERVIEW_ATTN_PROBLEMS(1) })).toBeNull();
	expect(screen.getByText("Checkout errors")).toBeTruthy();
	expect(screen.queryByRole("link", { name: "Checkout errors" })).toBeNull();
	expect(screen.getByText("POST /pay")).toBeInTheDocument();
	expect(screen.getByRole("region", { name: m.APP_OVERVIEW_LOGS })).toHaveTextContent(m.APP_OVERVIEW_DENIED);
});

it("reads the new window when it changes", async () => {
	render(<AppHealth app="checkout" agentKey="k1" />);
	await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
	fireEvent.click(screen.getByRole("button", { name: "7d" }));
	await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));
	expect(String((global.fetch as jest.Mock).mock.calls[1][0])).toContain("range=7d");
});
