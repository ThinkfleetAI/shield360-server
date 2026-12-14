/**
 * @jest-environment jsdom
 *
 * SHIELD: in-flight evaluation — the Evaluations page's coverage panel: the
 * mode, the SDK note and the counts; stored mode; automatic evaluation off.
 */
import { render, screen } from "@testing-library/react";
import { InFlightCoverageBody } from "@/components/(playground)/evaluations/in-flight-coverage";
import getMessage from "@/constants/messages";
import type { InFlightCoverageResponse } from "@/types/evaluation";

const m = getMessage();
const base: InFlightCoverageResponse = {
	mode: "in_flight",
	auto: true,
	counts: { evaluated: 12, skipped: 3, expired: 2, failed: 1, capped: 0 },
	caps: { perMinute: 60, dailyCalls: 2000, dailyCostUsd: 0 },
};

it("explains in-flight mode, the SDK setting, and shows the counts", () => {
	const { container } = render(<InFlightCoverageBody data={base} />);
	expect(screen.getByText(m.EVALUATION_IN_FLIGHT_MODE)).toBeTruthy();
	expect(screen.getByText(m.EVALUATION_IN_FLIGHT_SDK_NOTE)).toBeTruthy();
	expect(screen.getByText(m.EVALUATION_IN_FLIGHT_EXPIRED)).toBeTruthy();
	expect(container.querySelector('[data-outcome="evaluated"]')?.textContent).toContain("12");
	expect(container.querySelector('[data-outcome="expired"]')?.textContent).toContain("2");
	expect(screen.getByText(m.EVALUATION_IN_FLIGHT_CAPS(60, 2000))).toBeTruthy();
	expect(screen.queryByText(m.EVALUATION_IN_FLIGHT_EMPTY)).toBeNull();
});

it("says when nothing was evaluated yet, and when automatic evaluation is off", () => {
	render(<InFlightCoverageBody data={{ ...base, auto: false, counts: { evaluated: 0, skipped: 0, expired: 0, failed: 0, capped: 0 } }} />);
	expect(screen.getByText(m.EVALUATION_IN_FLIGHT_EMPTY)).toBeTruthy();
	expect(screen.getByText(m.EVALUATION_IN_FLIGHT_AUTO_OFF)).toBeTruthy();
});

it("labels what the tiles count, and does not say nothing was evaluated when evaluations ran another way", () => {
	const zero = { evaluated: 0, skipped: 0, expired: 0, failed: 0, capped: 0 };
	render(<InFlightCoverageBody data={{ ...base, counts: zero }} evaluatedTraces={33} />);
	expect(screen.getByText(m.EVALUATION_IN_FLIGHT_COUNTS_LABEL)).toBeTruthy();
	expect(screen.queryByText(m.EVALUATION_IN_FLIGHT_EMPTY)).toBeNull();
	expect(screen.getByText(m.EVALUATION_IN_FLIGHT_EMPTY_WITH_OTHERS(33))).toBeTruthy();
});

it("shows stored mode without counts", () => {
	render(<InFlightCoverageBody data={{ ...base, mode: "stored" }} />);
	expect(screen.getByText(m.EVALUATION_STORED_MODE)).toBeTruthy();
	expect(screen.queryByText(m.EVALUATION_IN_FLIGHT_SDK_NOTE)).toBeNull();
});
