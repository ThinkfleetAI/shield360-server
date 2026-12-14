/**
 * @jest-environment node
 *
 * SHIELD: SOAR playbooks — queueing runs: one per playbook and trigger
 * (idempotent), at most maxRunsPerHour, never from a playbook's own step,
 * and only playbooks of the event's environment whose trigger matches.
 */

import { enqueuePlaybookRuns, type EnqueueDeps, type EnqueuePlaybook, type NewRun, type PlaybookEvent } from "@/lib/security/playbooks/enqueue";

const pb = (over: Partial<EnqueuePlaybook> = {}): EnqueuePlaybook => ({
	id: "pb_1",
	organisationId: "org_a",
	projectId: "proj_a",
	databaseConfigId: "db_a",
	dryRun: false,
	maxRunsPerHour: 2,
	trigger: { type: "detection", minSeverity: "warning", kinds: [], responseTriggers: [], minConfidence: 0, entityTypes: [], threshold: 70 },
	steps: [{ id: "s1", type: "enrich_intel" }],
	...over,
});

const event = (key: string, over: Partial<PlaybookEvent> = {}): PlaybookEvent => ({
	organisationId: "org_a",
	projectId: "proj_a",
	databaseConfigId: "db_a",
	type: "detection",
	key,
	subject: { type: "alert", id: key, kind: "rasp.attack", title: "Attack", severity: "critical", link: "/x" },
	...over,
});

function fakeDeps(playbooks: EnqueuePlaybook[]) {
	const runs: NewRun[] = [];
	const suppressed: string[] = [];
	const deps: EnqueueDeps = {
		playbooks: async () => playbooks,
		runsSince: async (id) => runs.filter((r) => r.playbookId === id).length,
		createRun: async (run) => {
			if (runs.some((r) => r.playbookId === run.playbookId && r.triggerKey === run.triggerKey)) return false;
			runs.push(run);
			return true;
		},
		suppressed: async (id) => void suppressed.push(id),
	};
	return { deps, runs, suppressed };
}

const now = new Date("2027-02-15T10:00:00Z");

describe("enqueuePlaybookRuns", () => {
	it("queues one run per playbook and trigger key", async () => {
		const { deps, runs } = fakeDeps([pb()]);
		expect((await enqueuePlaybookRuns(event("alert:1"), null, deps, now)).queued).toBe(1);
		expect((await enqueuePlaybookRuns(event("alert:1"), null, deps, now)).duplicate).toBe(1);
		expect(runs).toHaveLength(1);
		expect(runs[0]).toMatchObject({ triggerKey: "alert:1", triggerType: "detection", dryRun: false });
	});

	it("stops at the hourly cap and counts what it dropped", async () => {
		const { deps, runs, suppressed } = fakeDeps([pb()]);
		for (const k of ["a", "b", "c"]) await enqueuePlaybookRuns(event(k), null, deps, now);
		expect(runs).toHaveLength(2);
		expect(suppressed).toEqual(["pb_1"]);
	});

	it("starts nothing from a playbook's own step", async () => {
		const { deps, runs } = fakeDeps([pb()]);
		const s = await enqueuePlaybookRuns(event("case:1"), { playbookId: "pb_other", runId: "r" }, deps, now);
		expect(s).toMatchObject({ matched: 1, loop: 1, queued: 0 });
		expect(runs).toHaveLength(0);
	});

	it("ignores another environment's playbooks and triggers that do not match", async () => {
		const { deps, runs } = fakeDeps([pb({ id: "pb_b", databaseConfigId: "db_b" }), pb({ id: "pb_case", trigger: { ...pb().trigger, type: "case_opened" } })]);
		await enqueuePlaybookRuns(event("alert:9"), null, deps, now);
		expect(runs).toHaveLength(0);
	});
});
