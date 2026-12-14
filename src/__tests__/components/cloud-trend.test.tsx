/**
 * @jest-environment jsdom
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));

import { render, screen } from "@testing-library/react";
import CloudTrendSection, { trendPoints } from "@/components/(playground)/costs/cloud-trend";
import { CloudRangePicker } from "@/components/(playground)/costs/cloud-spend";
import { fireEvent } from "@testing-library/react";
import { summarizeCloudTrend, type CloudTrendDay } from "@/lib/platform/spend/cloud-read";

// SHIELD: Costs → Cloud, the bill over time.

class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}
(global as unknown as { ResizeObserver: unknown }).ResizeObserver = ResizeObserverStub;

const now = new Date("2026-09-25T18:00:00Z");

function steady(from: string, to: string, perDay: number, ai = 0): CloudTrendDay[] {
	const out: CloudTrendDay[] = [];
	for (let d = new Date(`${from}T00:00:00Z`); d.toISOString().slice(0, 10) <= to; d = new Date(d.getTime() + 86_400_000)) {
		out.push({ day: d.toISOString().slice(0, 10), amount: perDay, aiAmount: ai });
	}
	return out;
}

const trend = summarizeCloudTrend(
	[...steady("2026-06-01", "2026-08-25", 100, 10), ...steady("2026-08-26", "2026-09-24", 150, 20), { day: "2026-09-25", amount: 40, aiAmount: 0 }],
	now
);

describe("trendPoints", () => {
	it("averages seven complete days, and never includes today's partial day", () => {
		const points = trendPoints(trend);
		expect(points[5].avg).toBeNull();
		expect(points[6].avg).toBe(100);
		const today = points[points.length - 1];
		expect(today).toMatchObject({ day: "2026-09-25", partial: true, avg: null, total: 40 });
		expect(points[points.length - 2]).toMatchObject({ day: "2026-09-24", partial: false, avg: 150, ai: 20, other: 130 });
	});
});

describe("CloudTrendSection", () => {
	it("shows this month, its pace, last month, 90 days and the direction", () => {
		render(<CloudTrendSection trend={trend} />);
		expect(screen.getByText("This month so far")).toBeInTheDocument();
		// 24 days at $150 plus $40 today; pace from the complete days: $150 × 30.
		expect(screen.getByText("$3,640")).toBeInTheDocument();
		expect(screen.getByText("On pace for $4,500 by month end")).toBeInTheDocument();
		expect(screen.getByText(/Last month \(August\)/)).toBeInTheDocument();
		expect(screen.getByText("Up 50.0%")).toBeInTheDocument();
		expect(screen.getByText("$4,500 against $3,000")).toBeInTheDocument();
		expect(screen.getByText("Daily cloud spend, last 90 days")).toBeInTheDocument();
	});
});

describe("CloudRangePicker", () => {
	it("offers 30 days to 12 months, marks the one in use, and reports a pick", () => {
		const onChange = jest.fn();
		render(<CloudRangePicker value={90} onChange={onChange} />);
		expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["30 days", "90 days", "6 months", "12 months"]);
		expect(screen.getByRole("button", { name: "90 days" })).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(screen.getByRole("button", { name: "12 months" }));
		expect(onChange).toHaveBeenCalledWith(365);
	});
});
