/**
 * @jest-environment node
 *
 * SHIELD: "Secured by Shield360" badge — evaluation and revocation. A badge
 * verifies only when every stated check passes; one that stops is revoked at
 * once, audited and alerted once per failing run; a check that cannot be read
 * does not pass; a lapsed module makes it unavailable.
 */
import { createBadgeDb } from "../../../../../test-support/app-badges";

const fake = createBadgeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/evaluation/prompt-injection", () => ({ PROMPT_INJECTION_LABEL: "Prompt Injection", PROMPT_INJECTION_TYPE_ID: "prompt_injection" }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn() }));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: async (_n: string, _t: number, task: () => Promise<unknown>) => ({ ran: true, result: await task() }) }));

import { evaluateAllBadges, evaluateBadge, type EvaluateDeps } from "@/lib/security/badges/evaluate";
import { evidenceQueries, clickHouseTime } from "@/lib/security/badges/evidence";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

const NOW = new Date("2026-10-29T12:00:00Z");
const SEEN = new Date("2026-10-29T11:30:00Z");

function deps(over: Partial<{ span: Date | null; guard: Date | null | Error; injection: Date | null; paid: boolean; module: boolean }> = {}) {
	const o = { span: SEEN, guard: SEEN as Date | null | Error, injection: SEEN, paid: true, module: true, ...over };
	const d: EvaluateDeps = {
		evidence: {
			lastSpan: jest.fn(async () => o.span),
			lastGuardDecision: jest.fn(async () => {
				if (o.guard instanceof Error) throw o.guard;
				return o.guard;
			}),
			lastInjectionCheck: jest.fn(async () => o.injection),
		},
		paidPlan: jest.fn(async () => o.paid),
		moduleHeld: jest.fn(async () => o.module),
		emit: jest.fn(async () => undefined) as unknown as EvaluateDeps["emit"],
		audit: jest.fn(async () => undefined),
	};
	return d;
}

async function badge(over: Record<string, unknown> = {}) {
	const row = await fake.db.appBadge.create({
		data: { publicId: "AbCdEfGhIjKlMnOpQrStUvWx", databaseConfigId: "tenant-a", app: "checkout-api", enabled: true, checks: ["reporting", "guard", "injection", "plan"], allowedDomains: [], showOrganisation: false, displayName: null, ...over },
	});
	return row!.id as string;
}

beforeEach(() => {
	fake.reset();
	fake.addConfig({ id: "tenant-a", projectId: "p1", organisationId: "org1", organisationName: "Acme" });
});

it("verifies when every stated check passes, and records when", async () => {
	const id = await badge();
	const d = deps();
	const outcome = await evaluateBadge(id, NOW, d);
	expect(outcome?.status).toBe("verified");
	const row = fake.badges[0];
	expect(row.status).toBe("verified");
	expect(row.evaluatedAt).toEqual(NOW);
	expect(row.lastVerifiedAt).toEqual(NOW);
	expect(row.results).toEqual(expect.arrayContaining([{ id: "reporting", passed: true, lastSeen: SEEN.toISOString() }, { id: "plan", passed: true }]));
	expect(d.emit).not.toHaveBeenCalled();
});

it("runs only the checks the badge states", async () => {
	const id = await badge({ checks: ["reporting"] });
	const d = deps({ paid: false, guard: null });
	expect((await evaluateBadge(id, NOW, d))?.status).toBe("verified");
	expect(d.paidPlan).not.toHaveBeenCalled();
	expect(d.evidence.lastGuardDecision).not.toHaveBeenCalled();
});

