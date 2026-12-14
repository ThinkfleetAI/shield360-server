import prisma from "@/lib/prisma";
import { nodeId } from "@/lib/apm/shared";
import { PROBLEM_LIMITS, type ProblemSignal } from "@/lib/problems/shared";
import { registerProblemSignalSource, type ProblemSignalSource, type ProblemTenant } from "@/lib/problems/signals";
import type { SloSnapshot } from "@/lib/slo/shared";

// SHIELD: service level objectives as problem signals — an SLO whose page
// tier is firing (fast burn) is a `slo_burn` signal on its app's node, so it
// groups with the app's alerts, anomalies and error jumps into one problem.
//
// It reads only the snapshot each SLO keeps (refreshed by its burn-rate rules
// and pages), never ClickHouse: SLOs of the tenant's own environment whose
// snapshot is from the lookback, at most maxSignalsPerSource of them.

export async function readSloBurnSignals(t: ProblemTenant, since: Date): Promise<ProblemSignal[]> {
	const rows = await prisma.serviceLevelObjective.findMany({
		where: { organisationId: t.organisationId, projectId: t.projectId, databaseConfigId: t.databaseConfigId, refreshedAt: { gte: since } },
		select: { id: true, name: true, service: true, snapshot: true, refreshedAt: true },
		orderBy: { refreshedAt: "desc" },
		take: PROBLEM_LIMITS.maxSignalsPerSource,
	});
	const signals: ProblemSignal[] = [];
	for (const r of rows) {
		const snap = r.snapshot as SloSnapshot | null;
		const page = (snap?.tiers || []).filter((tier) => tier.alert === "page" && tier.firing).sort((a, b) => (b.longBurn ?? 0) - (a.longBurn ?? 0))[0];
		if (!page || !r.service || !r.refreshedAt) continue;
		const at = r.refreshedAt.getTime();
		signals.push({
			type: "slo_burn",
			sourceId: r.id,
			node: nodeId("service", r.service),
			severity: "critical",
			title: r.name.slice(0, 160),
			// Burning over at least the short window before the reading.
			startedAt: at - page.shortMinutes * 60_000,
			lastAt: at,
			value: page.longBurn ?? undefined,
			link: `/telemetry/slos/${encodeURIComponent(r.id)}`,
		});
	}
	return signals;
}

export const sloBurnSource: ProblemSignalSource = { type: "slo_burn", read: (t, since) => readSloBurnSignals(t, since) };

registerProblemSignalSource(sloBurnSource);
