import { describeSpan, panWindow, windowAtPresent, windowSpanMs } from "@/helpers/client/window-pan";

const now = new Date("2026-09-25T12:00:00Z");
const day = 24 * 3600 * 1000;
const last24h = { start: new Date(now.getTime() - day), end: now };

describe("panWindow", () => {
	it("slides a whole window back and keeps its length", () => {
		const earlier = panWindow(last24h, -1, now);
		expect(earlier.end.toISOString()).toBe("2026-09-24T12:00:00.000Z");
		expect(earlier.start.toISOString()).toBe("2026-09-23T12:00:00.000Z");
		expect(windowSpanMs(earlier)).toBe(day);
	});

	it("slides by a fraction for a scroll gesture", () => {
		const nudged = panWindow(last24h, -0.25, now);
		expect(nudged.end.toISOString()).toBe("2026-09-25T06:00:00.000Z");
		expect(windowSpanMs(nudged)).toBe(day);
	});

	it("never slides past the present", () => {
		const earlier = panWindow(last24h, -1, now);
		const back = panWindow(earlier, 1.5, now);
		expect(back.end.getTime()).toBe(now.getTime());
		expect(back.start.getTime()).toBe(now.getTime() - day);
		expect(panWindow(last24h, 1, now)).toEqual(last24h);
	});

	it("keeps a degenerate window moving", () => {
		const same = { start: now, end: now };
		expect(windowSpanMs(same)).toBe(60000);
		expect(panWindow(same, -1, now).end.getTime()).toBe(now.getTime() - 60000);
	});
});

describe("windowAtPresent", () => {
	it("is true for a window ending now, and false once it has moved back", () => {
		expect(windowAtPresent(last24h, now)).toBe(true);
		expect(windowAtPresent(panWindow(last24h, -1, now), now)).toBe(false);
	});
});

describe("describeSpan", () => {
	it("says the span the way a person would", () => {
		expect(describeSpan(last24h)).toBe("24 h");
		expect(describeSpan({ start: new Date(now.getTime() - 7 * day), end: now })).toBe("7 d");
		expect(describeSpan({ start: new Date(now.getTime() - 30 * 60000), end: now })).toBe("30 min");
	});
});
