import prisma from "@/lib/prisma";
import { read } from "@/lib/infrastructure/read";
import { readComputeCosts } from "@/lib/platform/compute-cost/read";
import { buildRequestTotalsQuery } from "@/lib/platform/compute-cost/sql";
import { consoleLog } from "@/utils/log";
import { RUNTIME_WINDOW_MS, buildLocationQuery, indexLocations, runtimeOf, type LocationRow, type PatternRuntime } from "./patterns-runtime";

// SHIELD: code cost — costly code patterns the `shield360 scan` cost rules
// found (findings of kind "cost": N+1 queries, calls in loops, SELECT *,
// unbounded reads, tight polling, whole bodies in the logs), for Costs → Cost
// of code. Each target keeps only its newest scan's findings, so these are the
// current ones. Each is ranked by what its code cost at runtime over the last
// seven days (patterns-runtime.ts); findings never seen running follow,
// ordered by how much a match usually costs.

export type CostPattern = {
	fingerprint: string;
	app: string;
	ruleId: string;
	title: string;
	severity: string;
	file: string;
	line: number | null;
	target: string;
	commit: string | null;
	scannedAt: string;
	/** What the code cost at runtime; null when no span matched it. */
	runtime: PatternRuntime | null;
};

export type CostPatternReport = {
	findings: CostPattern[];
	/** Findings per rule, largest first. */
	byRule: { ruleId: string; title: string; count: number }[];
	truncated: boolean;
	/** No scan has reached this project yet. */
	noScans: boolean;
	/** The runtime totals over the matched findings, and the window they cover. */
	runtime: { matched: number; cost: number; monthly: number; since: string; until: string; unavailable: boolean };
};

type Row = Record<string, unknown>;
const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};

/** The spans with a call site, and each app's compute cost per second of request time, over the last seven days. */
async function readRuntime(databaseConfigId: string, now: Date) {
	const window = { since: new Date(now.getTime() - RUNTIME_WINDOW_MS), until: now };
	const [locations, compute, totals] = await Promise.all([
		read(databaseConfigId, buildLocationQuery(window)),
		readComputeCosts(databaseConfigId, { start: window.since, end: window.until }).catch(() => null),
		read(databaseConfigId, buildRequestTotalsQuery(window)).catch(() => [] as Row[]),
	]);
	const rows: LocationRow[] = locations.map((r) => ({ app: String(r.app ?? ""), file: String(r.file ?? ""), line: num(r.line), calls: num(r.calls), durationNs: num(r.durationNs), aiCost: num(r.aiCost) }));
	const seconds = new Map(totals.map((t) => [String(t.app ?? ""), num(t.durationNs) / 1e9]));
	const perSecond = new Map<string, number>();
	for (const app of compute?.apps ?? []) {
		const s = seconds.get(app.app);
		if (s && s > 0 && app.cost > 0) perSecond.set(app.app, app.cost / s);
	}
	return { window, index: indexLocations(rows), perSecond, hours: RUNTIME_WINDOW_MS / 3_600_000 };
}

export const MAX_COST_PATTERNS = 2000;
const ORDER = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"];

export async function readCostPatterns(databaseConfigId: string, now = new Date()): Promise<CostPatternReport> {
	const [rows, scans] = await Promise.all([
		prisma.codeScanFinding.findMany({
			where: { databaseConfigId, kind: "cost" },
			select: { fingerprint: true, app: true, ruleId: true, title: true, severity: true, file: true, line: true, scan: { select: { targetName: true, commit: true, createdAt: true } } },
			orderBy: [{ app: "asc" }, { file: "asc" }, { line: "asc" }],
			take: MAX_COST_PATTERNS + 1,
		}),
		prisma.codeScan.count({ where: { databaseConfigId } }),
	]);
	const findings: CostPattern[] = rows.slice(0, MAX_COST_PATTERNS).map((r) => ({
		fingerprint: r.fingerprint,
		app: r.app,
		ruleId: r.ruleId,
		title: r.title,
		severity: r.severity,
		file: r.file ?? "",
		line: r.line,
		target: r.scan.targetName,
		commit: r.scan.commit,
		scannedAt: r.scan.createdAt.toISOString(),
		runtime: null,
	}));
	let unavailable = false;
	let since = new Date(now.getTime() - RUNTIME_WINDOW_MS);
	if (findings.length) {
		try {
			const rt = await readRuntime(databaseConfigId, now);
			since = rt.window.since;
			for (const f of findings) f.runtime = runtimeOf(f, rt.index, rt.perSecond, rt.hours);
		} catch (err) {
			// The findings still show without their runtime.
			unavailable = true;
			consoleLog(`Cost pattern runtime read failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	}
	findings.sort(
		(a, b) =>
			(b.runtime?.cost ?? -1) - (a.runtime?.cost ?? -1) ||
			(b.runtime?.calls ?? -1) - (a.runtime?.calls ?? -1) ||
			ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) ||
			a.app.localeCompare(b.app) ||
			a.file.localeCompare(b.file) ||
			(a.line ?? 0) - (b.line ?? 0)
	);
	const matched = findings.filter((f) => f.runtime);
	const runtimeCost = matched.reduce((s, f) => s + (f.runtime?.cost ?? 0), 0);
	const byRule = new Map<string, { ruleId: string; title: string; count: number }>();
	for (const f of findings) {
		const r = byRule.get(f.ruleId) ?? { ruleId: f.ruleId, title: f.title, count: 0 };
		r.count += 1;
		byRule.set(f.ruleId, r);
	}
	return {
		findings,
		byRule: Array.from(byRule.values()).sort((a, b) => b.count - a.count || a.ruleId.localeCompare(b.ruleId)),
		truncated: rows.length > MAX_COST_PATTERNS,
		noScans: scans === 0,
		runtime: {
			matched: matched.length,
			cost: Math.round(runtimeCost * 100) / 100,
			monthly: Math.round(matched.reduce((s, f) => s + (f.runtime?.monthly ?? 0), 0) * 100) / 100,
			since: since.toISOString(),
			until: now.toISOString(),
			unavailable,
		},
	};
}
