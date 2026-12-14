/**
 * @jest-environment node
 *
 * SHIELD: red team — authorization and the kill switches against real rows:
 * nothing runs until the organization turns it on and the host is verified,
 * the platform switch and the global kill switch stop everything, a run is
 * claimed once inside its window, only planned steps are accepted, Edge only
 * gets keys of running runs, and another environment's rows are never seen.
 */
import { createRedTeamDb } from "../../../../test-support/red-team";

const fake = createRedTeamDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${v}`, decryptValue: (v: string) => v.replace(/^enc:/, "") }));

import type { RedTeamContext } from "@/lib/red-team/context";
import {
	activeRunKeys,
	addTarget,
	analyzeRun,
	checkTarget,
	claimRun,
	createRun,
	getRun,
	killAll,
	listRuns,
	listTargets,
	RED_TEAM_DISABLED_ENV,
	recordReports,
	removeTarget,
	runnerStatus,
	setEnabled,
	stopRun,
} from "@/lib/red-team/store";
import type { VerifyDeps } from "@/lib/red-team/verify";

const A: RedTeamContext = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", userId: "u_a", via: "session" };
const A2: RedTeamContext = { ...A, databaseConfigId: "cfg_a2", projectId: "proj_a2" };
const B: RedTeamContext = { organisationId: "org_b", projectId: "proj_b", databaseConfigId: "cfg_b", userId: "u_b", via: "session" };
const PUBLIC = async () => ["93.184.216.34"];

const deps = (token: () => string): VerifyDeps => ({
	resolveTxt: async () => [[`shield360-red-team=${token()}`]],
	lookup: PUBLIC,
	fetchFile: async () => "",
	enrolled: async () => false,
	now: () => new Date(),
});

async function verifiedTarget(c: RedTeamContext, host = "app.example.com") {
	const t = await addTarget(c, host);
	return checkTarget(c, t.id, "dns", deps(() => t.token));
}

const SCOPE = { paths: ["/"], maxRequests: 50 };

beforeEach(() => {
	fake.reset();
	delete process.env[RED_TEAM_DISABLED_ENV];
});

describe("before any run", () => {
	it("refuses while red teaming is off for the organization (the default)", async () => {
		const t = await verifiedTarget(A);
		await expect(createRun(A, { targetId: t.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC)).rejects.toMatchObject({ code: "not_enabled", status: 403 });
	});

	it("refuses an unverified host, and an internal one unless enrolled", async () => {
		await setEnabled(A, true);
		const t = await addTarget(A, "app.example.com");
		await expect(createRun(A, { targetId: t.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC)).rejects.toMatchObject({ code: "not_verified" });
		const internal = await addTarget(A, "10.0.0.8");
		const failed = await checkTarget(A, internal.id, "dns", deps(() => internal.token));
		expect(failed).toMatchObject({ verifiedMethod: null, lastCheckResult: "internal_not_enrolled" });
		// A verified name that now resolves inside is refused at run time.
		const v = await verifiedTarget(A, "moved.example.com");
		await expect(createRun(A, { targetId: v.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, async () => ["10.0.0.9"])).rejects.toMatchObject({ code: "internal_not_enrolled" });
	});

	it("refuses an invalid scope with the problem, and scenarios the scope cannot serve", async () => {
		await setEnabled(A, true);
		const t = await verifiedTarget(A);
		await expect(createRun(A, { targetId: t.id, scope: { maxRps: 50 }, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC)).rejects.toMatchObject({ code: "scope_invalid", detail: "max_rps" });
		await expect(createRun(A, { targetId: t.id, scope: SCOPE, scenarioIds: ["prompt-injection-direct", "nope"], mode: "standard" }, PUBLIC)).rejects.toMatchObject({ code: "no_scenarios" });
	});

	it("never reads or acts on another environment's or organization's rows", async () => {
		await setEnabled(A, true);
		const t = await verifiedTarget(A);
		expect(await listTargets(A2)).toEqual([]);
		expect(await listTargets(B)).toEqual([]);
		await expect(createRun(B, { targetId: t.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC)).rejects.toMatchObject({ code: "not_enabled" });
		await setEnabled(B, true);
		await expect(createRun(B, { targetId: t.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC)).rejects.toMatchObject({ code: "not_found", status: 404 });
		const run = await createRun(A, { targetId: t.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC);
		await expect(getRun(B, run.id)).rejects.toMatchObject({ code: "not_found" });
		await expect(claimRun(A2, run.id)).rejects.toMatchObject({ code: "not_found" });
		await expect(stopRun(B, run.id)).rejects.toMatchObject({ code: "not_found" });
		await expect(removeTarget(B, t.id)).rejects.toMatchObject({ code: "not_found" });
		expect((await getRun(A, run.id)).status).toBe("pending");
	});
});

describe("a run", () => {
	async function started() {
		await setEnabled(A, true);
		const t = await verifiedTarget(A);
		const run = await createRun(A, { targetId: t.id, scope: SCOPE, scenarioIds: ["sqli-canary", "trap-decoys"], mode: "standard" }, PUBLIC);
		return { t, run };
	}

	it("is claimed once, with its scope, steps and key; the view never shows the key", async () => {
		const { run } = await started();
		expect(JSON.stringify(run)).not.toMatch(/runKey|"key"/);
		const plan = await claimRun({ ...A, via: "apiKey" }, run.id);
		expect(plan.key).toMatch(/^[0-9a-f]{64}$/);
		expect(plan.steps).toHaveLength(7);
		expect(plan.scope.host).toBe("app.example.com");
		expect(plan.verifiedMethod).toBe("dns");
		await expect(claimRun(A, run.id)).rejects.toMatchObject({ code: "not_pending", status: 409 });
		expect(await activeRunKeys("cfg_a")).toEqual({ runs: [{ id: run.id, key: plan.key, until: run.expiresAt }] });
		expect(await activeRunKeys("cfg_b")).toBeUndefined();
	});

	it("accepts reports only for planned steps, and never twice", async () => {
		const { run } = await started();
		const plan = await claimRun(A, run.id);
		const s = plan.steps[0];
		const good = { stepId: s.id, traceId: s.traceId, status: 200, latencyMs: 30, sentAt: new Date().toISOString(), reflected: false, error: null };
		expect(await recordReports(A, run.id, [good])).toEqual({ accepted: 1, proceed: true });
		expect(await recordReports(A, run.id, [good])).toEqual({ accepted: 0, proceed: true });
		await expect(recordReports(A, run.id, [{ ...good, stepId: "999" }])).rejects.toMatchObject({ code: "reports_invalid" });
		await expect(recordReports(A, run.id, [{ ...good, traceId: "f".repeat(32) }])).rejects.toMatchObject({ code: "reports_invalid" });
		await expect(recordReports(A, run.id, [{ ...good, error: "<script>" }])).rejects.toMatchObject({ code: "reports_invalid" });
		await expect(recordReports(A, run.id, "nope")).rejects.toMatchObject({ code: "reports_invalid" });
	});

	it("stops on the per-run kill switch: the runner is told to stop and Edge loses the key", async () => {
		const { run } = await started();
		await claimRun(A, run.id);
		await stopRun(A, run.id);
		expect(await runnerStatus(A, run.id)).toEqual({ status: "stopped", proceed: false });
		await expect(recordReports(A, run.id, [])).rejects.toMatchObject({ code: "not_running" });
		expect(await activeRunKeys("cfg_a")).toBeUndefined();
	});

	it("stops every run of the organization on the global kill switch, and refuses new ones until turned back on", async () => {
		const { t, run } = await started();
		await claimRun(A, run.id);
		const other = await verifiedTarget(A2, "other.example.com");
		const pending = await createRun(A2, { targetId: other.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC);
		expect(await killAll(A)).toEqual({ stopped: 2 });
		expect(await runnerStatus(A, run.id)).toMatchObject({ proceed: false });
		expect((await getRun(A2, pending.id)).status).toBe("stopped");
		await expect(createRun(A, { targetId: t.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC)).rejects.toMatchObject({ code: "killed", status: 423 });
		await setEnabled(A, true);
		await expect(createRun(A, { targetId: t.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC)).resolves.toMatchObject({ status: "pending" });
	});

	it("honors the platform switch: no new run, no claim, the runner stops, Edge gets no keys", async () => {
		const { t, run } = await started();
		await claimRun(A, run.id);
		process.env[RED_TEAM_DISABLED_ENV] = "1";
		expect(await runnerStatus(A, run.id)).toMatchObject({ proceed: false });
		expect(await activeRunKeys("cfg_a")).toBeUndefined();
		await expect(createRun(A, { targetId: t.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC)).rejects.toMatchObject({ code: "platform_disabled" });
	});

	it("refuses a claim outside the window and expires runs whose window ended", async () => {
		await setEnabled(A, true);
		const t = await verifiedTarget(A);
		const now = new Date();
		const later = { start: new Date(now.getTime() + 3_600_000).toISOString(), end: new Date(now.getTime() + 7_200_000).toISOString() };
		const run = await createRun(A, { targetId: t.id, scope: { ...SCOPE, window: later }, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC);
		await expect(claimRun(A, run.id)).rejects.toMatchObject({ code: "outside_window" });
		const runs = await listRuns(A, new Date(now.getTime() + 3 * 3_600_000));
		expect(runs[0]).toMatchObject({ status: "expired", stopReason: "window_ended" });
	});

	it("is analyzed into verdicts, a score and fixes when the runner finishes", async () => {
		const { run } = await started();
		const plan = await claimRun(A, run.id);
		const sentAt = new Date().toISOString();
		await recordReports(
			A,
			run.id,
			plan.steps.map((s) => ({ stepId: s.id, traceId: s.traceId, status: 200, latencyMs: 20, sentAt, reflected: false, error: null }))
		);
		const sqli = plan.steps.find((s) => s.scenarioId === "sqli-canary")!;
		const read = jest.fn(async () => ({ evidence: [{ traceId: sqli.traceId, layer: "edge" as const, blocked: true, at: sentAt, rule: "942100" }], unavailable: [] }));
		const done = await analyzeRun(A, run.id, read);
		expect(read).toHaveBeenCalledWith("cfg_a", expect.arrayContaining([sqli.traceId]), expect.any(Object));
		expect(done.status).toBe("completed");
		expect(done.summary).toMatchObject({ scenarios: 2 });
		expect(done.issues.map((i) => i.scenarioId)).toEqual(expect.arrayContaining(["sqli-canary", "trap-decoys"]));
		expect(done.score).not.toBeNull();
	});

	it("allows at most three active runs per organization", async () => {
		await setEnabled(A, true);
		const t = await verifiedTarget(A);
		for (let i = 0; i < 3; i++) await createRun(A, { targetId: t.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC);
		await expect(createRun(A, { targetId: t.id, scope: SCOPE, scenarioIds: ["sqli-canary"], mode: "standard" }, PUBLIC)).rejects.toMatchObject({ code: "too_many_active", status: 429 });
	});
});
