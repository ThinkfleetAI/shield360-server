/**
 * @jest-environment node
 *
 * SHIELD: SOAR playbooks — the pure engine: steps in order, conditions,
 * approvals blocking destructive steps (and whose authority they act on),
 * automatic containment only when the organisation allows it and four-eyes
 * is off, the hourly containment cap, dry runs, stop steps, expiry, and
 * which events a trigger matches.
 */

import { advanceRun, decideApproval, evaluateCondition, expireIfStale, initialState, triggerMatches, type EngineDeps, type EnginePlaybook, type EngineRun, type StepActions } from "@/lib/security/playbooks/engine";
import type { PlaybookStep, PlaybookTrigger, RunSubject } from "@/lib/security/playbooks/shared";

const playbook: EnginePlaybook = {
	id: "pb_1",
	name: "Block brute force",
	organisationId: "org_a",
	projectId: "proj_a",
	databaseConfigId: "db_a",
	enabled: true,
	containmentsPerHour: 2,
	updatedByUserId: "user_editor",
	createdByUserId: "user_editor",
};

const subject: RunSubject = { type: "response_action", id: "ra_1", kind: "response_rule.auth_failures", title: "Auth failures", severity: "critical", link: "/x", target: "203.0.113.7", responseTrigger: "auth_failures" };
const run = (over: Partial<EngineRun> = {}): EngineRun => ({ id: "run_1", subject, dryRun: false, ...over });

function deps(over: Partial<EngineDeps> = {}) {
	const calls: { type: string; actor: string | null }[] = [];
	const ok = (type: string) => async (ctx: { actorUserId: string | null }) => {
		calls.push({ type, actor: ctx.actorUserId });
		return { status: "done" as const, detail: type };
	};
	const actions = {
		enrich_geo: async (ctx: { actorUserId: string | null }) => {
			calls.push({ type: "enrich_geo", actor: ctx.actorUserId });
			return { status: "done" as const, context: { geo: { country: "RU", asn: 64500, asOrg: "Example" } } };
		},
		enrich_intel: async (ctx: { actorUserId: string | null }) => {
			calls.push({ type: "enrich_intel", actor: ctx.actorUserId });
			return { status: "done" as const, context: { intel: { matched: true, confidence: 90, sources: ["feed"], indicators: 1 } } };
		},
		investigate: ok("investigate"),
		attack_story: ok("attack_story"),
		contain_block: ok("contain_block"),
		contain_challenge: ok("contain_challenge"),
		contain_agent: ok("contain_agent"),
		revoke_agent_key: ok("revoke_agent_key"),
		notify: ok("notify"),
		ticket: ok("ticket"),
		case: ok("case"),
	} as unknown as StepActions;
	let slots = 0;
	const d: EngineDeps = {
		actions,
		fourEyes: async () => false,
		allowAutoContain: async () => false,
		mayContain: async () => true,
		takeContainmentSlot: async () => ++slots <= playbook.containmentsPerHour,
		now: () => new Date("2027-02-15T10:00:00Z"),
		...over,
	};
	return { d, calls };
}

const steps = (...list: PlaybookStep[]) => initialState(list);

