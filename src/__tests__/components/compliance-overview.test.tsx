/**
 * @jest-environment jsdom
 */

const fetchState: { data?: unknown; error?: unknown; isFetched?: boolean; isLoading?: boolean } = {};

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/hooks/useFetchWrapper", () => () => ({ fireRequest: jest.fn(), ...fetchState }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({}) }));
jest.mock("@/components/(playground)/collector/entity-link", () => {
	const EntityLink = ({ name }: { name: string }) => <span>{name}</span>;
	return EntityLink;
});
jest.mock("recharts", () => {
	const Stub = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { Bar: Stub, BarChart: Stub, CartesianGrid: Stub, Legend: Stub, ResponsiveContainer: Stub, Tooltip: Stub, XAxis: Stub, YAxis: Stub };
});

import { render, screen } from "@testing-library/react";
import Overview from "@/components/(playground)/compliance/overview";
import type { ComplianceOverview } from "@/lib/platform/compliance/overview";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";

const m = getMessage();

const OVERVIEW: ComplianceOverview = {
	guard: { level: "off", files: false, computers: 4 },
	dataProtection: { events: 0, blocked: 0, redacted: 0, warned: 0, people: 0, trend: [], topKinds: [], topPeople: [] },
	injection: { agentsMode: "warn", gatewayMode: "block", events: 2, blocked: 1, warned: 1 },
	holds: { active: 2, released: 1, recordsHeld: 1200, custodians: 1 },
	codingAgents: {
		sessions: 3,
		people: 1,
		byVendor: [],
		byPermissionMode: [],
		permissionsBypassed: 0,
		captureReduced: 0,
		commits: 2,
		pullRequests: 1,
		editsAccepted: 0,
		editsRejected: 0,
		subagentFanout: 0,
		guarded: 0,
		billingUnknown: 0,
	},
	audit: null,
	retention: [
		{ source: "AI usage", days: 730 },
		{ source: "App activity", days: 30 },
	],
};

beforeEach(() => {
	for (const key of Object.keys(fetchState)) delete fetchState[key as keyof typeof fetchState];
	(useRootStore as unknown as jest.Mock).mockImplementation((selector) =>
		selector({
			filter: { details: { timeLimit: { start: new Date("2026-09-01"), end: new Date("2026-09-19") } } },
			databaseConfig: { ping: { status: "success" } },
		})
	);
});

describe("Compliance overview copy", () => {
	it("draws its panels from the messages file", () => {
		Object.assign(fetchState, { data: OVERVIEW, isFetched: true });
		render(<Overview />);

		expect(screen.getByText(m.COMPLIANCE_OVERVIEW_GUARD_OFF_TITLE)).toBeInTheDocument();
		// SHIELD: workspace isolation — the policy is Security's page: named, not linked.
		expect(screen.getByText(m.COMPLIANCE_OVERVIEW_GUARD_OFF_LINK)).toBeInTheDocument();
		expect(screen.queryByRole("link", { name: m.COMPLIANCE_OVERVIEW_GUARD_OFF_LINK })).toBeNull();
		expect(Array.from(document.querySelectorAll("a")).map((a) => a.getAttribute("href")).filter((h) => /^\/(agents|visibility|compliance\/(data-protection|prompt-injection|policies))/.test(h || ""))).toEqual([]);
		expect(screen.getByText(m.COMPLIANCE_OVERVIEW_GUARD_OFF_LABEL)).toBeInTheDocument();
		expect(screen.getByText(m.COMPLIANCE_OVERVIEW_NOTHING_STOPPED)).toBeInTheDocument();
		expect(screen.getByText(m.COMPLIANCE_OVERVIEW_HOLDS_ACTIVE(2, 1, 1200), { exact: false })).toHaveTextContent(
			"2 active, covering 1 person or computer and 1,200 records. 1 released."
		);
		expect(screen.getByText(m.COMPLIANCE_OVERVIEW_AUDIT_ADMINS_ONLY)).toBeInTheDocument();
		expect(screen.getByText(m.COMPLIANCE_OVERVIEW_ACCESS_ADMINS_ONLY)).toBeInTheDocument();
		expect(screen.getByText(m.COMPLIANCE_OVERVIEW_TILE_COMMITS_HINT(1))).toBeInTheDocument();
		expect(screen.getByText("2 years")).toBeInTheDocument();
		expect(screen.getByText("30 days")).toBeInTheDocument();
		expect(screen.getByText(m.COMPLIANCE_OVERVIEW_RETENTION_HOLD_NOTE)).toBeInTheDocument();
	});

	it("says so when the overview fails", () => {
		Object.assign(fetchState, { error: "boom", isFetched: true });
		render(<Overview />);
		expect(screen.getByText(m.COMPLIANCE_OVERVIEW_LOAD_ERROR)).toBeInTheDocument();
	});
});