it("revokes a verified badge when a check fails: audited and alerted once per failing run", async () => {
	const id = await badge();
	await evaluateBadge(id, NOW, deps());
	const d = deps({ guard: null });
	const later = new Date(NOW.getTime() + 15 * 60_000);
	const outcome = await evaluateBadge(id, later, d);
	expect(outcome).toMatchObject({ status: "failing", revoked: true });
	expect(fake.badges[0].failingSince).toEqual(later);
	expect(d.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "app_badge.revoked", organisationId: "org1", metadata: { app: "checkout-api", failed: "guard" } }));
	expect(d.emit).toHaveBeenCalledWith(expect.objectContaining({ organisationId: "org1", kind: "badge.revoked", severity: "warning", dedupeKey: `badge:${id}:${later.toISOString()}` }));

	// Still failing at the next run: no second alert.
	const again = deps({ guard: null });
	expect((await evaluateBadge(id, new Date(later.getTime() + 15 * 60_000), again))?.revoked).toBe(false);
	expect(again.emit).not.toHaveBeenCalled();
	expect(fake.badges[0].failingSince).toEqual(later);
});

it("does not pass a check whose evidence cannot be read", async () => {
	const id = await badge();
	const outcome = await evaluateBadge(id, NOW, deps({ guard: new Error("ClickHouse down") }));
	expect(outcome?.status).toBe("failing");
	expect(outcome?.results.find((r) => r.id === "guard")).toEqual({ id: "guard", passed: false, error: true });
});

it("makes the badge unavailable, and revokes it, when the module lapses", async () => {
	const id = await badge();
	await evaluateBadge(id, NOW, deps());
	const d = deps({ module: false });
	const outcome = await evaluateBadge(id, new Date(NOW.getTime() + 60_000), d);
	expect(outcome).toMatchObject({ status: "unavailable", revoked: true, results: [] });
	expect(d.evidence.lastSpan).not.toHaveBeenCalled();
	expect(d.audit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ failed: "module" }) }));
});

it("audits a badge coming back", async () => {
	const id = await badge();
	await evaluateBadge(id, NOW, deps({ span: null }));
	const d = deps();
	expect((await evaluateBadge(id, new Date(NOW.getTime() + 60_000), d))?.restored).toBe(true);
	expect(d.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "app_badge.restored" }));
	expect(fake.badges[0].failingSince).toBeNull();
});

it("evaluates enabled badges only", async () => {
	await badge();
	await badge({ app: "other-app", publicId: "ZZZZZZZZZZZZZZZZZZZZZZZZ", enabled: false });
	const d = deps();
	expect(await evaluateAllBadges(NOW, d)).toEqual({ evaluated: 1, revoked: 0, failed: 0 });
	expect(fake.badges.find((b) => b.app === "other-app")?.status).toBe("pending");
});

describe("evidence queries", () => {
	const q = evidenceQueries("tenant-a", { reporting: new Date("2026-10-28T12:00:00Z"), activity: new Date("2026-10-22T12:00:00Z") });

	it("bind the app and scope collector tables to the tenant", () => {
		for (const sql of Object.values(q)) {
			expect(sql).toContain("{app:String}");
			expect(sql).not.toMatch(/checkout-api/);
		}
		expect(q.guard).toContain(tenantPredicate("tenant-a"));
		expect(q.injectionDetections).toContain(tenantPredicate("tenant-a"));
		expect(q.guard).toMatch(/action IN \('warn'.*'block'/);
		expect(q.reporting).toContain("2026-10-28 12:00:00");
		// Heartbeats: the last 24 hours, warn or block for some kind / injection on.
		expect(q.guardHeartbeat).toContain("shield360_guard_heartbeats");
		expect(q.guardHeartbeat).toContain("enforcing = 1");
		expect(q.guardHeartbeat).toContain("2026-10-28 12:00:00");
		expect(q.injectionHeartbeat).toContain("injection = 1");
		expect(q.guardHeartbeat).toContain(tenantPredicate("tenant-a"));
	});

	it("reads ClickHouse times as UTC, and an empty max() as none", () => {
		expect(clickHouseTime("2026-10-29 11:30:00")).toEqual(SEEN);
		expect(clickHouseTime("2026-10-29 11:30:00.000")).toEqual(SEEN);
		expect(clickHouseTime("1970-01-01 00:00:00")).toBeNull();
		expect(clickHouseTime(undefined)).toBeNull();
	});
});
