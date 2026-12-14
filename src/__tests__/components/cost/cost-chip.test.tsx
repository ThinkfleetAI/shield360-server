/** @jest-environment jsdom */
/**
 * SHIELD: cost behind everything — the shared cost chip and cell: every
 * figure says Billed or Estimated, what it is made of, its window and scope;
 * a cell says loading, hidden, failed or nothing priced.
 */
import { render, screen } from "@testing-library/react";
import CostChip, { costExplanation } from "@/components/(playground)/cost/cost-chip";
import CostCell from "@/components/(playground)/cost/cost-cell";
import getMessage from "@/constants/messages";
import { costOf } from "@/lib/platform/cost/entity-cost-shared";

const m = getMessage();
const window = { start: "2026-11-17T11:00:00Z", end: "2026-11-17T12:00:00Z" };

it("shows the amount and the Estimated label", () => {
	const cost = costOf([{ source: "ai_usage", amount: 2 }, { source: "compute", amount: 4, basis: "billed" }])!;
	render(<CostChip cost={cost} window={window} />);
	expect(screen.getByText("$6.00")).toBeTruthy();
	expect(screen.getByText(m.COST_LABEL.estimated)).toBeTruthy();
	expect(screen.getByRole("button", { name: `${m.COST_TOOLTIP_TITLE(m.COST_LABEL.estimated)}: $6.00` })).toBeTruthy();
});

it("a billed figure says Billed", () => {
	render(<CostChip cost={costOf([{ source: "bill", amount: 10 }])!} />);
	expect(screen.getByText(m.COST_LABEL.billed)).toBeTruthy();
});

it("explains each part, its pricing, the window, the scope and what kind of figure it is", () => {
	const lines = costExplanation(costOf([{ source: "ai_usage", amount: 2 }, { source: "compute", amount: 4, basis: "billed" }], { perThousand: 3 })!, window);
	expect(lines[0]).toBe(m.COST_PART_LINE(m.COST_SOURCE.ai_usage, "$2.00", null));
	expect(lines[1]).toBe(m.COST_PART_LINE(m.COST_SOURCE.compute, "$4.00", m.COST_COMPUTE_BASIS.billed));
	expect(lines).toContain(m.COST_PER_THOUSAND("$3.00"));
	expect(lines.some((l) => l.startsWith("Window: "))).toBe(true);
	expect(lines).toContain(m.COST_SCOPE_PROJECT);
	expect(lines[lines.length - 1]).toBe(m.COST_ESTIMATE_NOTE);
	// A figure with its own window keeps it.
	const own = costExplanation(costOf([{ source: "ai_usage", amount: 1 }], { window: { start: "2026-11-01T00:00:00Z", end: "2026-11-02T00:00:00Z" } })!, window);
	expect(own.find((l) => l.startsWith("Window: "))).toContain("Nov 1, 2026");
});

it.each([
	["loading", "loading", m.COST_LOADING],
	["denied", "denied", m.COST_HIDDEN_TITLE],
	["error", "error", m.COST_FAILED_TITLE],
	["nothing priced", "ok", m.COST_NONE_TITLE],
] as const)("a cell says %s", (_what, state, text) => {
	const { container } = render(<CostCell state={state} cost={null} />);
	const node = state === "loading" ? screen.getByRole("status") : container.querySelector("span");
	expect(node?.getAttribute(state === "loading" ? "aria-label" : "title")).toBe(text);
});
