import prisma from "@/lib/prisma";
import type { CodeAiComponentInput } from "@/lib/platform/governance/inventory/assemble";

// SHIELD: code security — what scans contribute to governance.
//
//   AI inventory   each app whose latest scans list AI components (model
//                  SDKs, agent frameworks, MCP SDKs, model runtimes, vector
//                  stores) is "found in code" evidence: the target, how many
//                  AI components, and their names. A package in the code says
//                  the app depends on it, not that it calls a model, so it is
//                  never counted as use of a vendor or a model.
//   controls       the latest scan of each target: whether it is recent, how
//                  many AI components it lists, and the critical and high
//                  vulnerabilities and code findings, and committed secrets,
//                  left open past the
//                  triage window (controls/checks.ts "code.ai_bom",
//                  "code.findings_triaged").
//
// Every read is one environment's (database config) and bounded.

export const CODE_GOVERNANCE_LIMITS = { targets: 500, componentsPerTarget: 200, rows: 20_000 } as const;
/** A target whose latest scan is older than this is not current evidence. */
export const CODE_SCAN_MAX_AGE_DAYS = 30;
/** Critical and high findings and secrets open longer than this since first seen are overdue. */
export const CODE_TRIAGE_DAYS = 30;
const DAY_MS = 86_400_000;

/** The AI components the latest scans of each target list, for targets scanned since `since`. */
export async function readCodeAiComponents(tenantId: string, since: Date): Promise<CodeAiComponentInput[]> {
	const rows = await prisma.codeScanComponent.findMany({
		where: { databaseConfigId: tenantId, aiComponent: true, scan: { createdAt: { gte: since } } },
		select: { app: true, name: true, version: true, ecosystem: true, scanId: true, scan: { select: { targetType: true, targetName: true, createdAt: true } } },
		orderBy: [{ app: "asc" }, { name: "asc" }],
		take: CODE_GOVERNANCE_LIMITS.rows,
	});
	const byTarget = new Map<string, CodeAiComponentInput & { seen: Set<string> }>();
	for (const r of rows) {
		const key = r.scanId;
		let t = byTarget.get(key);
		if (!t) {
			t = { app: r.app, targetType: r.scan.targetType, targetName: r.scan.targetName, scannedAt: r.scan.createdAt.toISOString(), components: [], count: 0, seen: new Set() };
			byTarget.set(key, t);
		}
		const id = `${r.ecosystem}:${r.name}@${r.version}`;
		if (t.seen.has(id)) continue;
		t.seen.add(id);
		t.count++;
		if (t.components.length < CODE_GOVERNANCE_LIMITS.componentsPerTarget) t.components.push(id);
	}
	return Array.from(byTarget.values()).map(({ seen: _seen, ...t }) => ({ ...t, components: [...t.components].sort() }));
}

export type CodeScanEvidence = {
	/** Targets with at least one scan. */
	targets: number;
	/** Targets whose latest scan is within CODE_SCAN_MAX_AGE_DAYS of `now`. */
	current: number;
	/** Names ("app · target") of the targets whose latest scan is older. */
	stale: string[];
	/** AI components listed by the current targets' latest scans. */
	aiComponents: number;
	/** Critical and high vulnerabilities and code findings, and secrets, in the latest scans, without a decided status. */
	openSevere: number;
	/** Of those, the ones first seen more than CODE_TRIAGE_DAYS ago. */
	overdue: number;
	triageDays: number;
	maxAgeDays: number;
};

/** The controls' view of code scanning, as of `now`. */
export async function readCodeScanEvidence(tenantId: string, now: Date): Promise<CodeScanEvidence> {
	const grouped = await prisma.codeScan.groupBy({
		by: ["app", "targetType", "targetName"],
		where: { databaseConfigId: tenantId, createdAt: { lte: now } },
		_max: { createdAt: true },
		orderBy: { _max: { createdAt: "desc" } },
		take: CODE_GOVERNANCE_LIMITS.targets,
	});
	const fresh = now.getTime() - CODE_SCAN_MAX_AGE_DAYS * DAY_MS;
	const current = grouped.filter((g) => (g._max.createdAt?.getTime() ?? 0) >= fresh);
	const stale = grouped.filter((g) => !current.includes(g)).map((g) => `${g.app} · ${g.targetName}`);
	if (!current.length) return { targets: grouped.length, current: 0, stale, aiComponents: 0, openSevere: 0, overdue: 0, triageDays: CODE_TRIAGE_DAYS, maxAgeDays: CODE_SCAN_MAX_AGE_DAYS };

	const currentScans = { databaseConfigId: tenantId, scan: { createdAt: { gte: new Date(fresh) } } };
	const severe = {
		...currentScans,
		OR: [{ kind: { in: ["vulnerability", "code"] }, severity: { in: ["CRITICAL", "HIGH"] } }, { kind: "secret" }],
	};
	const [aiComponents, decided, severeRows] = await Promise.all([
		prisma.codeScanComponent.count({ where: { ...currentScans, aiComponent: true } }),
		prisma.codeFindingStatus.findMany({ where: { databaseConfigId: tenantId, status: { in: ["fixed", "accepted_risk"] } }, select: { fingerprint: true }, take: 50_000 }),
		prisma.codeScanFinding.findMany({ where: severe, select: { fingerprint: true, firstSeenAt: true, scan: { select: { createdAt: true } } }, take: 20_000 }),
	]);
	const closed = new Set(decided.map((d) => d.fingerprint));
	const overdueBefore = now.getTime() - CODE_TRIAGE_DAYS * DAY_MS;
	const open = severeRows.filter((r) => !closed.has(r.fingerprint));
	const overdue = open.filter((r) => (r.firstSeenAt ?? r.scan.createdAt).getTime() < overdueBefore).length;
	return { targets: grouped.length, current: current.length, stale, aiComponents, openSevere: open.length, overdue, triageDays: CODE_TRIAGE_DAYS, maxAgeDays: CODE_SCAN_MAX_AGE_DAYS };
}
