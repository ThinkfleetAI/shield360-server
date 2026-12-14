/**
 * @jest-environment node
 *
 * An alert's notifications as the inbox reports them. The demo organisation
 * never sends, so its skipped notifications are shown as delivery being off in
 * the demo, not as a failure. Every other organisation is unchanged: skipped
 * still counts as not delivered.
 */

import { deliverySummary } from "@/lib/alerts/delivery-summary";
import { ALERTS_DELIVERY_SUMMARY } from "@/constants/messages/en";

const DEMO_ORG = "org_demo_0001";
const env = { ...process.env };

beforeEach(() => {
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_DEMO_ORGANISATION_ID = DEMO_ORG;
	process.env.SHIELD360_DEMO_USER_ID = "user_demo_0001";
});
afterAll(() => {
	process.env = env;
});

const rows = (...statuses: string[]) => statuses.map((status) => ({ status }));

describe("deliverySummary", () => {
	it("shows the demo organization's skipped notifications as delivery off, not failed", () => {
		const summary = deliverySummary(DEMO_ORG, rows("skipped", "skipped"));
		expect(summary).toEqual({ sent: 0, pending: 0, failed: 0, offInDemo: 2 });
		expect(ALERTS_DELIVERY_SUMMARY(summary.sent, summary.pending, summary.failed, summary.offInDemo)).toBe("Delivery off in the demo");
	});

	it("shows a demo alert routed to no channel (the weekly briefing) as delivery off, like the rest", () => {
		const summary = deliverySummary(DEMO_ORG, []);
		expect(ALERTS_DELIVERY_SUMMARY(summary.sent, summary.pending, summary.failed, summary.offInDemo)).toBe("Delivery off in the demo");
		const real = deliverySummary("org_real_0001", []);
		expect(ALERTS_DELIVERY_SUMMARY(real.sent, real.pending, real.failed, real.offInDemo)).toBe("Not sent to any channel");
	});

	it("still reports a real failure in the demo organization", () => {
		expect(deliverySummary(DEMO_ORG, rows("failed", "skipped"))).toEqual({ sent: 0, pending: 0, failed: 1, offInDemo: 1 });
	});

	it("counts skipped as not delivered for every other organization", () => {
		const summary = deliverySummary("org_real_0001", rows("sent", "skipped", "failed", "pending"));
		expect(summary).toEqual({ sent: 1, pending: 1, failed: 2, offInDemo: 0 });
		expect(ALERTS_DELIVERY_SUMMARY(summary.sent, summary.pending, summary.failed, summary.offInDemo)).toBe("1 sent, 1 waiting, 2 not delivered");
	});

	it("treats the demo organization as any other where the demo is not enabled", () => {
		process.env.SHIELD360_EDITION = "self-hosted";
		expect(deliverySummary(DEMO_ORG, rows("skipped"))).toEqual({ sent: 0, pending: 0, failed: 1, offInDemo: 0 });
	});
});
