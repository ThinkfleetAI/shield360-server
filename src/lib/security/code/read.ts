import type { CodeScanRuntime } from "@/lib/security/code/scan-input";
import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { priorityOf, readExposure, UNKNOWN_EXPOSURE } from "./exposure";
import {
	CODE_FINDING_FINGERPRINT,
	CODE_FINDING_KINDS,
	CODE_FINDING_NOTE_MAX,
	CODE_SEVERITY_ORDER,
	isCodeFindingStatus,
	type CodeComponentList,
	type CodeFindingDetail,
	type CodeFindingKindView,
	type CodeFindingList,
	type CodeFindingStatusValue,
	type CodeFindingView,
	type CodeScanHistory,
	type CodeScanSummary,
	type CodeSeverityView,
} from "./types";

// SHIELD: code security — what the Code page reads.
//
// Every read is scoped to one database config (the caller's current
// environment, from codeSecurityScope), never an id from the request. The
// findings and components are those of each target's latest scan (scans.ts
// keeps no others); the scan summaries are the history. Filters are checked
// against fixed lists or shapes and bound as Prisma values. A secret is its
// rule, file and line: there is no value to return.

export const CODE_FINDING_LIMIT = 1000;
export const CODE_COMPONENT_LIMIT = 2000;
export const CODE_SCAN_LIST_LIMIT = 200;
export const CODE_TARGET_LIMIT = 500;

/** App names as scan-input.ts accepts them. */
const APP = /^[A-Za-z0-9][A-Za-z0-9 ._:/@-]{0,127}$/;
/** Target types as scanners write them (filesystem, image, and the ones added since): a word. */
const TARGET_TYPE = /^[a-z][a-z0-9_-]{0,19}$/;
const SCAN_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type CodeFindingFilters = {
	app?: string;
	targetType?: string;
	kind?: CodeFindingKindView;
	severity?: CodeSeverityView;
	status?: CodeFindingStatusValue;
	aiOnly?: boolean;
	fixAvailable?: boolean;
	scanId?: string;
};

export type ParsedFilters<T> = { ok: true; filters: T } | { ok: false; field: string };

const param = (p: URLSearchParams, name: string) => (p.get(name) || "").trim();
const flag = (p: URLSearchParams, name: string) => ["1", "true"].includes(param(p, name));

