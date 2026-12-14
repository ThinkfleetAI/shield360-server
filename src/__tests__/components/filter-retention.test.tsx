/** @jest-environment jsdom */

import { render, screen } from "@testing-library/react";
import {
	presetExceedsRetention,
	retentionDays,
	retentionNoticeFor,
} from "@/components/(playground)/filter/retention";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const RETENTION = 730 * HOUR;

const mockFilter = { timeLimit: { type: "3M" as string, start: undefined as unknown, end: undefined as unknown } };
let mockRetentionMs: number | undefined = RETENTION;

jest.mock("@/store", () => ({
	useRootStore: (selector: (state: unknown) => unknown) => selector({}),
}));
jest.mock("@/selectors/filter", () => ({
	getFilterDetails: () => mockFilter,
}));
jest.mock("@/selectors/project", () => ({
	getCurrentProjectEnvironment: () => "production",
}));
jest.mock("@/utils/hooks/useSignalCapabilities", () => ({
	useSignalCapabilities: () => ({
		capabilities: {
			traces: { capabilities: mockRetentionMs === undefined ? {} : { retentionMs: mockRetentionMs } },
			logs: { capabilities: { retentionMs: 7 * DAY } },
			metrics: null,
		},
		loading: false,
	}),
}));

import RawTelemetryRetentionNotice from "@/components/(playground)/filter/retention-notice";

describe("raw telemetry retention helpers", () => {
	it("marks only presets longer than the retention", () => {
		expect(presetExceedsRetention("3M", RETENTION)).toBe(true);
		expect(presetExceedsRetention("1M", RETENTION)).toBe(false);
		expect(presetExceedsRetention("7D", RETENTION)).toBe(false);
		expect(presetExceedsRetention("CUSTOM", RETENTION)).toBe(false);
		expect(presetExceedsRetention("3M", undefined)).toBe(false);
	});

	it("counts whole days", () => {
		expect(retentionDays(RETENTION)).toBe(30);
		expect(retentionDays(90 * DAY)).toBe(90);
		expect(retentionDays(HOUR)).toBe(1);
	});

	it("notices a preset or custom range that reaches past retention", () => {
		const now = new Date("2026-10-13T00:00:00.000Z").getTime();
		expect(retentionNoticeFor({ type: "3M" }, RETENTION, now)).toEqual({ kind: "preset", days: 30 });
		expect(retentionNoticeFor({ type: "1M" }, RETENTION, now)).toBeNull();
		expect(
			retentionNoticeFor(
				{ type: "CUSTOM", start: new Date(now - 45 * DAY), end: new Date(now - 20 * DAY) },
				RETENTION,
				now
			)
		).toEqual({ kind: "custom", days: 30 });
		expect(
			retentionNoticeFor(
				{ type: "CUSTOM", start: new Date(now - 10 * DAY).toISOString(), end: new Date(now).toISOString() },
				RETENTION,
				now
			)
		).toBeNull();
		// Kept indefinitely, or not known: nothing to say.
		expect(retentionNoticeFor({ type: "3M" }, undefined, now)).toBeNull();
	});
});

describe("RawTelemetryRetentionNotice", () => {
	beforeEach(() => {
		mockFilter.timeLimit = { type: "3M", start: undefined, end: undefined };
		mockRetentionMs = RETENTION;
	});

	it("says what a 3M range on raw telemetry actually shows", () => {
		render(<RawTelemetryRetentionNotice />);
		expect(screen.getByRole("status").textContent).toBe(
			"Showing the last 30 days — raw telemetry is kept for 30 days."
		);
	});

	it("uses the selected signal's own retention", () => {
		mockFilter.timeLimit = { type: "1M", start: undefined, end: undefined };
		render(<RawTelemetryRetentionNotice signal="logs" />);
		expect(screen.getByRole("status").textContent).toContain("kept for 7 days");
	});

	it("renders nothing when the range is retained or retention is unknown", () => {
		mockFilter.timeLimit = { type: "1M", start: undefined, end: undefined };
		const { container, rerender } = render(<RawTelemetryRetentionNotice />);
		expect(container.innerHTML).toBe("");
		mockFilter.timeLimit = { type: "3M", start: undefined, end: undefined };
		mockRetentionMs = undefined;
		rerender(<RawTelemetryRetentionNotice />);
		expect(container.innerHTML).toBe("");
	});
});
