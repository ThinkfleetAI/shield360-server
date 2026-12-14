/**
 * @jest-environment node
 *
 * SHIELD: automation workflows — the engine without a database. Queueing:
 * matching, conditions, idempotency per event, the hourly storm cap and loop
 * protection (a workflow's own action never retriggers it). Running: dry run,
 * approval gating (four-eyes overrides "automatic"), the approver's authority
 * checked again at run time, the remediation rate cap, retries of a send that
 * may pass, a disabled workflow cancelling, approve/deny and expiry.
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { advanceRun, decideStep, expireIfStale, type EngineDeps, type EngineRun, type EngineWorkflow, type RunState, type StepActions, type StepOutcome } from "@/lib/automation/engine";
import { enqueueWorkflowRuns, type EnqueueDeps, type EnqueueWorkflow, type NewRun } from "@/lib/automation/enqueue";
import { currentRunOrigin, withRunOrigin } from "@/lib/automation/context";
import type { TriggerEvent } from "@/lib/automation/match";
import type { StepRecord, WorkflowStep } from "@/lib/automation/shared";

const NOW = new Date("2026-11-10T12:00:00Z");

const event = (over: Partial<TriggerEvent> = {}): TriggerEvent => ({
	organisationId: "org_a",
	projectId: "proj_a",
	databaseConfigId: "cfg_a",
	event: "opened",
	subject: { type: "alert", id: "evt_1", kind: "rasp.attack", title: "SQL injection on checkout", severity: "critical", service: "checkout", link: "/alerts" },
	attributes: { app: "checkout" },
	...over,
});

const wf = (over: Partial<EnqueueWorkflow> = {}): EnqueueWorkflow => ({
	id: "wf_1",
	organisationId: "org_a",
	projectId: "proj_a",
	databaseConfigId: "cfg_a",
	dryRun: false,
	maxRunsPerHour: 3,
	trigger: { type: "security", events: ["opened"], kinds: [] },
	conditions: { minSeverity: "warning", services: [], environments: [], labels: [] },
	steps: [{ type: "notify", channelId: "chn_1" }],
	...over,
});

function enqueueDeps(workflows: EnqueueWorkflow[]) {
	const runs: NewRun[] = [];
	const suppressed: string[] = [];
	const deps: EnqueueDeps = {
		workflows: async () => workflows,
		runsSince: async (id, since) => runs.filter((r) => r.workflowId === id && since <= NOW).length,
		createRun: async (run) => {
			if (runs.some((r) => r.workflowId === run.workflowId && r.eventKey === run.eventKey)) return false;
			runs.push(run);
			return true;
		},
		suppressed: async (id) => {
			suppressed.push(id);
		},
	};
	return { deps, runs, suppressed };
}

describe("queueing runs", () => {
	it("queues one run per matching workflow with its steps pending", async () => {
		const { deps, runs } = enqueueDeps([wf(), wf({ id: "wf_2", trigger: { type: "problem", events: ["opened"], kinds: [] } }), wf({ id: "wf_3", conditions: { minSeverity: "info", services: ["cart"], environments: [], labels: [] } })]);
		const summary = await enqueueWorkflowRuns(event(), null, deps, NOW);
		expect(summary).toMatchObject({ matched: 1, queued: 1 });
		expect(runs).toHaveLength(1);
		expect(runs[0]).toMatchObject({ workflowId: "wf_1", eventKey: "alert:evt_1:opened", depth: 0, originRunId: null, steps: [{ type: "notify", channelId: "chn_1", status: "pending" }] });
	});

	it("never acts on another organization's, project's or environment's workflow", async () => {
		const { deps, runs } = enqueueDeps([wf({ organisationId: "org_b" }), wf({ id: "wf_p", projectId: "proj_b" }), wf({ id: "wf_e", databaseConfigId: "cfg_staging" })]);
		expect((await enqueueWorkflowRuns(event(), null, deps, NOW)).queued).toBe(0);
		expect(runs).toHaveLength(0);
	});

	it("runs once per event however often the trigger is retried", async () => {
		const { deps, runs } = enqueueDeps([wf()]);
		await enqueueWorkflowRuns(event(), null, deps, NOW);
		const again = await enqueueWorkflowRuns(event(), null, deps, NOW);
		expect(again).toMatchObject({ queued: 0, duplicate: 1 });
		expect(runs).toHaveLength(1);
	});

	it("stops at the hourly cap and counts what it held back", async () => {
		const { deps, runs, suppressed } = enqueueDeps([wf({ maxRunsPerHour: 2 })]);
		for (let i = 0; i < 5; i++) await enqueueWorkflowRuns(event({ subject: { ...event().subject, id: `evt_${i}` } }), null, deps, NOW);
		expect(runs).toHaveLength(2);
		expect(suppressed).toEqual(["wf_1", "wf_1", "wf_1"]);
	});

	it("is never triggered by its own action, and a run its action starts elsewhere triggers nothing further", async () => {
		const { deps, runs } = enqueueDeps([wf(), wf({ id: "wf_2" })]);
		const own = await enqueueWorkflowRuns(event(), { workflowId: "wf_1", runId: "run_1", depth: 0 }, deps, NOW);
		expect(own).toMatchObject({ loop: 1, queued: 1 });
		expect(runs.map((r) => [r.workflowId, r.depth, r.originRunId])).toEqual([["wf_2", 1, "run_1"]]);
		const deeper = await enqueueWorkflowRuns(event({ subject: { ...event().subject, id: "evt_9" } }), { workflowId: "wf_2", runId: "run_2", depth: 1 }, deps, NOW);
		expect(deeper).toMatchObject({ loop: 2, queued: 0 });
	});

	it("carries the run's origin into what its step starts, awaited or not", async () => {
		let seen: unknown = "unset";
		await withRunOrigin({ workflowId: "wf_1", runId: "run_1", depth: 0 }, async () => {
			await new Promise<void>((resolve) =>
				setImmediate(() => {
					seen = currentRunOrigin();
					resolve();
				})
			);
		});
		expect(seen).toEqual({ workflowId: "wf_1", runId: "run_1", depth: 0 });
		expect(currentRunOrigin()).toBeNull();
	});
});

// --------------------------------------------------------------- running

const engineWorkflow = (over: Partial<EngineWorkflow> = {}): EngineWorkflow => ({
	id: "wf_1",
	name: "Contain attacks",
	organisationId: "org_a",
	projectId: "proj_a",
	databaseConfigId: "cfg_a",
	enabled: true,
	remediationsPerHour: 2,
	autoApprovedByUserId: null,
	updatedByUserId: "user_editor",
	createdByUserId: "user_editor",
	...over,
});

const run = (over: Partial<EngineRun> = {}): EngineRun => ({ id: "run_1", event: "opened", subject: event().subject, dryRun: false, depth: 0, ...over });

const state = (steps: WorkflowStep[], over: Partial<RunState> = {}): RunState => ({
	status: "running",
	steps: steps.map((s) => ({ ...s, status: "pending" }) as StepRecord),
	stepIndex: 0,
	attempts: 0,
	nextAttemptAt: null,
	approvalRequestedAt: null,
	finishedAt: null,
	...over,
});

function engine(opts: { fourEyes?: boolean; may?: boolean; slots?: number; outcome?: Partial<Record<string, StepOutcome>> } = {}) {
	const calls: { type: string; actor: string | null; origin: unknown }[] = [];
	let slots = opts.slots ?? 10;
	const act = (type: string) => async (ctx: { actorUserId: string | null }) => {
		calls.push({ type, actor: ctx.actorUserId, origin: currentRunOrigin() });
		return opts.outcome?.[type] ?? { status: "done" as const };
	};
	const actions = Object.fromEntries(["notify", "webhook", "open_incident", "investigate", "contain_agent", "edge_block"].map((t) => [t, act(t)])) as unknown as StepActions;
	const deps: EngineDeps = {
		actions,
		fourEyes: async () => !!opts.fourEyes,
		mayRemediate: jest.fn(async () => opts.may ?? true),
		takeRemediationSlot: async () => (slots-- > 0 ? true : false),
		now: () => NOW,
	};
	return { deps, calls };
}

describe("running a run", () => {
	it("runs each step in order and succeeds, inside the run's origin", async () => {
		const { deps, calls } = engine();
		const next = await advanceRun(run(), engineWorkflow(), state([{ type: "notify", channelId: "c" }, { type: "open_incident" }]), deps);
		expect(next.status).toBe("succeeded");
		expect(next.steps.map((s) => s.status)).toEqual(["done", "done"]);
		expect(calls.map((c) => c.type)).toEqual(["notify", "open_incident"]);
		expect(calls[0].origin).toEqual({ workflowId: "wf_1", runId: "run_1", depth: 0 });
	});

	it("in dry run records what it would do and acts on nothing, approvals included", async () => {
		const { deps, calls } = engine();
		const next = await advanceRun(run({ dryRun: true }), engineWorkflow(), state([{ type: "webhook", channelId: "c" }, { type: "edge_block", auto: false }]), deps);
		expect(next.status).toBe("succeeded");
		expect(next.steps.map((s) => [s.status, s.reason])).toEqual([
			["dry_run", undefined],
			["dry_run", "approval_required"],
		]);
		expect(calls).toEqual([]);
	});

	it("dry runs one remediation while the rest of the run acts", async () => {
		const { deps, calls } = engine();
		const next = await advanceRun(run(), engineWorkflow(), state([{ type: "notify", channelId: "c" }, { type: "contain_agent", dryRun: true }]), deps);
		expect(next.steps.map((s) => s.status)).toEqual(["done", "dry_run"]);
		expect(calls.map((c) => c.type)).toEqual(["notify"]);
	});

	it("stops at a remediation and waits for approval", async () => {
		const { deps, calls } = engine();
		const next = await advanceRun(run(), engineWorkflow(), state([{ type: "notify", channelId: "c" }, { type: "contain_agent" }, { type: "notify", channelId: "c" }]), deps);
		expect(next).toMatchObject({ status: "waiting_approval", stepIndex: 1, approvalRequestedAt: NOW });
		expect(next.steps.map((s) => s.status)).toEqual(["done", "waiting_approval", "pending"]);
		expect(calls.map((c) => c.type)).toEqual(["notify"]);
	});

	it("runs an approved remediation as the approver, then the rest", async () => {
		const { deps, calls } = engine();
		const waiting = await advanceRun(run(), engineWorkflow(), state([{ type: "contain_agent" }, { type: "notify", channelId: "c" }]), deps);
		const approved = decideStep(waiting, "approve", { userId: "user_approver", email: "approver@a.example" }, "looks right", NOW)!;
		expect(approved.status).toBe("queued");
		expect(approved.steps[0]).toMatchObject({ status: "approved", decidedByUserId: "user_approver", decidedByEmail: "approver@a.example", comment: "looks right" });
		const next = await advanceRun(run(), engineWorkflow(), { ...approved, status: "running" }, deps);
		expect(next.status).toBe("succeeded");
		expect(calls).toEqual([
			expect.objectContaining({ type: "contain_agent", actor: "user_approver" }),
			expect.objectContaining({ type: "notify", actor: "user_editor" }),
		]);
		expect(next.steps[0]).toMatchObject({ status: "done", decidedByEmail: "approver@a.example" });
	});

	it("stops a denied run without acting", async () => {
		const { deps, calls } = engine();
		const waiting = await advanceRun(run(), engineWorkflow(), state([{ type: "edge_block" }, { type: "notify", channelId: "c" }]), deps);
		const denied = decideStep(waiting, "deny", { userId: "user_approver" }, "", NOW)!;
		expect(denied.status).toBe("denied");
		expect(denied.steps.map((s) => s.status)).toEqual(["denied", "skipped"]);
		expect(calls).toEqual([]);
		expect(decideStep(denied, "approve", { userId: "user_approver" }, "", NOW)).toBeNull();
	});

	it("runs an automatic remediation as the person who marked it, unless four-eyes is on", async () => {
		const auto = engineWorkflow({ autoApprovedByUserId: "user_approver" });
		const on = engine();
		const next = await advanceRun(run(), auto, state([{ type: "contain_agent", auto: true }]), on.deps);
		expect(next.status).toBe("succeeded");
		expect(on.calls).toEqual([expect.objectContaining({ type: "contain_agent", actor: "user_approver" })]);

		const fourEyes = engine({ fourEyes: true });
		const held = await advanceRun(run(), auto, state([{ type: "contain_agent", auto: true }]), fourEyes.deps);
		expect(held.status).toBe("waiting_approval");
		expect(fourEyes.calls).toEqual([]);
	});

	it("never treats a step as automatic without the person who marked it", async () => {
		const { deps, calls } = engine();
		const next = await advanceRun(run(), engineWorkflow({ autoApprovedByUserId: null }), state([{ type: "edge_block", auto: true }]), deps);
		expect(next.status).toBe("waiting_approval");
		expect(calls).toEqual([]);
	});

	it("fails a remediation whose approver no longer holds the permission", async () => {
		const { deps, calls } = engine({ may: false });
		const waiting = state([{ type: "contain_agent" }], { status: "running" });
		waiting.steps[0] = { ...waiting.steps[0], status: "approved", decidedByUserId: "user_gone" };
		const next = await advanceRun(run(), engineWorkflow(), waiting, deps);
		expect(next.status).toBe("failed");
		expect(next.steps[0]).toMatchObject({ status: "failed", reason: "authority_lapsed" });
		expect(calls).toEqual([]);
		expect(deps.mayRemediate).toHaveBeenCalledWith("user_gone", "cfg_a", "contain_agent");
	});

	it("skips remediations past the hourly cap and goes on", async () => {
		const { deps, calls } = engine({ slots: 1 });
		const auto = engineWorkflow({ autoApprovedByUserId: "user_approver" });
		const next = await advanceRun(run(), auto, state([{ type: "edge_block", auto: true }, { type: "contain_agent", auto: true }, { type: "notify", channelId: "c" }]), deps);
		expect(next.status).toBe("succeeded");
		expect(next.steps.map((s) => [s.status, s.reason])).toEqual([
			["done", undefined],
			["skipped", "rate_capped"],
			["done", undefined],
		]);
		expect(calls.map((c) => c.type)).toEqual(["edge_block", "notify"]);
	});

	it("tries a send that may pass again later, then fails it", async () => {
		const { deps } = engine({ outcome: { notify: { status: "failed", reason: "send_failed", retry: true } } });
		let s = state([{ type: "notify", channelId: "c" }]);
		s = await advanceRun(run(), engineWorkflow(), s, deps);
		expect(s).toMatchObject({ status: "queued", attempts: 1, stepIndex: 0 });
		expect(s.nextAttemptAt!.getTime()).toBe(NOW.getTime() + 60_000);
		s = await advanceRun(run(), engineWorkflow(), { ...s, status: "running" }, deps);
		expect(s).toMatchObject({ status: "queued", attempts: 2 });
		s = await advanceRun(run(), engineWorkflow(), { ...s, status: "running" }, deps);
		expect(s.status).toBe("failed");
		expect(s.steps[0]).toMatchObject({ status: "failed", reason: "send_failed" });
	});

	it("goes on past a skipped step, stops at a failed one and turns a throw into a failure", async () => {
		const skip = engine({ outcome: { open_incident: { status: "skipped", reason: "in_incident" } } });
		expect((await advanceRun(run(), engineWorkflow(), state([{ type: "open_incident" }, { type: "notify", channelId: "c" }]), skip.deps)).status).toBe("succeeded");

		const fail = engine({ outcome: { open_incident: { status: "failed", reason: "error" } } });
		const failed = await advanceRun(run(), engineWorkflow(), state([{ type: "open_incident" }, { type: "notify", channelId: "c" }]), fail.deps);
		expect(failed.status).toBe("failed");
		expect(fail.calls.map((c) => c.type)).toEqual(["open_incident"]);

		const thrower = engine();
		thrower.deps.actions.notify = async () => {
			throw new Error("boom");
		};
		const thrown = await advanceRun(run(), engineWorkflow(), state([{ type: "notify", channelId: "c" }]), thrower.deps);
		expect(thrown.steps[0]).toMatchObject({ status: "failed", reason: "error" });
	});

	it("cancels the rest of a run whose workflow was turned off", async () => {
		const { deps, calls } = engine();
		const next = await advanceRun(run(), engineWorkflow({ enabled: false }), state([{ type: "notify", channelId: "c" }]), deps);
		expect(next.status).toBe("cancelled");
		expect(next.steps[0]).toMatchObject({ status: "skipped", reason: "workflow_disabled" });
		expect(calls).toEqual([]);
	});

	it("expires an approval left unanswered for a day", () => {
		const waiting = state([{ type: "contain_agent" }], { status: "waiting_approval", approvalRequestedAt: new Date(NOW.getTime() - 25 * 3_600_000) });
		waiting.steps[0].status = "waiting_approval";
		expect(expireIfStale(waiting, NOW)).toMatchObject({ status: "expired", steps: [{ status: "expired" }] });
		expect(expireIfStale({ ...waiting, approvalRequestedAt: new Date(NOW.getTime() - 3_600_000) }, NOW)).toBeNull();
	});
});