/** The list's filters from the query string, or the first that is not valid. */
export function parseFindingFilters(p: URLSearchParams): ParsedFilters<CodeFindingFilters> {
	const filters: CodeFindingFilters = {};
	const app = param(p, "app");
	if (app) {
		if (!APP.test(app)) return { ok: false, field: "app" };
		filters.app = app;
	}
	const targetType = param(p, "targetType");
	if (targetType) {
		if (!TARGET_TYPE.test(targetType)) return { ok: false, field: "targetType" };
		filters.targetType = targetType;
	}
	const kind = param(p, "kind");
	if (kind) {
		if (!(CODE_FINDING_KINDS as readonly string[]).includes(kind)) return { ok: false, field: "kind" };
		filters.kind = kind as CodeFindingKindView;
	}
	const severity = param(p, "severity").toUpperCase();
	if (severity) {
		if (!(CODE_SEVERITY_ORDER as readonly string[]).includes(severity)) return { ok: false, field: "severity" };
		filters.severity = severity as CodeSeverityView;
	}
	const status = param(p, "status");
	if (status) {
		if (!isCodeFindingStatus(status)) return { ok: false, field: "status" };
		filters.status = status;
	}
	const scanId = param(p, "scan");
	if (scanId) {
		if (!SCAN_ID.test(scanId)) return { ok: false, field: "scan" };
		filters.scanId = scanId;
	}
	if (flag(p, "ai")) filters.aiOnly = true;
	if (flag(p, "fix")) filters.fixAvailable = true;
	return { ok: true, filters };
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const severityOf = (s: string): CodeSeverityView => ((CODE_SEVERITY_ORDER as readonly string[]).includes(s) ? (s as CodeSeverityView) : "UNKNOWN");
const kindOf = (k: string): CodeFindingKindView => ((CODE_FINDING_KINDS as readonly string[]).includes(k) ? (k as CodeFindingKindView) : "vulnerability");

const FINDING_SELECT = {
	fingerprint: true,
	kind: true,
	app: true,
	ruleId: true,
	aliases: true,
	title: true,
	severity: true,
	cvss: true,
	cwe: true,
	packageName: true,
	packageVersion: true,
	fixedVersion: true,
	ecosystem: true,
	purl: true,
	file: true,
	line: true,
	resolution: true,
	aiComponent: true,
	publishedAt: true,
	firstSeenAt: true,
	scanId: true,
	scan: { select: { targetType: true, targetName: true, createdAt: true } },
} satisfies Prisma.CodeScanFindingSelect;

type FindingRow = Prisma.CodeScanFindingGetPayload<{ select: typeof FINDING_SELECT }>;
type StatusRow = { fingerprint: string; status: string; note: string | null; updatedAt: Date };

function toView(r: FindingRow, status: StatusRow | undefined, exposure = UNKNOWN_EXPOSURE): CodeFindingView {
	const severity = severityOf(r.severity);
	const kind = kindOf(r.kind);
	return {
		fingerprint: r.fingerprint,
		kind,
		app: r.app,
		targetType: r.scan.targetType,
		targetName: r.scan.targetName,
		ruleId: r.ruleId,
		aliases: r.aliases,
		title: r.title,
		severity,
		cvss: r.cvss,
		cwe: r.cwe,
		packageName: r.packageName,
		packageVersion: r.packageVersion,
		fixedVersion: r.fixedVersion,
		ecosystem: r.ecosystem,
		purl: r.purl,
		file: r.file,
		line: r.line,
		resolution: r.resolution,
		aiComponent: r.aiComponent,
		publishedAt: iso(r.publishedAt),
		// Rows stored before first sightings were kept were first seen by their scan at the latest.
		firstSeen: iso(r.firstSeenAt ?? r.scan.createdAt),
		scanId: r.scanId,
		scannedAt: r.scan.createdAt.toISOString(),
		status: status && isCodeFindingStatus(status.status) ? status.status : "open",
		note: status?.note || "",
		statusUpdatedAt: iso(status?.updatedAt),
		priority: priorityOf({ kind, severity, aiComponent: r.aiComponent, fixedVersion: r.fixedVersion }, exposure),
	};
}

/** The Prisma filter for a finding list. A status filter is a list of fingerprints the statuses table resolves first. */
export function findingWhere(tenantId: string, f: CodeFindingFilters, decided: { in?: string[]; notIn?: string[] } | null): Prisma.CodeScanFindingWhereInput {
	const where: Prisma.CodeScanFindingWhereInput = { databaseConfigId: tenantId };
	if (f.app) where.app = f.app;
	// SHIELD: code cost — cost findings belong to Costs → Cost of code, not this list.
	where.kind = f.kind ? f.kind : { not: "cost" };
	if (f.severity) where.severity = f.severity;
	if (f.aiOnly) where.aiComponent = true;
	if (f.fixAvailable) where.fixedVersion = { not: null };
	if (f.scanId) where.scanId = f.scanId;
	if (f.targetType) where.scan = { targetType: f.targetType };
	if (decided?.in) where.fingerprint = { in: decided.in };
	if (decided?.notIn?.length) where.fingerprint = { notIn: decided.notIn };
	return where;
}

async function statusesFor(tenantId: string, fingerprints: string[]): Promise<Map<string, StatusRow>> {
	if (!fingerprints.length) return new Map();
	const rows = await prisma.codeFindingStatus.findMany({
		where: { databaseConfigId: tenantId, fingerprint: { in: Array.from(new Set(fingerprints)) } },
		select: { fingerprint: true, status: true, note: true, updatedAt: true },
	});
	return new Map(rows.map((r) => [r.fingerprint, r]));
}

/** Status filter → the fingerprints to include (fixed, accepted risk) or leave out (open: everything not decided otherwise). */
async function statusConstraint(tenantId: string, status: CodeFindingStatusValue | undefined) {
	if (!status) return null;
	if (status === "open") {
		const decided = await prisma.codeFindingStatus.findMany({ where: { databaseConfigId: tenantId, status: { not: "open" } }, select: { fingerprint: true }, take: 50_000 });
		return { notIn: decided.map((d) => d.fingerprint) };
	}
	const rows = await prisma.codeFindingStatus.findMany({ where: { databaseConfigId: tenantId, status }, select: { fingerprint: true }, take: 50_000 });
	return { in: rows.map((d) => d.fingerprint) };
}

const statusRank = (s: CodeFindingStatusValue) => (s === "open" ? 0 : s === "accepted_risk" ? 1 : 2);

/** Open first, then highest priority score, then severity, then newest. */
export function sortFindings(list: CodeFindingView[]): CodeFindingView[] {
	return [...list].sort(
		(a, b) =>
			statusRank(a.status) - statusRank(b.status) ||
			b.priority.score - a.priority.score ||
			CODE_SEVERITY_ORDER.indexOf(a.severity) - CODE_SEVERITY_ORDER.indexOf(b.severity) ||
			(b.cvss ?? -1) - (a.cvss ?? -1) ||
			a.app.localeCompare(b.app) ||
			a.fingerprint.localeCompare(b.fingerprint)
	);
}

/** The environment's findings, worst severity first up to the limit, each with its status and priority. */
export async function listCodeFindings(tenantId: string, filters: CodeFindingFilters, now = new Date()): Promise<Omit<CodeFindingList, "canManage">> {
	const decided = await statusConstraint(tenantId, filters.status);
	const where = findingWhere(tenantId, filters, decided);
	// Severity is text, so the list is read one severity at a time, worst first, until the limit is reached.
	const rows: FindingRow[] = [];
	let truncated = false;
	const severities = filters.severity ? [filters.severity] : CODE_SEVERITY_ORDER;
	for (const severity of severities) {
		const room = CODE_FINDING_LIMIT - rows.length;
		if (room <= 0) {
			truncated = (await prisma.codeScanFinding.count({ where: { ...where, severity } })) > 0 || truncated;
			if (truncated) break;
			continue;
		}
		const batch = await prisma.codeScanFinding.findMany({ where: { ...where, severity }, select: FINDING_SELECT, orderBy: [{ cvss: { sort: "desc", nulls: "last" } }, { id: "asc" }], take: room + 1 });
		if (batch.length > room) {
			truncated = true;
			rows.push(...batch.slice(0, room));
		} else rows.push(...batch);
	}
	const [statuses, apps, targetTypes, scans] = await Promise.all([
		statusesFor(tenantId, rows.map((r) => r.fingerprint)),
		prisma.codeScan.findMany({ where: { databaseConfigId: tenantId }, select: { app: true }, distinct: ["app"], orderBy: { app: "asc" }, take: CODE_TARGET_LIMIT }),
		prisma.codeScan.findMany({ where: { databaseConfigId: tenantId }, select: { targetType: true }, distinct: ["targetType"], orderBy: { targetType: "asc" }, take: 50 }),
		prisma.codeScan.count({ where: { databaseConfigId: tenantId } }),
	]);
	const exposure = await readExposure(tenantId, Array.from(new Set(rows.map((r) => r.app))), now);
	const findings = sortFindings(rows.map((r) => toView(r, statuses.get(r.fingerprint), exposure.byApp[r.app])));
	return {
		findings,
		truncated,
		apps: apps.map((a) => a.app),
		targetTypes: targetTypes.map((t) => t.targetType),
		exposure: exposure.byApp,
		exposureUnavailable: exposure.unavailable,
		scans,
	};
}

/** One finding by fingerprint, as its latest scan reported it, with where else the same flaw is. Null when this environment has none. */
export async function getCodeFinding(tenantId: string, fingerprint: string, now = new Date()): Promise<Omit<CodeFindingDetail, "canManage"> | null> {
	const row = await prisma.codeScanFinding.findFirst({
		where: { databaseConfigId: tenantId, fingerprint },
		select: FINDING_SELECT,
		orderBy: { scan: { createdAt: "desc" } },
	});
	if (!row) return null;
	// Secrets are not matched across apps: a rule and a file say nothing about another app's code.
	const alsoInRows =
		row.kind === "secret"
			? []
			: await prisma.codeScanFinding.findMany({
					where: {
						databaseConfigId: tenantId,
						kind: row.kind,
						ruleId: row.ruleId,
						fingerprint: { not: fingerprint },
						...(row.kind === "vulnerability" ? { packageName: row.packageName } : {}),
					},
					select: { app: true, fingerprint: true, packageVersion: true, scan: { select: { targetType: true, targetName: true } } },
					orderBy: [{ app: "asc" }],
					take: 50,
				});
	const [statuses, exposure] = await Promise.all([statusesFor(tenantId, [fingerprint]), readExposure(tenantId, [row.app], now)]);
	const appExposure = exposure.byApp[row.app] ?? UNKNOWN_EXPOSURE;
	return {
		finding: toView(row, statuses.get(fingerprint), appExposure),
		alsoIn: alsoInRows.map((r) => ({ app: r.app, targetType: r.scan.targetType, targetName: r.scan.targetName, fingerprint: r.fingerprint, packageVersion: r.packageVersion })),
		exposure: appExposure,
	};
}

// ---------------------------------------------------------------- scans

export type CodeScanFilters = { app?: string; targetType?: string; targetName?: string; scanId?: string };

export function parseScanFilters(p: URLSearchParams): ParsedFilters<CodeScanFilters> {
	const filters: CodeScanFilters = {};
	const app = param(p, "app");
	if (app) {
		if (!APP.test(app)) return { ok: false, field: "app" };
		filters.app = app;
	}
	const targetType = param(p, "targetType");
	if (targetType) {
		if (!TARGET_TYPE.test(targetType)) return { ok: false, field: "targetType" };
		filters.targetType = targetType;
	}
	const targetName = param(p, "targetName");
	if (targetName) {
		// eslint-disable-next-line no-control-regex
		if (targetName.length > 255 || /[\u0000-\u001f\u007f]/.test(targetName)) return { ok: false, field: "targetName" };
		filters.targetName = targetName;
	}
	const scanId = param(p, "scan");
	if (scanId) {
		if (!SCAN_ID.test(scanId)) return { ok: false, field: "scan" };
		filters.scanId = scanId;
	}
	return { ok: true, filters };
}

const SCAN_SELECT = {
	id: true,
	app: true,
	targetType: true,
	targetName: true,
	commit: true,
	branch: true,
	scanner: true,
	scannerVersion: true,
	truncated: true,
	critical: true,
	high: true,
	medium: true,
	low: true,
	unknown: true,
	misconfigurations: true,
	secrets: true,
	codeFindings: true,
	components: true,
	aiComponents: true,
	createdAt: true,
} satisfies Prisma.CodeScanSelect;
type ScanRow = Prisma.CodeScanGetPayload<{ select: typeof SCAN_SELECT }>;

const targetKey = (r: { app: string; targetType: string; targetName: string }) => `${r.app}\u0000${r.targetType}\u0000${r.targetName}`;

function toSummary(r: ScanRow, latestAt: Map<string, number>): CodeScanSummary {
	return {
		id: r.id,
		app: r.app,
		targetType: r.targetType,
		targetName: r.targetName,
		commit: r.commit,
		branch: r.branch,
		scanner: r.scanner,
		scannerVersion: r.scannerVersion,
		truncated: r.truncated,
		counts: {
			critical: r.critical,
			high: r.high,
			medium: r.medium,
			low: r.low,
			unknown: r.unknown,
			misconfigurations: r.misconfigurations,
			secrets: r.secrets,
			codeFindings: r.codeFindings,
			components: r.components,
			aiComponents: r.aiComponents,
		},
		createdAt: r.createdAt.toISOString(),
		latest: latestAt.get(targetKey(r)) === r.createdAt.getTime(),
	};
}

/** The environment's scanned targets, and the scan history of those the filters pick (newest first). `scan` is the one `scanId` names, when it is this environment's. */
export async function listCodeScans(tenantId: string, filters: CodeScanFilters): Promise<CodeScanHistory> {
	const grouped = await prisma.codeScan.groupBy({
		by: ["app", "targetType", "targetName"],
		where: { databaseConfigId: tenantId },
		_count: { _all: true },
		_max: { createdAt: true },
		orderBy: { _max: { createdAt: "desc" } },
		take: CODE_TARGET_LIMIT,
	});
	const latestAt = new Map(grouped.map((g) => [targetKey(g), g._max.createdAt?.getTime() ?? 0]));
	const latestRows = grouped.length
		? await prisma.codeScan.findMany({
				where: { databaseConfigId: tenantId, OR: grouped.map((g) => ({ app: g.app, targetType: g.targetType, targetName: g.targetName, createdAt: g._max.createdAt ?? undefined })) },
				select: { id: true, app: true, targetType: true, targetName: true, runtime: true },
			})
		: [];
	const latestId = new Map(latestRows.map((r) => [targetKey(r), r.id]));
	// SHIELD: where each running image runs, from its latest scan.
	const latestRuntime = new Map(latestRows.map((r) => [targetKey(r), (r.runtime ?? null) as CodeScanRuntime | null]));
	const scan = filters.scanId ? await prisma.codeScan.findFirst({ where: { id: filters.scanId, databaseConfigId: tenantId }, select: SCAN_SELECT }) : null;
	// A deep link to one scan shows its target's history.
	const target = scan ? { app: scan.app, targetType: scan.targetType, targetName: scan.targetName } : filters;
	const where: Prisma.CodeScanWhereInput = { databaseConfigId: tenantId };
	if (target.app) where.app = target.app;
	if (target.targetType) where.targetType = target.targetType;
	if (target.targetName) where.targetName = target.targetName;
	const scans = await prisma.codeScan.findMany({ where, select: SCAN_SELECT, orderBy: { createdAt: "desc" }, take: CODE_SCAN_LIST_LIMIT });
	return {
		targets: grouped.map((g) => ({ app: g.app, targetType: g.targetType, targetName: g.targetName, scans: g._count._all, lastScanAt: (g._max.createdAt ?? new Date(0)).toISOString(), latestScanId: latestId.get(targetKey(g)) ?? null, runtime: latestRuntime.get(targetKey(g)) ?? null })),
		scans: scans.map((s) => toSummary(s, latestAt)),
		scan: scan ? toSummary(scan, latestAt) : null,
	};
}

// ---------------------------------------------------------------- components

export type CodeComponentFilters = { app?: string; aiOnly?: boolean; q?: string; scanId?: string };

export function parseComponentFilters(p: URLSearchParams): ParsedFilters<CodeComponentFilters> {
	const filters: CodeComponentFilters = {};
	const app = param(p, "app");
	if (app) {
		if (!APP.test(app)) return { ok: false, field: "app" };
		filters.app = app;
	}
	const q = param(p, "q");
	if (q) {
		// eslint-disable-next-line no-control-regex
		if (q.length > 100 || /[\u0000-\u001f\u007f]/.test(q)) return { ok: false, field: "q" };
		filters.q = q;
	}
	const scanId = param(p, "scan");
	if (scanId) {
		if (!SCAN_ID.test(scanId)) return { ok: false, field: "scan" };
		filters.scanId = scanId;
	}
	if (flag(p, "ai")) filters.aiOnly = true;
	return { ok: true, filters };
}

/** The packages the latest scans list, AI components first. */
export async function listCodeComponents(tenantId: string, filters: CodeComponentFilters): Promise<CodeComponentList> {
	const where: Prisma.CodeScanComponentWhereInput = { databaseConfigId: tenantId };
	if (filters.app) where.app = filters.app;
	if (filters.aiOnly) where.aiComponent = true;
	if (filters.scanId) where.scanId = filters.scanId;
	if (filters.q) where.name = { contains: filters.q, mode: "insensitive" };
	const [rows, aiComponents, apps] = await Promise.all([
		prisma.codeScanComponent.findMany({
			where,
			select: { app: true, name: true, version: true, ecosystem: true, purl: true, direct: true, file: true, aiComponent: true, scanId: true, scan: { select: { targetType: true, targetName: true } } },
			orderBy: [{ aiComponent: "desc" }, { name: "asc" }, { version: "asc" }, { id: "asc" }],
			take: CODE_COMPONENT_LIMIT + 1,
		}),
		prisma.codeScanComponent.count({ where: { ...where, aiComponent: true } }),
		prisma.codeScan.findMany({ where: { databaseConfigId: tenantId }, select: { app: true }, distinct: ["app"], orderBy: { app: "asc" }, take: CODE_TARGET_LIMIT }),
	]);
	return {
		components: rows.slice(0, CODE_COMPONENT_LIMIT).map(({ scan, ...c }) => ({ ...c, targetType: scan.targetType, targetName: scan.targetName })),
		truncated: rows.length > CODE_COMPONENT_LIMIT,
		apps: apps.map((a) => a.app),
		aiComponents,
	};
}

// ---------------------------------------------------------------- statuses

export type CodeStatusInput = { ok: true; fingerprint: string; status: CodeFindingStatusValue; note: string } | { ok: false; reason: "fingerprint" | "status" | "note" | "body" };

// Control characters, which a note never needs (tab and newlines are kept).
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** A status change as a request asks for it, checked. */
export function parseCodeStatusInput(body: unknown): CodeStatusInput {
	const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
	if (!b) return { ok: false, reason: "body" };
	const fingerprint = typeof b.fingerprint === "string" ? b.fingerprint.trim().toLowerCase() : "";
	if (!CODE_FINDING_FINGERPRINT.test(fingerprint)) return { ok: false, reason: "fingerprint" };
	if (!isCodeFindingStatus(b.status)) return { ok: false, reason: "status" };
	if (b.note !== undefined && b.note !== null && typeof b.note !== "string") return { ok: false, reason: "note" };
	const note = typeof b.note === "string" ? b.note.trim() : "";
	if (note.length > CODE_FINDING_NOTE_MAX || CONTROL.test(note)) return { ok: false, reason: "note" };
	return { ok: true, fingerprint, status: b.status, note };
}

/** Whether any stored scan of this environment reported the fingerprint. */
export async function codeFindingExists(tenantId: string, fingerprint: string): Promise<boolean> {
	return !!(await prisma.codeScanFinding.findFirst({ where: { databaseConfigId: tenantId, fingerprint }, select: { id: true } }));
}

export type StoredCodeStatus = { status: CodeFindingStatusValue; note: string; updatedAt: string };

/** Sets a finding's status in this environment; returns it before and after, for the audit record. */
export async function saveCodeFindingStatus(
	databaseConfigId: string,
	input: { fingerprint: string; status: CodeFindingStatusValue; note: string },
	userId: string | null
): Promise<{ before: StoredCodeStatus | null; after: StoredCodeStatus }> {
	const where = { databaseConfigId_fingerprint: { databaseConfigId, fingerprint: input.fingerprint } };
	const existing = await prisma.codeFindingStatus.findUnique({ where, select: { status: true, note: true, updatedAt: true } });
	const data = { status: input.status, note: input.note || null, updatedByUserId: userId };
	const row = await prisma.codeFindingStatus.upsert({ where, create: { databaseConfigId, fingerprint: input.fingerprint, ...data }, update: data, select: { status: true, note: true, updatedAt: true } });
	const shape = (r: { status: string; note: string | null; updatedAt: Date }): StoredCodeStatus => ({
		status: isCodeFindingStatus(r.status) ? r.status : "open",
		note: r.note || "",
		updatedAt: r.updatedAt.toISOString(),
	});
	return { before: existing ? shape(existing) : null, after: shape(row) };
}

