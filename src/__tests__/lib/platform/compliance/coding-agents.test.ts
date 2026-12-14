/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { EMPTY_CODING_AGENTS, getCodingAgentsCompliance } from "@/lib/platform/compliance/coding-agents";

const sessions = connectorDataCollector as jest.Mock;
const guard = intelligenceDataCollector as jest.Mock;
const window = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-09-19T00:00:00Z") };

const row = (over: Partial<Record<string, unknown>>) => ({
	session_id: "s",
	vendor: "claude-code",
	user: "ana",
	permission_mode: "default",
	capture_mode: "full",
	billing_mode: "subscription",
	commits: 0,
	prs: 0,
	accepts: 0,
	rejects: 0,
	subagents: 0,
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	guard.mockResolvedValue({ data: [], err: null });
});

describe("coding-agent compliance", () => {
	it("rolls sessions up by person, tool and permission mode, and flags what a reviewer asks about", async () => {
		sessions.mockResolvedValue({
			data: [
				row({ session_id: "s1", commits: "2", prs: "1", accepts: "5", rejects: "1" }),
				row({ session_id: "s2", user: "Ana", permission_mode: "bypassPermissions", capture_mode: "metadata_only", subagents: "4" }),
				row({ session_id: "s3", user: "bo", vendor: "codex", permission_mode: "", billing_mode: "" }),
			],
			err: null,
		});
		guard.mockResolvedValue({ data: [{ session_id: "s2" }], err: null });

		const o = await getCodingAgentsCompliance("tenant-a", window);
		expect(o).toMatchObject({
			sessions: 3,
			people: 2, // "ana" and "Ana" are one person
			permissionsBypassed: 1,
			captureReduced: 1,
			commits: 2,
			pullRequests: 1,
			editsAccepted: 5,
			editsRejected: 1,
			subagentFanout: 1,
			guarded: 1,
			billingUnknown: 1,
		});
		expect(o.byVendor).toEqual([
			{ vendor: "claude-code", sessions: 2 },
			{ vendor: "codex", sessions: 1 },
		]);
		expect(o.byPermissionMode).toEqual(
			expect.arrayContaining([
				{ mode: "default", sessions: 1 },
				{ mode: "bypassPermissions", sessions: 1 },
				{ mode: "not reported", sessions: 1 },
			])
		);
	});

	it("reads the spans on the tenant's connection and the guard events inside the tenant", async () => {
		sessions.mockResolvedValue({ data: [row({ session_id: "s'1" })], err: null });
		await getCodingAgentsCompliance("tenant-a", window);
		expect(sessions).toHaveBeenCalledTimes(1);
		const [params, , tenant] = sessions.mock.calls[0];
		expect(tenant).toBe("tenant-a");
		expect(params.query).toContain("FROM otel_traces");
		expect(params.query).toContain("GROUP BY session_id");
		const [guardParams, , guardTenant] = guard.mock.calls[0];
		expect(guardTenant).toBe("tenant-a");
		expect(guardParams.query).toContain("database_config_id = 'tenant-a'");
		expect(guardParams.query).toContain("session_id IN ('s\\'1')");
		expect(guardParams.query).toContain("action IN ('block', 'redact')");
	});

	it("is empty for a tenant that has never received a span", async () => {
		sessions.mockResolvedValue({ err: { type: "UNKNOWN_TABLE", code: "60" } });
		expect(await getCodingAgentsCompliance("tenant-a", window)).toEqual(EMPTY_CODING_AGENTS);
		expect(guard).not.toHaveBeenCalled();
	});

	it("does not let a guard-events failure hide the sessions", async () => {
		sessions.mockResolvedValue({ data: [row({ session_id: "s1" })], err: null });
		guard.mockResolvedValue({ err: "TIMEOUT_EXCEEDED" });
		const o = await getCodingAgentsCompliance("tenant-a", window);
		expect(o.sessions).toBe(1);
		expect(o.guarded).toBe(0);
	});

	it("surfaces any other read failure", async () => {
		sessions.mockResolvedValue({ err: "TIMEOUT_EXCEEDED" });
		await expect(getCodingAgentsCompliance("tenant-a", window)).rejects.toThrow(/TIMEOUT/);
	});
});
