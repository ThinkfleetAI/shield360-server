import { triggerMatches, type TriggerEvent } from "./engine";
import type { PlaybookOrigin } from "./context";
import type { PlaybookStep, PlaybookTrigger, RunSubject } from "./shared";

// SHIELD: SOAR playbooks — turning an event into runs. For every enabled
// playbook of the event's environment whose trigger matches, one run is
// queued, unless:
//
//   loop       the event was raised by a playbook's own step: it starts
//              nothing (a case a playbook opened never runs a playbook)
//   capped     the playbook already started maxRunsPerHour runs in the last
//              hour; counted on the playbook (suppressedRuns)
//   duplicate  a run for this playbook and event key exists: the unique key
//              refuses the second, so a retried or re-raised trigger never
//              runs a playbook twice (idempotent per trigger)
//
// Queueing is all that happens here; runs are worked out of band.

const HOUR_MS = 3_600_000;

export type EnqueuePlaybook = {
	id: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	dryRun: boolean;
	maxRunsPerHour: number;
	trigger: PlaybookTrigger;
	steps: PlaybookStep[];
};

export type NewRun = {
	playbookId: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	triggerKey: string;
	triggerType: TriggerEvent["type"];
	subject: RunSubject;
	dryRun: boolean;
	steps: PlaybookStep[];
};

export type EnqueueDeps = {
	playbooks(databaseConfigId: string): Promise<EnqueuePlaybook[]>;
	runsSince(playbookId: string, since: Date): Promise<number>;
	/** False when a run with this playbook and key already exists. */
	createRun(run: NewRun): Promise<boolean>;
	suppressed(playbookId: string, now: Date): Promise<void>;
};

export type EnqueueSummary = { matched: number; queued: number; duplicate: number; capped: number; loop: number };

export type PlaybookEvent = TriggerEvent & { organisationId: string; projectId: string; databaseConfigId: string };

export async function enqueuePlaybookRuns(ev: PlaybookEvent, origin: PlaybookOrigin | null, deps: EnqueueDeps, now: Date): Promise<EnqueueSummary> {
	const summary: EnqueueSummary = { matched: 0, queued: 0, duplicate: 0, capped: 0, loop: 0 };
	const playbooks = await deps.playbooks(ev.databaseConfigId);
	for (const pb of playbooks) {
		if (pb.organisationId !== ev.organisationId || pb.projectId !== ev.projectId || pb.databaseConfigId !== ev.databaseConfigId) continue;
		if (!triggerMatches(pb.trigger, ev)) continue;
		summary.matched++;
		if (origin) {
			summary.loop++;
			continue;
		}
		if ((await deps.runsSince(pb.id, new Date(now.getTime() - HOUR_MS))) >= pb.maxRunsPerHour) {
			summary.capped++;
			await deps.suppressed(pb.id, now);
			continue;
		}
		const created = await deps.createRun({
			playbookId: pb.id,
			organisationId: pb.organisationId,
			projectId: pb.projectId,
			databaseConfigId: pb.databaseConfigId,
			triggerKey: ev.key.slice(0, 200),
			triggerType: ev.type,
			subject: ev.subject,
			dryRun: pb.dryRun,
			steps: pb.steps,
		});
		if (created) summary.queued++;
		else summary.duplicate++;
	}
	return summary;
}
