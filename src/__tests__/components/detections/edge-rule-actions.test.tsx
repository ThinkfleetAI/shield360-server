/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import EdgeRuleActions, { AttackBlockButton, attackBlockConfirm } from "@/components/(playground)/detections/edge-rule-actions";
import getMessage from "@/constants/messages";
import type { WafEventRow } from "@/lib/security/runtime-events/shared";

// SHIELD: a rule from an Edge event or a finding: asks first, then offers undo.

jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock("sonner", () => ({ toast: { success: (...a: unknown[]) => mockToast.success(...a), error: (...a: unknown[]) => mockToast.error(...a) } }));
const mockApi = jest.fn();
jest.mock("@/components/(playground)/alerts/parts", () => ({ alertsApi: (...a: unknown[]) => mockApi(...a) }));

const m = getMessage();
const row = (over: Partial<WafEventRow>) => ({ decision: "monitored", category: "waf", route: "base316-app", app: "base316", rule: "waf.matched", ...over }) as WafEventRow;

beforeEach(() => {
	mockApi.mockReset();
	mockToast.success.mockReset();
	mockToast.error.mockReset();
});

it("switches a route to block only after confirming, and undo puts back what was there", async () => {
	mockApi.mockResolvedValueOnce({ route: "base316-app", mode: "block", before: "monitor", changed: true }).mockResolvedValueOnce({});
	render(<EdgeRuleActions row={row({})} />);
	fireEvent.click(screen.getByRole("button", { name: m.EDGE_ROUTE_BLOCK("base316-app") }));
	expect(mockApi).not.toHaveBeenCalled();
	expect(screen.getByText(m.EDGE_ROUTE_BLOCK_CONFIRM("base316-app"))).toBeInTheDocument();

	fireEvent.click(screen.getByRole("button", { name: m.EDGE_RULE_CONFIRM }));
	await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(m.EDGE_ROUTE_BLOCK_DONE("base316-app")));
	expect(mockApi).toHaveBeenLastCalledWith("/api/edge/route-mode", { method: "POST", body: JSON.stringify({ route: "base316-app", mode: "block" }) });

	fireEvent.click(screen.getByRole("button", { name: m.EDGE_RULE_UNDO }));
	await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(m.EDGE_ROUTE_BLOCK_UNDONE("base316-app")));
	expect(mockApi).toHaveBeenLastCalledWith("/api/edge/route-mode", { method: "POST", body: JSON.stringify({ route: "base316-app", mode: "monitor" }) });
});

it("cancel changes nothing", () => {
	render(<EdgeRuleActions row={row({})} />);
	fireEvent.click(screen.getByRole("button", { name: m.EDGE_ROUTE_BLOCK("base316-app") }));
	fireEvent.click(screen.getByRole("button", { name: m.EDGE_RULE_CANCEL }));
	expect(mockApi).not.toHaveBeenCalled();
	expect(screen.getByRole("button", { name: m.EDGE_ROUTE_BLOCK("base316-app") })).toBeInTheDocument();
});

it("a decoy event raises Edge's decoy action through the decision queue", async () => {
	mockApi.mockResolvedValueOnce({ decision: { id: "d1" } }).mockResolvedValueOnce({});
	render(<EdgeRuleActions row={row({ category: "decoy", rule: "deception.hit" })} />);
	fireEvent.click(screen.getByRole("button", { name: m.EDGE_ATTACK_BLOCK(m.RASP_ATTACK_LABELS.deception, "base316") }));
	expect(screen.getByText(m.RASP_QUEUE_BLOCK_CONFIRM_EDGE_DECEPTION)).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.EDGE_RULE_CONFIRM }));
	await waitFor(() => expect(screen.getByRole("button", { name: m.EDGE_RULE_UNDO })).toBeInTheDocument());
	expect(JSON.parse(mockApi.mock.calls[0][1].body)).toEqual({ app: "base316", attack: "deception", rule: "deception.hit", route: "", source: "edge", action: "block" });
	fireEvent.click(screen.getByRole("button", { name: m.EDGE_RULE_UNDO }));
	await waitFor(() => expect(mockApi).toHaveBeenLastCalledWith("/api/app-security/rasp/queue/decisions/d1/undo", { method: "POST" }));
});

it("an event that was already blocked offers no rule, only the link", () => {
	render(<EdgeRuleActions row={row({ decision: "blocked" })} />);
	expect(screen.queryByRole("button")).toBeNull();
	expect(screen.getByRole("link", { name: m.EDGE_RULE_MANAGE })).toBeInTheDocument();
});

it("shows the server's refusal and stays unblocked", async () => {
	mockApi.mockRejectedValue(new Error(m.RASP_QUEUE_CONFLICT));
	render(<AttackBlockButton app="base316" attack="sql_injection" rule="sqli.x" route="/x" source="app" />);
	fireEvent.click(screen.getByRole("button", { name: m.EDGE_ATTACK_BLOCK(m.RASP_ATTACK_LABELS.sql_injection, "base316") }));
	fireEvent.click(screen.getByRole("button", { name: m.EDGE_RULE_CONFIRM }));
	await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(m.RASP_QUEUE_CONFLICT));
	expect(screen.queryByRole("button", { name: m.EDGE_RULE_UNDO })).toBeNull();
});

it("a block already in force shows undo", () => {
	render(<AttackBlockButton app="base316" attack="sql_injection" rule="sqli.x" route="/x" source="app" decisionId="d9" />);
	expect(screen.getByRole("button", { name: m.EDGE_RULE_UNDO })).toBeInTheDocument();
});

it("warns in the words of what each block does", () => {
	expect(attackBlockConfirm({ app: "base316", attack: "deception", source: "app" })).toBe(m.RASP_QUEUE_BLOCK_CONFIRM_APP_DECEPTION("base316"));
	expect(attackBlockConfirm({ app: "base316", attack: "ssrf", source: "app" })).toBe(m.RASP_QUEUE_BLOCK_CONFIRM(m.RASP_ATTACK_LABELS.ssrf, "base316"));
});
