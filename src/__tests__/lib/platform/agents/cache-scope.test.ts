/**
 * The agents cache is shared by every request in the process, so a cached
 * read must never be served to a project reading a different database.
 */

jest.mock("@/lib/db-config", () => ({
	getDBConfigByUser: jest.fn(),
}));

import { getDBConfigByUser } from "@/lib/db-config";
import { _resetForTests, invalidatePrefix } from "@/lib/platform/agents/cache";
import { resolveAgentsCacheScope, scopedSwr } from "@/lib/platform/agents/cache-scope";

const current = getDBConfigByUser as jest.Mock;
const policy = { freshMs: 60_000, staleMs: 60_000 };

beforeEach(() => {
	_resetForTests();
	current.mockReset();
});

describe("scopedSwr", () => {
	it("keeps each database config's value separate for the same key", async () => {
		const load = jest.fn(async (db: string | undefined) => `agents of ${db}`);

		current.mockResolvedValue({ id: "project-a" });
		expect(await scopedSwr("agents:tools", "k", policy, load)).toBe("agents of project-a");

		current.mockResolvedValue({ id: "project-b" });
		expect(await scopedSwr("agents:tools", "k", policy, load)).toBe("agents of project-b");

		current.mockResolvedValue({ id: "project-a" });
		expect(await scopedSwr("agents:tools", "k", policy, load)).toBe("agents of project-a");
		expect(load).toHaveBeenCalledTimes(2);
	});

	it("reads with an explicit config without resolving the request's", async () => {
		const load = jest.fn(async (db: string | undefined) => db);
		expect(await scopedSwr("agents:list", "k", policy, load, { dbConfigId: "cfg-1" })).toBe("cfg-1");
		expect(current).not.toHaveBeenCalled();
	});

	it("does not cache when no database config resolves", async () => {
		current.mockRejectedValue(new Error("unauthorized"));
		const load = jest.fn(async (db: string | undefined) => db ?? "none");
		await scopedSwr("agents:list", "k", policy, load);
		await scopedSwr("agents:list", "k", policy, load);
		expect(load).toHaveBeenCalledTimes(2);
		expect(load).toHaveBeenLastCalledWith(undefined);
	});

	it("uses the key shape the materializer invalidates", async () => {
		const load = jest.fn(async () => Math.random());
		const first = await scopedSwr("agents:list", "f", policy, load, { dbConfigId: "cfg-1" });
		invalidatePrefix("agents:list:cfg-1:");
		const second = await scopedSwr("agents:list", "f", policy, load, { dbConfigId: "cfg-1" });
		expect(second).not.toBe(first);
		expect(load).toHaveBeenCalledTimes(2);
	});
});

describe("resolveAgentsCacheScope", () => {
	it("ignores a config without an id", async () => {
		current.mockResolvedValue(null);
		expect(await resolveAgentsCacheScope()).toBeUndefined();
	});
});
