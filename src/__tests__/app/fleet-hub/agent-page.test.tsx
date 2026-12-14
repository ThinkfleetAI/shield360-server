/**
 * @jest-environment jsdom
 *
 * The Fleet Hub collector detail page shows a loader, then the collector or an
 * unavailable state. It used to render nothing when the load failed.
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import getMessage from "@/constants/messages";

const fireRequest = jest.fn();
const hookState: { data: unknown; isLoading: boolean; isFetched: boolean; error: unknown } = {
	data: null,
	isLoading: false,
	isFetched: false,
	error: null,
};

jest.mock("next/navigation", () => ({
	useParams: () => ({ id: "01a0f00e-3332-7ddf-b0ae-f922f2627e61" }),
}));
jest.mock("posthog-js/react", () => ({ usePostHog: () => ({ capture: jest.fn() }) }));
jest.mock("@/utils/hooks/useFetchWrapper", () => () => ({ fireRequest, ...hookState }));
jest.mock("@/components/common/loader", () => function Loader() {
	return <div data-testid="loader" />;
});
jest.mock("@/components/(playground)/feature-page-header", () => function FeaturePageHeader({ title }: { title: string }) {
	return <h1>{title}</h1>;
});
jest.mock("@/components/svg/opentelemetry", () => function OpenTelemetrySvg() {
	return null;
});
jest.mock("../../../app/(playground)/fleet-hub/[id]/agent", () => function AgentDetail() {
	return <div data-testid="agent-detail" />;
});

import AgentPage from "@/app/(playground)/fleet-hub/[id]/page";

function setState(state: Partial<typeof hookState>) {
	Object.assign(hookState, { data: null, isLoading: false, isFetched: false, error: null }, state);
}

beforeEach(() => jest.clearAllMocks());

describe("Fleet Hub collector detail page", () => {
	it("requests the collector and shows the loader before the first answer", () => {
		setState({});
		render(<AgentPage />);
		expect(screen.getByTestId("loader")).toBeTruthy();
		expect(fireRequest).toHaveBeenCalledWith(
			expect.objectContaining({ requestType: "GET", url: "/api/fleet-hub/01a0f00e-3332-7ddf-b0ae-f922f2627e61" })
		);
	});

	it("shows the loader while loading", () => {
		setState({ isLoading: true, isFetched: true });
		render(<AgentPage />);
		expect(screen.getByTestId("loader")).toBeTruthy();
	});

	it("shows the collector once loaded", () => {
		setState({ data: { InstanceIdStr: "x" }, isFetched: true });
		render(<AgentPage />);
		expect(screen.getByTestId("agent-detail")).toBeTruthy();
	});

	it("shows the server's reason, a way back and a retry when the collector cannot be loaded", () => {
		setState({ isFetched: true, error: getMessage().FLEET_HUB_AGENT_NOT_FOUND });
		render(<AgentPage />);

		expect(screen.getByRole("alert")).toBeTruthy();
		expect(screen.getByText(getMessage().FLEET_HUB_AGENT_UNAVAILABLE_TITLE)).toBeTruthy();
		expect(screen.getByText(getMessage().FLEET_HUB_AGENT_NOT_FOUND)).toBeTruthy();
		expect(screen.getByRole("link", { name: getMessage().FLEET_HUB_BACK_TO_LIST }).getAttribute("href")).toBe("/fleet-hub");

		fireRequest.mockClear();
		fireEvent.click(screen.getByRole("button", { name: getMessage().FLEET_HUB_RETRY }));
		expect(fireRequest).toHaveBeenCalledTimes(1);
	});

	it("falls back to a generic message when the failure has no reason", () => {
		setState({ isFetched: true, error: null });
		render(<AgentPage />);
		expect(screen.getByText(getMessage().FLEET_HUB_AGENT_LOAD_FAILED)).toBeTruthy();
	});
});
