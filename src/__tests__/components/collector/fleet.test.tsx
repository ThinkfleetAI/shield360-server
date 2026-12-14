/**
 * @jest-environment jsdom
 */
// SHIELD: the fleet shows each enrolled device's kind, the AI proxy included.
import { render, screen } from "@testing-library/react";
import CollectorFleet from "@/components/(playground)/collector/fleet";
import {
	COLLECTOR_FLEET_KIND_BROWSER,
	COLLECTOR_FLEET_KIND_MACHINE,
	COLLECTOR_FLEET_KIND_PROXY,
} from "@/constants/messages/en";

const row = (id: string, kind: string | null) => ({
	id,
	hostname: `host-${id}`,
	username: "",
	osType: "linux",
	arch: "amd64",
	collectorVersion: "1.0.0",
	kind,
	enrolledAt: "2026-09-29 10:00:00",
	lastSeenAt: "2026-09-29 10:00:00",
	revokedAt: null,
	responses: 0,
	outputTokens: 0,
});

const mockRows = [row("p", "proxy"), row("b", "browser"), row("m", "machine")];

jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ data: mockRows, fireRequest: jest.fn(), isFetched: true, isLoading: false }),
}));
jest.mock("@/store", () => ({ useRootStore: (select: () => unknown) => select() }));
jest.mock("@/selectors/filter", () => ({ getFilterDetails: () => ({ timeLimit: {} }) }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: () => "success" }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({}) }));

describe("CollectorFleet", () => {
	it("labels an AI proxy apart from computers and browsers", () => {
		render(<CollectorFleet />);
		expect(screen.getByText(COLLECTOR_FLEET_KIND_PROXY)).toBeTruthy();
		expect(screen.getByText(COLLECTOR_FLEET_KIND_BROWSER)).toBeTruthy();
		expect(screen.getByText(COLLECTOR_FLEET_KIND_MACHINE)).toBeTruthy();
	});
});
