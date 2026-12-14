/**
 * @jest-environment jsdom
 *
 * With the ClickHouse ping failed, the Telemetry list and chart used to stay
 * on their loading skeletons for good: mounting resets the fetch hooks to
 * "loading", and the requests were only sent after a successful ping. The
 * list now still asks its source (it may be an external one) and shows the
 * answer, including an error, in its error state.
 */
import { act, render, screen, waitFor } from "@testing-library/react";

jest.mock("@/utils/api", () => ({ getData: jest.fn(), deleteData: jest.fn() }));
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
	usePathname: () => "/telemetry",
	useSearchParams: () => new URLSearchParams("tab=traces"),
}));
jest.mock("@/components/(playground)/filter/traces-filter", () => () => null);
jest.mock("@/components/(playground)/observability/generation-health-bar", () => () => null);
jest.mock("@/components/(playground)/observability/agent-loop-bar", () => () => null);
jest.mock("@/components/(playground)/observability/trace-detail-page", () => ({ TraceDetailView: () => null }));
jest.mock("@/components/(playground)/observability/metric-detail-page", () => ({ MetricDetailView: () => null }));
jest.mock("@/components/(playground)/observability/log-detail-page", () => ({ LogDetailView: () => null }));
jest.mock("@/components/(playground)/observability/query-jobs", () => ({
	QueryJobsDrawer: () => null,
	useQueryJobs: () => ({ start: jest.fn() }),
}));
jest.mock("recharts", () => {
	const Stub = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { ResponsiveContainer: Stub, BarChart: Stub, CartesianGrid: Stub, XAxis: Stub, YAxis: Stub, Tooltip: Stub, Bar: Stub };
});

import { getData } from "@/utils/api";
import { useRootStore } from "@/store";
import ObservabilitySignalList from "@/components/(playground)/observability/signal-list";
import { getSignalConfig } from "@/components/(playground)/observability/registry";

describe("Telemetry list when the ClickHouse ping failed", () => {
	beforeEach(() => {
		jest.mocked(getData).mockReset();
		const state = useRootStore.getState();
		state.databaseConfig.setPing({ status: "failure", error: "connect ECONNREFUSED 127.0.0.1:8123" });
		state.filter.updateFilter("timeLimit.type", "24H");
		state.filter.updateFilter("filterReady", true);
	});

	it("asks the source and shows its error instead of endless skeletons", async () => {
		jest.mocked(getData).mockResolvedValue({ err: "connect ECONNREFUSED 127.0.0.1:8123" });

		await act(async () => {
			render(<ObservabilitySignalList config={getSignalConfig("traces")} />);
		});

		await waitFor(() => {
			const urls = jest.mocked(getData).mock.calls.map(([args]) => (args as { url: string }).url);
			expect(urls).toEqual(
				expect.arrayContaining(["/api/telemetry/request?view=traces", "/api/telemetry/summary/traces?view=traces"])
			);
		});
		await waitFor(() => expect(screen.getAllByRole("alert").length).toBeGreaterThan(0));
		expect(document.querySelector("[aria-busy='true']")).toBeNull();
	});
});
