/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from "@testing-library/react";
import ActualSpendHeadline from "@/components/(playground)/costs/actual-spend";
import { actualSpend } from "@/lib/platform/spend/actuals";

// SHIELD: Costs → Analytics leads with money billed, never a what-if.

class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}
(global as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;

const api = {
	total: 185.02,
	bySource: [{ source: "anthropic_costs", amount: 185.02 }],
	daily: [{ day: "2026-09-24", amount: 40.7 }],
};

function renderHeadline(overrides: Partial<Parameters<typeof ActualSpendHeadline>[0]> = {}) {
	const spend = actualSpend({ seatCost: 79.33, chargedCost: 0, apiBilled: 185.02, scoped: false });
	return render(
		<ActualSpendHeadline
			spend={spend}
			api={api}
			apiConnected
			unassignedSeatCost={0}
			days={["2026-09-23", "2026-09-24"]}
			chargedByDay={new Map()}
			shadowTile={<div>shadow tile</div>}
			valueChart={<div>usage at API prices chart</div>}
			{...overrides}
		/>
	);
}

describe("ActualSpendHeadline", () => {
	// SHIELD: page standard — the parts of the total open the tab behind them.
	it("opens Subscriptions and Vendor keys from their tiles, and leaves the total plain", () => {
		renderHeadline();
		expect(screen.getByRole("link", { name: "Open Subscriptions" })).toHaveAttribute("href", "/costs?tab=subscriptions");
		expect(screen.getByRole("link", { name: "Open API billed by vendors" })).toHaveAttribute("href", "/costs?tab=keys");
		expect(screen.queryByRole("link", { name: "Open AI spend" })).toBeNull();
	});

	it("leaves API billed plain when no billing is connected", () => {
		renderHeadline({ apiConnected: false, api: null });
		expect(screen.queryByRole("link", { name: "Open API billed by vendors" })).toBeNull();
	});

	it("leads with subscriptions plus what vendors billed", () => {
		renderHeadline();
		expect(screen.getByText("AI spend")).toBeInTheDocument();
		expect(screen.getByText("$264.35")).toBeInTheDocument();
		expect(screen.getByText("Subscriptions $79.33 + API billed $185.02")).toBeInTheDocument();
		expect(screen.getByText("API billed by vendors")).toBeInTheDocument();
		expect(screen.getByText("Anthropic API costs $185.02", { exact: false })).toBeInTheDocument();
		expect(screen.queryByText(/estimate/i)).not.toBeInTheDocument();
	});

	it("shows spend by default and the what-if chart only on request", () => {
		renderHeadline();
		expect(screen.getByText("Daily AI spend")).toBeInTheDocument();
		expect(screen.queryByText("usage at API prices chart")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Usage at API prices" }));
		expect(screen.getByText("usage at API prices chart")).toBeInTheDocument();
		expect(screen.getByText("Usage at API prices — not billed")).toBeInTheDocument();
	});

	it("tags priced usage as an estimate when no billing is connected, and points to the connector", () => {
		renderHeadline({
			spend: actualSpend({ seatCost: 10, chargedCost: 5, apiBilled: null, scoped: false }),
			api: null,
			apiConnected: false,
		});
		expect(screen.getByText("$15.00")).toBeInTheDocument();
		expect(screen.getByText("estimate")).toBeInTheDocument();
		expect(screen.getByText("Connect OpenAI or Anthropic billing")).toBeInTheDocument();
	});

	it("says vendor bills are left out when narrowed to a person", () => {
		renderHeadline({ spend: actualSpend({ seatCost: 20, chargedCost: 0, apiBilled: 185, scoped: true }) });
		// The total and the subscriptions are the same $20: no vendor bill is added.
		expect(screen.getAllByText("$20.00")).toHaveLength(2);
		expect(screen.getByText(/cannot be split by person or machine/)).toBeInTheDocument();
	});
});
