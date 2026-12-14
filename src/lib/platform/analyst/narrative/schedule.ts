import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { writeBriefing, type BriefingOutcome } from "./write";
import { briefingWeek, type BriefingWeek } from "./week";

// When the weekly briefings are written: on the analyst checks' own hourly
// tick (checks/schedule.ts calls runDueNarratives after the day's scans), for
// each environment whose current week — Monday 08:00 in its organisation's
// zone — has no briefing yet. A few per tick, one at a time, each on its own
// lease on the environment's scan row, so a slow or failing environment holds
// up no other and two ticks never write the same one twice. "Run now"
// rewrites the current week's briefing, at most once every ten minutes.

export const NARRATIVES_PER_TICK = 10;
export const NARRATIVE_LEASE_MS = 10 * 60_000;
export const NARRATIVE_MANUAL_COOLDOWN_MS = 10 * 60_000;
const MAX_CONFIGS = 5_000;

export type NarrativeTarget = { organisationId: string; projectId: string; databaseConfigId: string };

export type NarrativeRun = { ok: true; week: BriefingWeek; outcome: BriefingOutcome } | { ok: false; reason: "busy" | "error" };

async function organisationZone(organisationId: string): Promise<string | null> {
	const org = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { timezone: true } });
	return org?.timezone ?? null;
}

/** Claims the environment's briefing lease. False while another write of it holds one. */
async function claim(target: NarrativeTarget, now: Date): Promise<boolean> {
	await prisma.analystCheckScan.upsert({
		where: { databaseConfigId: target.databaseConfigId },
		create: { databaseConfigId: target.databaseConfigId, organisationId: target.organisationId },
		update: {},
	});
	const { count } = await prisma.analystCheckScan.updateMany({
		where: { databaseConfigId: target.databaseConfigId, OR: [{ narrativeLockedUntil: null }, { narrativeLockedUntil: { lt: now } }] },
		data: { narrativeLockedUntil: new Date(now.getTime() + NARRATIVE_LEASE_MS), narrativeStartedAt: now },
	});
	return count > 0;
}

/** Writes the environment's briefing for the week due at `now`. Never throws. */
export async function runNarrative(target: NarrativeTarget, options: { now?: Date; zone?: string | null } = {}): Promise<NarrativeRun> {
	const now = options.now ?? new Date();
	let week: BriefingWeek | null = null;
	let claimed = false;
	try {
		const zone = options.zone !== undefined ? options.zone : await organisationZone(target.organisationId);
		week = briefingWeek(now, zone);
		claimed = await claim(target, now);
		if (!claimed) return { ok: false, reason: "busy" };
		const outcome = await writeBriefing(target, week, now);
		return { ok: true, week, outcome };
	} catch (err) {
		consoleLog(`AI analyst briefing failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		return { ok: false, reason: "error" };
	} finally {
		if (claimed) {
			await prisma.analystCheckScan
				.updateMany({
					where: { databaseConfigId: target.databaseConfigId },
					// The week is marked done even when writing failed: the next tick would fail the same way, and Run now is there.
					data: { narrativeLockedUntil: null, ...(week ? { narrativeWeek: week.key } : {}) },
				})
				.catch(() => undefined);
		}
	}
}

/** When "Run now" may next be used for the briefing, or null when it may now. */
export function nextNarrativeRun(lastStartedAt: Date | null | undefined, now: Date): Date | null {
	if (!lastStartedAt) return null;
	const next = lastStartedAt.getTime() + NARRATIVE_MANUAL_COOLDOWN_MS;
	return next > now.getTime() ? new Date(next) : null;
}

export type NarrativeScheduleSummary = { due: number; written: number; busy: number; failed: number };

export async function runDueNarratives({ now = new Date(), limit = NARRATIVES_PER_TICK }: { now?: Date; limit?: number } = {}): Promise<NarrativeScheduleSummary> {
	const summary: NarrativeScheduleSummary = { due: 0, written: 0, busy: 0, failed: 0 };
	const [configs, scans] = await Promise.all([
		prisma.databaseConfig.findMany({
			where: { projectId: { not: null } },
			select: { id: true, projectId: true, project: { select: { organisationId: true } } },
			orderBy: { id: "asc" },
			take: MAX_CONFIGS,
		}),
		prisma.analystCheckScan.findMany({ select: { databaseConfigId: true, narrativeWeek: true, narrativeLockedUntil: true }, take: MAX_CONFIGS }),
	]);
	const scanOf = new Map(scans.map((s) => [s.databaseConfigId, s]));
	const orgIds = Array.from(new Set(configs.map((c) => c.project?.organisationId).filter((id): id is string => !!id)));
	const orgs = orgIds.length ? await prisma.organisation.findMany({ where: { id: { in: orgIds } }, select: { id: true, timezone: true } }) : [];
	const zoneOf = new Map(orgs.map((o) => [o.id, o.timezone ?? null]));
	// SHIELD: AI analyst on demand — the weekly briefing writes itself only where automatic runs are on.
	const automatic = new Set(
		orgIds.length ? (await prisma.analystSettings.findMany({ where: { organisationId: { in: orgIds }, autoRun: true, enabled: true }, select: { organisationId: true } })).map((s) => s.organisationId) : []
	);

	const due = configs
		.filter((c) => c.projectId && c.project?.organisationId && automatic.has(c.project.organisationId))
		.filter((c) => {
			const scan = scanOf.get(c.id);
			if (scan?.narrativeLockedUntil && scan.narrativeLockedUntil.getTime() > now.getTime()) return false;
			return scan?.narrativeWeek !== briefingWeek(now, zoneOf.get(c.project!.organisationId)).key;
		});
	summary.due = due.length;

	for (const config of due.slice(0, limit)) {
		const organisationId = config.project!.organisationId;
		const result = await runNarrative({ organisationId, projectId: config.projectId!, databaseConfigId: config.id }, { now, zone: zoneOf.get(organisationId) ?? null });
		if (result.ok) summary.written += 1;
		else if (result.reason === "busy") summary.busy += 1;
		else summary.failed += 1;
	}
	return summary;
}