describe("advanceRun", () => {
	it("runs steps in order and records timings", async () => {
		const { d, calls } = deps();
		const out = await advanceRun(run(), playbook, steps({ id: "s1", type: "enrich_geo" }, { id: "s2", type: "notify", channelId: "ch_1" }, { id: "s3", type: "case" }), d);
		expect(out.status).toBe("succeeded");
		expect(calls.map((c) => c.type)).toEqual(["enrich_geo", "notify", "case"]);
		expect(out.steps.every((s) => s.status === "done" && typeof s.durationMs === "number" && s.startedAt && s.finishedAt)).toBe(true);
		expect(out.context.geo?.country).toBe("RU");
	});

	it("skips a step whose condition is false, using what earlier steps found", async () => {
		const { d, calls } = deps();
		const out = await advanceRun(
			run(),
			playbook,
			steps(
				{ id: "s1", type: "enrich_geo" },
				{ id: "s2", type: "notify", channelId: "ch", condition: { field: "country", op: "in", value: ["US"] } },
				{ id: "s3", type: "ticket", channelId: "ch", condition: { field: "country", op: "not_in", value: ["US"] } }
			),
			d
		);
		expect(out.steps[1]).toMatchObject({ status: "skipped", reason: "condition_false" });
		expect(calls.map((c) => c.type)).toEqual(["enrich_geo", "ticket"]);
	});

	it("an unknown value makes a condition false, never true", () => {
		expect(evaluateCondition({ field: "country", op: "not_in", value: ["US"] }, subject, {})).toBe(false);
		expect(evaluateCondition({ field: "intel_matched", op: "eq", value: false }, subject, {})).toBe(false);
		expect(evaluateCondition({ field: "severity", op: "gte", value: "warning" }, subject, {})).toBe(true);
		expect(evaluateCondition({ field: "kind", op: "in", value: ["response_rule.*"] }, subject, {})).toBe(true);
		expect(evaluateCondition({ field: "risk_score", op: "gte", value: 50 }, subject, { riskScore: 49 })).toBe(false);
	});

	it("an approval step blocks the destructive step after it until a person approves, which then acts as the approver", async () => {
		const { d, calls } = deps();
		const start = steps({ id: "s1", type: "enrich_intel" }, { id: "s2", type: "approval" }, { id: "s3", type: "contain_block", ttlMinutes: 60 });
		const waiting = await advanceRun(run(), playbook, start, d);
		expect(waiting.status).toBe("waiting_approval");
		expect(waiting.stepIndex).toBe(1);
		expect(calls.map((c) => c.type)).toEqual(["enrich_intel"]);

		const approved = decideApproval(waiting, "approve", { userId: "user_approver", email: "a@example.com" }, "ok", new Date("2027-02-15T10:05:00Z"));
		expect(approved?.status).toBe("queued");
		const done = await advanceRun(run(), playbook, approved!, d);
		expect(done.status).toBe("succeeded");
		expect(calls[1]).toEqual({ type: "contain_block", actor: "user_approver" });
		expect(done.steps[1]).toMatchObject({ status: "approved", decidedByUserId: "user_approver", decidedByEmail: "a@example.com", comment: "ok" });
		expect(done.steps[1].durationMs).toBe(5 * 60_000);
	});

	it("a denial ends the run and skips the destructive step", async () => {
		const { d, calls } = deps();
		const waiting = await advanceRun(run(), playbook, steps({ id: "s1", type: "approval" }, { id: "s2", type: "contain_block" }), d);
		const denied = decideApproval(waiting, "deny", { userId: "user_approver" }, "", new Date());
		expect(denied?.status).toBe("denied");
		expect(denied?.steps[1]).toMatchObject({ status: "skipped", reason: "denied" });
		expect(calls).toHaveLength(0);
		expect(decideApproval(denied!, "approve", { userId: "x" }, "", new Date())).toBeNull();
	});

	it("never runs a destructive step without approval unless it is automatic, the organisation allows it and four-eyes is off", async () => {
		const plain = deps();
		const refused = await advanceRun(run(), playbook, steps({ id: "s1", type: "contain_block" }), plain.d);
		expect(refused.status).toBe("failed");
		expect(refused.steps[0].reason).toBe("approval_required");
		expect(plain.calls).toHaveLength(0);

		const autoButOff = deps();
		expect((await advanceRun(run(), playbook, steps({ id: "s1", type: "contain_block", auto: true }), autoButOff.d)).steps[0].reason).toBe("approval_required");

		const fourEyes = deps({ allowAutoContain: async () => true, fourEyes: async () => true });
		expect((await advanceRun(run(), playbook, steps({ id: "s1", type: "contain_block", auto: true }), fourEyes.d)).steps[0].reason).toBe("approval_required");

		const allowed = deps({ allowAutoContain: async () => true });
		const out = await advanceRun(run(), playbook, steps({ id: "s1", type: "contain_block", auto: true }), allowed.d);
		expect(out.status).toBe("succeeded");
		expect(allowed.calls[0]).toEqual({ type: "contain_block", actor: "user_editor" });
	});

	it("an approval skipped by its condition approves nothing", async () => {
		const { d, calls } = deps();
		const out = await advanceRun(run(), playbook, steps({ id: "s1", type: "approval", condition: { field: "severity", op: "eq", value: "info" } }, { id: "s2", type: "contain_block" }), d);
		expect(out.status).toBe("failed");
		expect(out.steps[1].reason).toBe("approval_required");
		expect(calls).toHaveLength(0);
	});

	it("fails when the approver can no longer take the action by hand", async () => {
		const { d } = deps({ mayContain: async () => false });
		const waiting = await advanceRun(run(), playbook, steps({ id: "s1", type: "approval" }, { id: "s2", type: "contain_agent" }), d);
		const out = await advanceRun(run(), playbook, decideApproval(waiting, "approve", { userId: "user_x" }, "", new Date())!, d);
		expect(out.status).toBe("failed");
		expect(out.steps[1].reason).toBe("authority_lapsed");
	});

	it("skips containments past the playbook's hourly cap", async () => {
		const { d, calls } = deps({ allowAutoContain: async () => true });
		const out = await advanceRun(run(), playbook, steps({ id: "s1", type: "contain_block", auto: true }, { id: "s2", type: "contain_challenge", auto: true }, { id: "s3", type: "contain_agent", auto: true }), d);
		expect(out.status).toBe("succeeded");
		expect(out.steps[2]).toMatchObject({ status: "skipped", reason: "rate_capped" });
		expect(calls.map((c) => c.type)).toEqual(["contain_block", "contain_challenge"]);
	});

	it("a dry run reads (enrichment) but acts on nothing and never waits", async () => {
		const { d, calls } = deps();
		const out = await advanceRun(
			run({ dryRun: true }),
			playbook,
			steps({ id: "s1", type: "enrich_intel" }, { id: "s2", type: "approval" }, { id: "s3", type: "contain_block" }, { id: "s4", type: "notify", channelId: "c", condition: { field: "intel_matched", op: "eq", value: true } }, { id: "s5", type: "contain_agent" }),
			d
		);
		expect(out.status).toBe("succeeded");
		expect(calls.map((c) => c.type)).toEqual(["enrich_intel"]);
		expect(out.steps.map((s) => s.status)).toEqual(["done", "dry_run", "dry_run", "dry_run", "dry_run"]);
		expect(out.steps[1].reason).toBe("approval_required");
		// An approval before it would have covered it; without one, the record says it needs one.
		expect(out.steps[4].reason).toBeUndefined();
	});

	it("a stop step whose condition is true ends the run", async () => {
		const { d, calls } = deps();
		const out = await advanceRun(run(), playbook, steps({ id: "s1", type: "enrich_intel" }, { id: "s2", type: "stop", condition: { field: "intel_matched", op: "eq", value: true } }, { id: "s3", type: "notify", channelId: "c" }), d);
		expect(out.status).toBe("succeeded");
		expect(out.steps[1].status).toBe("stopped");
		expect(out.steps[2]).toMatchObject({ status: "skipped", reason: "stopped" });
		expect(calls.map((c) => c.type)).toEqual(["enrich_intel"]);
	});

	it("a failed step stops the run; a throwing step is a failure", async () => {
		const { d } = deps();
		(d.actions as unknown as Record<string, unknown>).notify = async () => {
			throw new Error("boom");
		};
		const out = await advanceRun(run(), playbook, steps({ id: "s1", type: "notify", channelId: "c" }, { id: "s2", type: "case" }), d);
		expect(out.status).toBe("failed");
		expect(out.steps[0]).toMatchObject({ status: "failed", reason: "error" });
		expect(out.steps[1].status).toBe("pending");
	});

	it("a disabled playbook cancels its pending steps", async () => {
		const { d, calls } = deps();
		const out = await advanceRun(run(), { ...playbook, enabled: false }, steps({ id: "s1", type: "notify", channelId: "c" }), d);
		expect(out.status).toBe("cancelled");
		expect(out.steps[0].reason).toBe("playbook_disabled");
		expect(calls).toHaveLength(0);
	});

	it("expires an approval left for more than a day", async () => {
		const { d } = deps();
		const waiting = await advanceRun(run(), playbook, steps({ id: "s1", type: "approval" }, { id: "s2", type: "contain_block" }), d);
		expect(expireIfStale(waiting, new Date("2027-02-16T09:00:00Z"))).toBeNull();
		const expired = expireIfStale(waiting, new Date("2027-02-16T10:00:01Z"));
		expect(expired?.status).toBe("expired");
		expect(expired?.steps.map((s) => s.status)).toEqual(["expired", "skipped"]);
	});
});

