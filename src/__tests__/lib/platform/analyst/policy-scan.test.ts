/**
 * @jest-environment node
 *
 * Policy tuning end to end against an in-memory database: the daily scan
 * reads the environment's effective policy and its guards' decisions (every
 * query with the tenant predicate), raises a finding whose suggestion the
 * Findings inbox can offer, changes no policy, resolves the finding once the
 * behaviour clears, and leaves the other checks running when a read fails.
 */
const { createAnalystDb } = require("../../../fixtures/analyst-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("ai", () => ({ generateText: jest.fn(), stepCountIs: jest.fn() }));
jest.mock("@/lib/platform/chat/stream", () => ({ getModelInstance: jest.fn() }));
jest.mock("@/lib/platform/chat/config", () => ({ getChatConfigWithApiKey: jest.fn(async () => ({ data: null })), getChatConfig: jest.fn() }));
jest.mock("@/lib/platform/chat/litellm", () => ({ platformChatConfig: jest.fn(() => null) }));
jest.mock("@/lib/platform/chat/metering", () => ({ meterChatUsage: jest.fn(async () => true) }));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(async () => ({ data: [] })),
	dataCollector: jest.fn(async () => ({ data: [] })),
	connectorDataCollector: jest.fn(async () => ({ data: [] })),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { runCheckScan } from "@/lib/platform/analyst/checks/scan";
import { toFindingViewFor } from "@/lib/platform/analyst/findings";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const NOW = new Date("2026-10-01T12:00:00Z");
const TARGET = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" };

function guards(rows: unknown[] | Error) {
	mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) => {
		if (query.includes("arrayJoin(splitByChar(',', kinds))")) {
			if (rows instanceof Error) return { err: rows.message };
			return { data: rows };
		}
		return { data: [] };
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	mockHolder.db = createAnalystDb();
	mockHolder.db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a", environment: "production", createdAt: new Date(), project: { organisationId: "org_a" } });
	mockHolder.db.enforcementPolicy.rows.push({ organisationId: "org_a", settings: JSON.stringify({ "sensitive.all.default": "off", "sensitive.all.email": "warn" }), updatedAt: new Date(), updatedByUserId: null });
	mockHolder.db.collectorDevice.rows.push({ databaseConfigId: "cfg_a", kind: "browser", revokedAt: null, lastSeenAt: NOW, username: "", hostname: "" });
});

it("raises a suggestion from how the policy behaved, without changing the policy, and resolves it when that clears", async () => {
	guards([{ source: "extension", kind: "email", warned: 6, sent_anyway: 24, blocked: 0, masked: 0, total: 30, people: 4 }]);
	const result = await runCheckScan(TARGET, { kinds: ["policy"], trigger: "manual", now: NOW });
	expect(result).toMatchObject({ ok: true, summary: { failedChecks: [], raised: 1 } });
	const row = mockHolder.db.analystFinding.rows[0];
	expect(row).toMatchObject({ kind: "policy", sourceId: "warnings_sent_anyway", sourceType: "check" });
	const view = toFindingViewFor(row, false);
	expect(view.evidence.suggestion?.options.map((o) => o.id)).toEqual(["mask", "block"]);
	expect(view.title).toBe("Email address in Browser: 80% of warnings sent anyway");
	// The analyst changed no policy.
	expect(JSON.parse(mockHolder.db.enforcementPolicy.rows[0].settings)).toEqual({ "sensitive.all.default": "off", "sensitive.all.email": "warn" });
	expect(mockHolder.db.enforcementPolicyOverride.rows).toHaveLength(0);
	for (const [arg, , tenant] of mocked(intelligenceDataCollector).mock.calls) {
		expect((arg as { query: string }).query).toContain("database_config_id = 'cfg_a'");
		expect(tenant).toBe("cfg_a");
	}

	// Masking was applied through the policy route: the kind is no longer warned, so the finding clears.
	mockHolder.db.enforcementPolicyOverride.rows.push({ databaseConfigId: "cfg_a", overrides: JSON.stringify({ "sensitive.browser.email": "mask" }), updatedAt: new Date() });
	mockHolder.db.analystCheckScan.rows[0].lockedUntil = null;
	const later = await runCheckScan(TARGET, { kinds: ["policy"], trigger: "schedule", now: new Date(NOW.getTime() + 86_400_000) });
	expect(later).toMatchObject({ ok: true, summary: { resolved: 1 } });
	expect(mockHolder.db.analystFinding.rows[0].status).toBe("resolved");
});

it("fails only the checks whose read failed, and resolves nothing of theirs", async () => {
	guards(new Error("Code: 60. UNKNOWN_TABLE"));
	const result = await runCheckScan(TARGET, { kinds: ["policy"], trigger: "manual", now: NOW });
	expect(result).toMatchObject({ ok: true });
	if (!result.ok) return;
	expect(result.summary.failedChecks.sort()).toEqual(["dormant_warnings", "unprotected_channel", "warnings_sent_anyway"]);
	expect(result.summary.checks).toBe(6);
});
