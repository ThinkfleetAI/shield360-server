/**
 * @jest-environment jsdom
 */
// SHIELD: plans / landing — a free organisation's database is made on first
// need. Home did that and the gate sent every such page there; Home is gone,
// so the gate shows the setup in the page's place, wherever the person is.
import { render, screen } from "@testing-library/react";

let mockPath = "/compliance/ai-inventory";
let mockState: { project?: { id: string }; configs: unknown; loading: boolean } = { project: { id: "proj-1" }, configs: [], loading: false };
let mockSetup = { isProvisioning: false, isSetupLoading: false };
const fetchDatabaseConfigList = jest.fn();

jest.mock("next/navigation", () => ({ usePathname: () => mockPath }));
jest.mock("next-auth/react", () => ({ useSession: () => ({ data: { base316Token: "t" } }) }));
jest.mock("@/helpers/client/database-config", () => ({
	fetchDatabaseConfigList: (...a: unknown[]) => fetchDatabaseConfigList(...a),
	projectHasDatabaseConfig: (list: unknown) => Array.isArray(list) && list.length > 0,
}));
jest.mock("@/selectors/database-config", () => ({ getDatabaseConfigList: "configs", getDatabaseConfigListIsLoading: "loading" }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: "project" }));
jest.mock("@/store", () => ({ useRootStore: (key: "configs" | "loading" | "project") => mockState[key] }));
jest.mock("@/utils/hooks/use-project-database-setup", () => ({ useWorkspaceSetup: () => mockSetup }));

import WorkspaceSetupGate, { keepsWorkspaceSetup, needsWorkspaceSetup } from "@/components/(playground)/workspace-setup-gate";
import * as m from "@/constants/messages/en";

const base = {
	hosted: true,
	pathname: "/compliance/ai-inventory",
	projectId: "proj-1",
	databaseConfigs: [] as unknown[],
	isLoading: false,
};

beforeEach(() => {
	mockPath = "/compliance/ai-inventory";
	mockState = { project: { id: "proj-1" }, configs: [], loading: false };
	mockSetup = { isProvisioning: false, isSetupLoading: false };
});

describe("the workspace setup gate", () => {
	it("holds a hosted page that reads telemetry while the project has no database, the main page included", () => {
		expect(needsWorkspaceSetup(base)).toBe(true);
		expect(needsWorkspaceSetup({ ...base, pathname: "/agents" })).toBe(true);
		expect(needsWorkspaceSetup({ ...base, pathname: "/security" })).toBe(true);
	});

	it("leaves the page alone once the project has a database", () => {
		expect(needsWorkspaceSetup({ ...base, databaseConfigs: [{ id: "cfg-1" }] })).toBe(false);
	});

	it("never holds a page outside the hosted SaaS, where the database is the operator's to connect", () => {
		expect(needsWorkspaceSetup({ ...base, hosted: false })).toBe(false);
	});

	it("waits while the list is loading or not read yet, so a ready workspace never flickers", () => {
		expect(needsWorkspaceSetup({ ...base, isLoading: true })).toBe(false);
		expect(needsWorkspaceSetup({ ...base, databaseConfigs: undefined })).toBe(false);
		expect(needsWorkspaceSetup({ ...base, projectId: undefined })).toBe(false);
	});

	it("keeps the pages that work without a database reachable", () => {
		for (const pathname of ["/onboarding", "/getting-started", "/chat", "/settings/billing", "/settings", "/portal/licenses"]) {
			expect(needsWorkspaceSetup({ ...base, pathname })).toBe(false);
		}
		expect(needsWorkspaceSetup({ ...base, pathname: "/homepage-lookalike" })).toBe(true);
	});

	it("holds /setup until the database exists: its key and live checks need one", () => {
		expect(needsWorkspaceSetup({ ...base, pathname: "/setup" })).toBe(true);
	});

	it("keeps the setup up while its own reload runs, so the page and the setup never take turns", () => {
		expect(keepsWorkspaceSetup({ ...base, isLoading: true, showing: true })).toBe(true);
		expect(keepsWorkspaceSetup({ ...base, isLoading: true, showing: false })).toBe(false);
		expect(keepsWorkspaceSetup({ ...base, isLoading: true, databaseConfigs: [{ id: "cfg-1" }], showing: true })).toBe(false);
		expect(keepsWorkspaceSetup({ ...base, pathname: "/chat", showing: true })).toBe(false);
	});

	it("shows the setup in the page's place: setting up, then what to do if it did not finish", () => {
		mockSetup = { isProvisioning: true, isSetupLoading: false };
		const { rerender } = render(
			<WorkspaceSetupGate>
				<div>page</div>
			</WorkspaceSetupGate>
		);
		expect(screen.queryByText("page")).toBeNull();
		expect(screen.getByRole("status")).toHaveTextContent(m.WORKSPACE_SETTING_UP);
		mockSetup = { isProvisioning: false, isSetupLoading: false };
		rerender(
			<WorkspaceSetupGate>
				<div>page</div>
			</WorkspaceSetupGate>
		);
		expect(screen.getByRole("status")).toHaveTextContent(m.WORKSPACE_SETUP_PENDING);
	});

	it("shows the page once the database exists", () => {
		mockState = { project: { id: "proj-1" }, configs: [{ id: "cfg-1" }], loading: false };
		render(
			<WorkspaceSetupGate>
				<div>page</div>
			</WorkspaceSetupGate>
		);
		expect(screen.getByText("page")).toBeTruthy();
	});
});
