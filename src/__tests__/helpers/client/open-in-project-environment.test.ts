/** @jest-environment jsdom */

// SHIELD: Command — opening a command view event where it happened: its
// project, then its environment (the header's per-project choice, which picks
// the database every request uses), then its database config marked current.
// The server checks the project and the config on each of those calls.

const mockPost = jest.fn();
const mockGet = jest.fn();
jest.mock("@/utils/api", () => ({ postData: (...a: unknown[]) => mockPost(...a), getData: (...a: unknown[]) => mockGet(...a) }));
jest.mock("@/helpers/client/database-config", () => ({
	fetchDatabaseConfigList: jest.fn(async () => undefined),
	pingActiveDatabaseConfig: jest.fn(async () => undefined),
	changeActiveDatabaseConfig: jest.fn(async (_id: string, ok: () => void) => ok()),
}));
jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock("posthog-js", () => ({ __esModule: true, default: { capture: jest.fn(), group: jest.fn() } }));

import { openInProjectEnvironment } from "@/helpers/client/project";
import { changeActiveDatabaseConfig } from "@/helpers/client/database-config";
import { environmentStorageKey } from "@/lib/tenancy/active-environment";
import { useRootStore } from "@/store";

const target = { projectId: "p2", environment: "Staging", databaseConfigId: "d2" };

beforeEach(() => {
	jest.clearAllMocks();
	window.localStorage.clear();
	mockPost.mockResolvedValue({});
	const state = useRootStore.getState();
	state.organisation.setList([{ id: "org-1", isCurrent: true }] as never);
	state.project.setList([{ id: "p1" }, { id: "p2" }] as never);
	state.project.setCurrent({ id: "p1" } as never);
	state.project.setCurrentEnvironment("production");
});

describe("openInProjectEnvironment", () => {
	it("switches project, environment and database config, then opens", async () => {
		const open = jest.fn();
		const changed = jest.fn();
		window.addEventListener("shield360:environment-changed", changed);
		await openInProjectEnvironment(target, open);
		expect(mockPost).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/organisation/org-1/projects/current/p2" }));
		expect(useRootStore.getState().project.current?.id).toBe("p2");
		expect(window.localStorage.getItem(environmentStorageKey("p2"))).toBe("staging");
		expect(useRootStore.getState().project.currentEnvironment).toBe("staging");
		expect(changed).toHaveBeenCalled();
		expect(changeActiveDatabaseConfig).toHaveBeenCalledWith("d2", expect.any(Function), { silent: true });
		expect(open).toHaveBeenCalledTimes(1);
	});

	it("only switches the environment within the current project", async () => {
		const open = jest.fn();
		await openInProjectEnvironment({ ...target, projectId: "p1" }, open);
		expect(mockPost).not.toHaveBeenCalled();
		expect(useRootStore.getState().project.currentEnvironment).toBe("staging");
		expect(changeActiveDatabaseConfig).toHaveBeenCalledWith("d2", expect.any(Function), { silent: true });
		expect(open).toHaveBeenCalledTimes(1);
	});

	it("opens nothing when the project switch is refused", async () => {
		mockPost.mockResolvedValue({ err: "Not allowed" });
		const open = jest.fn();
		await openInProjectEnvironment(target, open);
		expect(changeActiveDatabaseConfig).not.toHaveBeenCalled();
		expect(useRootStore.getState().project.currentEnvironment).toBe("production");
		expect(open).not.toHaveBeenCalled();
	});

	it("opens nothing when the database config is refused", async () => {
		(changeActiveDatabaseConfig as jest.Mock).mockImplementationOnce(async () => undefined);
		const open = jest.fn();
		await openInProjectEnvironment({ ...target, projectId: "p1" }, open);
		expect(open).not.toHaveBeenCalled();
	});
});
