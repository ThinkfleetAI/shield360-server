/**
 * @jest-environment jsdom
 *
 * SHIELD: drill-down (drill3) — where Finance's figures open: a top driver,
 * a chargeback line, and the session cost panel's usage lines.
 */
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => "/costs", useSearchParams: () => new URLSearchParams() }));

import { render, screen, waitFor } from "@testing-library/react";
import { driverHref } from "@/components/(playground)/finance/command-center/finance-command-center";
import { statementLineHref } from "@/components/(playground)/finance/chargeback";
import { SessionCostSheet } from "@/components/(playground)/workspaces/drawers/finance-records";

describe("Finance drill targets", () => {
	it("a top driver opens the app's calls, the model's detail or the team's people (F8)", () => {
		expect(driverHref("apps", { key: "shop", label: "shop" })).toBe("/costs?tab=apps&app=shop");
		expect(driverHref("models", { key: "gpt-4o", label: "gpt-4o" })).toBe("/costs?model=gpt-4o");
		expect(driverHref("teams", { key: "eng", label: "Engineering" })).toBe("/costs?team=Engineering");
		expect(driverHref("apps", { key: "", label: "" })).toBeNull();
	});

	it("a chargeback line opens its spend only in the current environment (F11)", () => {
		const line = { source: "department" as const, key: "eng", label: "Engineering", tenantId: "cfg_a" };
		expect(statementLineHref(line, "cfg_a")).toBe("/costs?team=Engineering");
		expect(statementLineHref(line, "cfg_b")).toBeNull();
		expect(statementLineHref({ ...line, source: "api_key" as const }, "cfg_a")).toBe("/costs?tab=keys#keys-per-key");
		expect(statementLineHref({ ...line, source: "shared" as const }, "cfg_a")).toBeNull();
	});

	it("the session cost panel lists the session's requests (F2)", async () => {
		global.fetch = jest.fn(async (url: string) => {
			const body = String(url).endsWith("/usage")
				? { data: { lines: [{ at: "2026-11-19T10:00:00", spanId: "s1", operation: "llm", model: "claude-x", inputTokens: 1200, outputTokens: 300, cacheReadTokens: 0, costUsd: 0.42 }], truncated: false } }
				: { data: { tool: "claude-code", model: "claude-x", duration_ms: 1000, input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cost_usd: 1, lines_added: 0, lines_removed: 0, commit_count: 0, pr_count: 0 }, coverage: null };
			return { ok: true, status: 200, json: async () => body } as Response;
		}) as unknown as typeof fetch;
		render(<SessionCostSheet sessionId="sess-1" label="Session" open onOpenChange={() => undefined} />);
		await waitFor(() => expect(screen.getByTestId("session-usage-lines")).toBeTruthy());
		expect(screen.getByTestId("session-usage-lines").textContent).toContain("claude-x");
		expect(screen.getByTestId("session-usage-lines").textContent).toContain("$0.42");
	});
});
