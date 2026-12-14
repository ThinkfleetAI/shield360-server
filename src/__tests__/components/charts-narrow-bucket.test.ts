/**
 * @jest-environment jsdom
 *
 * SHIELD: drill-down (drill3) — a trend bar narrows the shared time range to
 * its bucket: the bucket's start from its label, its width from the next one.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
import { bucketWindowOf, labelStart } from "@/components/charts/narrow-bucket";

describe("a trend bucket's window", () => {
	const now = new Date(2026, 10, 20, 12);
	it("reads day, hour and ISO labels", () => {
		expect(labelStart("2026/11/19", now)).toEqual(new Date(2026, 10, 19));
		expect(labelStart("11/19 10:00", now)).toEqual(new Date(2026, 10, 19, 10));
		expect(labelStart("2026-11-19T10:00:00Z", now)?.toISOString()).toBe("2026-11-19T10:00:00.000Z");
		expect(labelStart("Tuesday", now)).toBeNull();
	});

	it("takes its width from the next bucket, so a weekly bar narrows to its week", () => {
		const labels = ["2026/11/02", "2026/11/09", "2026/11/16"];
		const w = bucketWindowOf(labels, "2026/11/09", now)!;
		expect(w.start).toEqual(new Date(2026, 10, 9));
		expect(w.end.getTime()).toBe(new Date(2026, 10, 16).getTime() - 1);
		const last = bucketWindowOf(labels, "2026/11/16", now)!;
		expect(last.end.getTime() - last.start.getTime()).toBe(7 * 86_400_000 - 1);
		expect(bucketWindowOf(labels, "2026/12/01", now)).toBeNull();
	});
});
