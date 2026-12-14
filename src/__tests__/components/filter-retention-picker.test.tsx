/** @jest-environment jsdom */

import { render, screen } from "@testing-library/react";

const HOUR = 60 * 60 * 1000;
const mockUpdateFilter = jest.fn();
const mockFilter = { timeLimit: { type: "3M" } };

jest.mock("posthog-js/react", () => ({ usePostHog: () => null }));
jest.mock("@/store", () => ({
	useRootStore: (selector: (state: unknown) => unknown) => selector({}),
}));
jest.mock("@/selectors/filter", () => ({
	getFilterDetails: () => mockFilter,
	getUpdateFilter: () => mockUpdateFilter,
}));
jest.mock("@/selectors/project", () => ({
	getCurrentProjectEnvironment: () => "production",
}));
jest.mock("@/components/(playground)/filter/refresh-rate", () => ({
	__esModule: true,
	default: () => null,
}));
jest.mock("@/components/ui/date-range-picker", () => ({
	DatePickerWithRange: () => null,
}));
jest.mock("@/utils/hooks/useSignalCapabilities", () => ({
	useSignalCapabilities: () => ({
		capabilities: {
			traces: { capabilities: { retentionMs: 730 * HOUR } },
			logs: { capabilities: { retentionMs: 730 * HOUR } },
			metrics: { capabilities: { retentionMs: 730 * HOUR } },
		},
		loading: false,
	}),
}));

import Filter from "@/components/(playground)/filter";

function tab(label: string) {
	return screen.getByRole("tab", { name: label });
}

describe("range picker and raw telemetry retention", () => {
	beforeEach(() => mockUpdateFilter.mockReset());

	it("annotates 3M on a raw telemetry page but keeps it selectable", () => {
		render(<Filter rawTelemetry />);
		expect(tab("3M").getAttribute("title")).toBe(
			"Raw telemetry is kept for 30 days, so this range shows the last 30 days."
		);
		expect(tab("3M").hasAttribute("disabled")).toBe(false);
		expect(tab("3M").getAttribute("data-beyond-retention")).toBe("true");
		expect(tab("1M").getAttribute("title")).toBeNull();
		// The selection is not forced to a custom range.
		expect(mockUpdateFilter).not.toHaveBeenCalled();
	});

	it("treats a signal page as raw telemetry", () => {
		render(<Filter signal="logs" />);
		expect(tab("3M").getAttribute("data-beyond-retention")).toBe("true");
	});

	it("leaves 3M alone on pages backed by rollups", () => {
		render(<Filter />);
		expect(tab("3M").getAttribute("title")).toBeNull();
		expect(tab("3M").hasAttribute("data-beyond-retention")).toBe(false);
	});
});
