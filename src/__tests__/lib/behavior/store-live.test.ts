/**
 * @jest-environment node
 *
 * The behavior engine's Postgres side and live change reader: a finding
 * resolved long ago that comes back is reopened, not left resolved; a
 * settings change made to one app names that app, so correlation never
 * blames it for another.
 */
const { model } = require("../../fixtures/analyst-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/behavior/clickhouse", () => ({ liveTenantIO: jest.fn() }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn() }));

import { applyFindingPlan } from "@/lib/behavior/store";
import { changes } from "@/lib/behavior/live";
import { correlateChange } from "@/lib/behavior/correlate";
import type { FindingPlan } from "@/lib/behavior/findings";

const NOW = new Date(Date.UTC(2026, 9, 30, 12, 0));
const place = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" };

beforeEach(() => {
	mockHolder.db = {
		behaviorFinding: model("finding", { unique: [["databaseConfigId", "dedupeKey"]] }),
		featureFlagVersion: model("flagVersion"),
		auditEvent: model("audit"),
	};
});

it("reopens a finding resolved more than a week ago when it comes back", async () => {
	mockHolder.db.behaviorFinding.rows.push({
		id: "old",
		...place,
		dedupeKey: "spike:key",
		status: "resolved",
		severity: "warning",
		occurrences: 3,
		firstSeenAt: new Date(NOW.getTime() - 30 * 86_400_000),
		lastSeenAt: new Date(NOW.getTime() - 20 * 86_400_000),
	});
	const plan: FindingPlan = {
		create: [{ key: "spike:key", kind: "spike", category: "observability", signal: "error_rate", entity: "checkout", dimension: "", severity: "critical", value: 0.4, evidence: {}, at: NOW.getTime() }],
		refresh: [],
		reopen: [],
		resolve: [],
		alert: [],
	};
	const ids = await applyFindingPlan(place, plan, NOW);
	expect(ids.get("spike:key")).toBe("old");
	expect(mockHolder.db.behaviorFinding.rows[0]).toMatchObject({ status: "open", severity: "critical", occurrences: 4, lastSeenAt: NOW });
});

it("names the app an app-targeted settings change was for", async () => {
	mockHolder.db.auditEvent.rows.push(
		{ organisationId: "org_a", databaseConfigId: "cfg_a", category: "change", outcome: "success", action: "rasp.settings.update", targetType: "app", targetId: "billing", createdAt: new Date(NOW.getTime() - 60_000) },
		{ organisationId: "org_a", databaseConfigId: "cfg_a", category: "change", outcome: "success", action: "collection.update", targetType: "collection", targetId: "x", createdAt: new Date(NOW.getTime() - 120_000) }
	);
	const found = await changes({ id: "cfg_a", projectId: "proj_a", organisationId: "org_a" }, new Date(NOW.getTime() - 3_600_000), NOW);
	expect(found).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ kind: "config", label: "rasp.settings.update", entity: "billing" }),
			expect.objectContaining({ kind: "config", label: "collection.update", entity: null }),
		])
	);
	// billing's change is never checkout's explanation; the environment-wide one may be.
	expect(correlateChange(NOW.getTime(), "checkout", found)).toMatchObject({ label: "collection.update" });
	expect(correlateChange(NOW.getTime(), "billing", found)).toMatchObject({ label: "rasp.settings.update", sameEntity: true });
});
