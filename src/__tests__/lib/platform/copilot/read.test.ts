/**
 * @jest-environment node
 */
const mockCollector = jest.fn();
jest.mock("@/lib/platform/common", () => ({ dataCollector: (...a: unknown[]) => mockCollector(...a) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn(), scopeLegacyOtelTracesSql: (q: string) => q }));

import { copilotOverview, editorOf } from "@/lib/platform/copilot/read";
import { copilotHookQuery } from "@/lib/platform/copilot/hooks";

const TENANT = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
	mockCollector.mockReset();
	mockCollector.mockImplementation(async ({ query }: { query: string }) => {
		if (query.includes("GROUP BY login"))
			return { data: [
				{ login: "busy", active_days: 9, interactions: 50 },
				{ login: "rare", active_days: 2, interactions: 3 },
			] };
		if (query.includes("last_activity_editor") && !query.includes("count()"))
			return { data: [{ login: "busy", last_activity_at: "2026-10-12 10:00:00", last_activity_editor: "vscode/1.105.0/copilot-chat/0.32.0" }] };
		if (query.includes("FROM shield360_copilot_audit_events")) return { data: [{ at: "2026-10-10", action: "copilot.policy_changed", actor: "admin", target: "octo" }] };
		return { data: [] };
	});
});

describe("copilotOverview", () => {
	it("filters every query by the tenant", async () => {
		await copilotOverview(TENANT, 28, { isAdmin: true });
		for (const [{ query }] of mockCollector.mock.calls) expect(query).toContain(TENANT);
	});

	it("hides people below the cohort floor and audit names from viewers", async () => {
		const viewer = await copilotOverview(TENANT, 28, { isAdmin: false });
		expect(viewer.users.map((u) => [u.login, u.masked])).toEqual([["busy", false], ["#2", true]]);
		expect(viewer.users[0].lastActivityEditor).toBe("vscode");
		expect(viewer.audit[0]).toMatchObject({ action: "copilot.policy_changed", actor: "", target: "" });
		const admin = await copilotOverview(TENANT, 28, { isAdmin: true });
		expect(admin.users.map((u) => u.login)).toEqual(["busy", "rare"]);
		expect(admin.audit[0].actor).toBe("admin");
	});

	it("reads only Copilot's own spans for the hook view", () => {
		const q = copilotHookQuery(28);
		expect(q).toContain("= 'copilot'");
		expect(q).toContain("coding_agent.client.surface");
		expect(copilotHookQuery(100000)).toContain("INTERVAL 365 DAY");
		expect(editorOf("JetBrains-IC/2025.2/copilot-intellij/1.5")).toBe("JetBrains-IC");
	});
});