describe("triggerMatches", () => {
	const base: PlaybookTrigger = { type: "detection", minSeverity: "warning", kinds: [], responseTriggers: [], minConfidence: 0, entityTypes: [], threshold: 70 };
	const ev = (type: PlaybookTrigger["type"], s: Partial<RunSubject>, previousScore?: number) => ({ type, key: "k", subject: { ...subject, ...s }, previousScore });

	it("matches by type, severity and kind pattern", () => {
		expect(triggerMatches(base, ev("detection", { kind: "rasp.attack", severity: "critical" }))).toBe(true);
		expect(triggerMatches(base, ev("detection", { kind: "rasp.attack", severity: "info" }))).toBe(false);
		expect(triggerMatches({ ...base, kinds: ["guard.*"] }, ev("detection", { kind: "rasp.attack" }))).toBe(false);
		expect(triggerMatches(base, ev("case_opened", {}))).toBe(false);
	});

	it("narrows response rules by their trigger", () => {
		const t = { ...base, type: "response_rule" as const, responseTriggers: ["auth_failures"] };
		expect(triggerMatches(t, ev("response_rule", { responseTrigger: "auth_failures" }))).toBe(true);
		expect(triggerMatches(t, ev("response_rule", { responseTrigger: "path_scan" }))).toBe(false);
	});

	it("needs the indicator's confidence for threat-intel matches", () => {
		const t = { ...base, type: "ioc_match" as const, minSeverity: "info" as const, minConfidence: 80 };
		expect(triggerMatches(t, ev("ioc_match", { confidence: 85 }))).toBe(true);
		expect(triggerMatches(t, ev("ioc_match", { confidence: 60 }))).toBe(false);
	});

	it("fires on a risk score only when it crosses the threshold upwards", () => {
		const t = { ...base, type: "risk_threshold" as const, threshold: 70, entityTypes: ["client_network" as const] };
		const entity = { type: "client_network" as const, key: "203.0.113.0/24", label: "203.0.113.0/24", score: 75 };
		expect(triggerMatches(t, ev("risk_threshold", { entity }, 60))).toBe(true);
		expect(triggerMatches(t, ev("risk_threshold", { entity }, 72))).toBe(false);
		expect(triggerMatches(t, ev("risk_threshold", { entity: { ...entity, type: "agent" } }, 0))).toBe(false);
	});
});
