/**
 * @jest-environment jsdom
 *
 * SHIELD: one Live view — the Outbound direction (the former Live traffic
 * page): it reads the chosen scope, and has loading, error and empty states,
 * and says how its replay differs from Inbound's. The read is mocked.
 */
import { render, screen } from "@testing-library/react";
import getMessage from "@/constants/messages";

const mockGetData = jest.fn();
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}), getData: (...args: unknown[]) => mockGetData(...args) }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/security/live" }));
jest.mock("next/dynamic", () => () => () => null);
jest.mock("@/components/(playground)/traffic/span-rows", () => ({ SpanDetailSheet: () => null }));

import LiveTraffic, { outboundUrl } from "@/components/(playground)/traffic/live-traffic";

const m = getMessage();
const empty = { generatedAt: new Date().toISOString(), window: "5m", replay: false, includesComputers: true, sources: [{ id: "db-1", projectName: "P", environment: "prod", isCurrentProject: true, ok: true, partial: false }], agents: [], targets: [], edges: [], events: [], eventsTruncated: false, violations: [], fanout: [] };

beforeEach(() => mockGetData.mockReset());

describe("Live: Outbound", () => {
	it("builds its read for the scope", () => {
		expect(outboundUrl("5m", "organization")).toBe("/api/traffic/live?window=5m");
		expect(outboundUrl("1h", "environment")).toBe("/api/traffic/live?window=1h&scope=environment");
		expect(outboundUrl("1h", "environment", true)).toBe("/api/traffic/live?window=1h&replay=1&scope=environment");
	});

	it("reads this environment only when that scope is chosen", async () => {
		mockGetData.mockResolvedValue({ data: empty });
		render(<LiveTraffic scope="environment" />);
		expect(await screen.findByText(m.LIVE_TRAFFIC_EMPTY)).toBeTruthy();
		expect(mockGetData).toHaveBeenCalledWith({ url: "/api/traffic/live?window=5m&scope=environment", method: "GET" });
	});

	it("shows loading, then the error when the read fails", async () => {
		mockGetData.mockRejectedValue(new Error("outbound failed"));
		render(<LiveTraffic />);
		expect(screen.getByText(m.LIVE_TRAFFIC_LOADING)).toBeTruthy();
		expect(await screen.findByText("outbound failed")).toBeTruthy();
	});

	it("says when nothing reports, and that its replay cannot open an earlier window", async () => {
		mockGetData.mockResolvedValue({ data: { ...empty, sources: [] } });
		render(<LiveTraffic scopeControl={<span>scope picker</span>} />);
		expect(await screen.findByText(m.LIVE_TRAFFIC_NO_SOURCES)).toBeTruthy();
		expect(screen.getByText(m.LIVE_VIEW_OUTBOUND_REPLAY_NOTE)).toBeTruthy();
		expect(screen.getByText("scope picker")).toBeTruthy();
		expect(screen.getByText(m.SLV_THREATS_ONLY)).toBeTruthy();
		expect(screen.getByLabelText(m.LIVE_VIEW_ACTOR_LABEL)).toBeTruthy();
	});
});
