import crypto from "crypto";
import prisma from "@/lib/prisma";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { ch, num } from "@/lib/platform/collector/queries";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { validateContainmentConfig } from "@/lib/platform/controller/validate-config";
import { consoleLog } from "@/utils/log";
import {
	allowOf,
	CONTAINMENT_ACTIONS,
	CONTAINMENT_KINDS,
	CONTAINMENT_MECHANISMS,
	learnedOf,
	mergeLearned,
	wirePolicies,
	type ContainmentAllow,
	type ContainmentConfig,
	type ContainmentEventIn,
	type ContainmentMode,
	type ContainmentReport,
	type PolicyRow,
} from "./containment";
import type { ContainmentPolicyView } from "./os-layer";

// SHIELD: virtual patching, OS layer — runtime containment's reads and
// writes (containment.ts says what the shapes and limits are). Postgres for
// the policies (ContainmentPolicy), ClickHouse for the events (the collector
// table shield360_containment_events, read with the tenant's predicate and
// written only under the "controller" collector id by the poll). Every
// function takes the environment explicitly; nothing here reads a request.

export const MAX_POLICIES_READ = 500;
export const EVENTS_WINDOW_DAYS = 7;
export const MAX_EVENTS_READ = 200;
/** A controller's state for a target is written at most this often unless it changed. */
export const REPORT_REFRESH_MS = 5 * 60_000;
/** Learned entries are taken until this long after the learning period ended (a poll in flight). */
export const LEARN_GRACE_MS = 10 * 60_000;

export type StoredPolicy = {
	id: string;
	databaseConfigId: string;
	target: string;
	mode: ContainmentMode;
	learnUntil: Date | null;
	learningHours: number;
	allow: ContainmentAllow;
	learned: ReturnType<typeof learnedOf>;
	reported: Record<string, unknown>;
	reportedAt: Date | null;
};

const modeOf = (m: unknown): ContainmentMode => (m === "monitor" || m === "block" ? m : "off");

type Row = { id: string; databaseConfigId: string; target: string; mode: string; learnUntil: Date | null; learningHours: number; allow: unknown; learned: unknown; reported: unknown; reportedAt: Date | null };

export function storedOf(r: Row): StoredPolicy {
	return {
		id: r.id,
		databaseConfigId: r.databaseConfigId,
		target: r.target,
		mode: modeOf(r.mode),
		learnUntil: r.learnUntil,
		learningHours: r.learningHours,
		allow: allowOf(r.allow),
		learned: learnedOf(r.learned),
		reported: r.reported && typeof r.reported === "object" && !Array.isArray(r.reported) ? (r.reported as Record<string, unknown>) : {},
		reportedAt: r.reportedAt,
	};
}

export async function readPolicies(databaseConfigId: string): Promise<StoredPolicy[]> {
	const rows = (await prisma.containmentPolicy.findMany({ where: { databaseConfigId }, take: MAX_POLICIES_READ, orderBy: { target: "asc" } })) as Row[];
	return rows.map(storedOf);
}

export async function readPolicy(databaseConfigId: string, target: string): Promise<StoredPolicy | null> {
	const row = (await prisma.containmentPolicy.findUnique({ where: { databaseConfigId_target: { databaseConfigId, target } } })) as Row | null;
	return row ? storedOf(row) : null;
}

/** The policies as the Known CVEs screen reads them, by target. */
export function policyViews(policies: StoredPolicy[]): Map<string, ContainmentPolicyView> {
	return new Map(
		policies.map((p) => [
			p.target,
			{ target: p.target, mode: p.mode, learnUntil: p.learnUntil ? p.learnUntil.toISOString() : null, reported: p.reported as ContainmentPolicyView["reported"], reportedAt: p.reportedAt ? p.reportedAt.toISOString() : null },
		])
	);
}

/** A stable hash of the config a controller gets. */
export function containmentHash(config: ContainmentConfig): string {
	return crypto.createHash("sha256").update(JSON.stringify(config)).digest("hex").slice(0, 32);
}

/**
 * What one controller gets on its poll: the policies in force of its
 * environment (other nodes' host targets left out), validated before they
 * leave. null when it cannot be read: the poll then says nothing about
 * containment and the controller keeps what it has.
 */
export async function containmentForPoll(databaseConfigId: string, nodeName: string): Promise<{ config: ContainmentConfig; hash: string } | null> {
	try {
		const rows = (await prisma.containmentPolicy.findMany({
			where: { databaseConfigId, mode: { in: ["monitor", "block"] } },
			select: { target: true, mode: true, learnUntil: true, allow: true, learned: true },
			take: MAX_POLICIES_READ,
		})) as PolicyRow[];
		const config = validateContainmentConfig({ policies: wirePolicies(rows, nodeName) });
		return { config, hash: containmentHash(config) };
	} catch (err) {
		consoleLog(`containment: policies unavailable for the poll (${err instanceof Error ? err.name : "error"})`);
		return null;
	}
}

/** The events as collector records (lib/platform/collector/ingest.ts), for the controller writer. */
export function containmentEventRecords(events: ContainmentEventIn[]): { name: string; time: string; attrs: Record<string, string | number> }[] {
	return events.map((e) => ({
		name: COLLECTOR_EVENTS.containmentEvent,
		time: e.at,
		attrs: {
			"shield360.containment.target": e.target,
			"shield360.containment.kind": e.kind,
			"shield360.containment.action": e.action,
			"shield360.containment.mechanism": e.mechanism,
			"shield360.containment.exe": e.exe,
			"shield360.containment.parent_exe": e.parentExe,
			"shield360.containment.args": e.args,
			"shield360.containment.path": e.path,
			"shield360.containment.dst": e.dst,
			"shield360.containment.count": e.count,
		},
	}));
}

/**
 * What a controller's poll said about containment: events written to the
 * collector table, learned entries added to policies still learning, and
 * each target's state kept (throttled). Only targets with a policy in force
 * here are touched. Never throws: a failure is logged and the poll goes on.
 */
export async function recordContainmentReport(databaseConfigId: string, report: ContainmentReport, now = new Date()): Promise<void> {
	if (report.events.length) {
		try {
			const { ingestCollectorEvents, CONTROLLER_WRITER } = await import("@/lib/platform/collector/ingest");
			await ingestCollectorEvents({ events: containmentEventRecords(report.events), tenantId: databaseConfigId, collectorId: CONTROLLER_WRITER });
		} catch (err) {
			consoleLog(`containment: events not written (${err instanceof Error ? err.name : "error"})`);
		}
	}
	const targets = new Set([...report.learned.map((l) => l.target), ...(report.state?.targets ?? []).map((t) => t.target)]);
	if (!targets.size) return;
	try {
		const rows = (await prisma.containmentPolicy.findMany({ where: { databaseConfigId, target: { in: Array.from(targets).slice(0, 64) }, mode: { in: ["monitor", "block"] } } })) as Row[];
		for (const row of rows) {
			const p = storedOf(row);
			const data: Record<string, unknown> = {};
			const delta = report.learned.find((l) => l.target === p.target);
			if (delta && p.learnUntil && now.getTime() <= p.learnUntil.getTime() + LEARN_GRACE_MS) {
				const merged = mergeLearned(p.learned, delta);
				if (JSON.stringify(merged) !== JSON.stringify(p.learned)) data.learned = merged;
			}
			const t = report.state?.targets.find((x) => x.target === p.target);
			if (t && report.state) {
				const reported = { mechanisms: report.state.mechanisms, kernel: report.state.kernel, bpfLsm: report.state.bpfLsm, learning: t.learning, learnedFull: t.learnedFull, namespaces: t.namespaces, mode: t.mode };
				const changed = JSON.stringify(reported) !== JSON.stringify(p.reported);
				if (changed || !p.reportedAt || now.getTime() - p.reportedAt.getTime() >= REPORT_REFRESH_MS) {
					data.reported = reported;
					data.reportedAt = now;
				}
			}
			if (Object.keys(data).length) await prisma.containmentPolicy.update({ where: { id: p.id }, data });
		}
	} catch (err) {
		consoleLog(`containment: report not kept (${err instanceof Error ? err.name : "error"})`);
	}
}

// ------------------------------------------------------------------ events

export type ContainmentEventRow = { at: string; kind: string; action: string; mechanism: string; exe: string; parentExe: string; args: string; path: string; dst: string; count: number };

export function containmentEventsQuery(tenantId: string, now: Date, days = EVENTS_WINDOW_DAYS): string {
	const since = new Date(now.getTime() - Math.min(Math.max(1, Math.floor(days)), 30) * 86_400_000);
	return `SELECT toString(occurred_at) AS at, kind, action, mechanism, exe, parent_exe, args, path, dst, sum(count) AS events
		FROM ${COLLECTOR_TABLES.containmentEvents} FINAL
		WHERE ${tenantPredicate(tenantId)} AND app = {target:String} AND occurred_at >= ${ch(since)} AND occurred_at <= ${ch(now)}
		GROUP BY occurred_at, kind, action, mechanism, exe, parent_exe, args, path, dst
		ORDER BY occurred_at DESC LIMIT ${MAX_EVENTS_READ}`;
}

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const oneOf = (v: unknown, list: readonly string[]) => (list.includes(str(v)) ? str(v) : "");

/** One target's recent containment events, newest first; null when they could not be read (an absent table is none). */
export async function readContainmentEvents(databaseConfigId: string, target: string, now = new Date()): Promise<ContainmentEventRow[] | null> {
	const query = containmentEventsQuery(databaseConfigId, now);
	try {
		const { data, err } = await intelligenceDataCollector({ query, query_params: { target } }, "query", databaseConfigId);
		if (err) throw Object.assign(new Error("ClickHouse query failed"), { cause: err });
		return (Array.isArray(data) ? (data as Record<string, unknown>[]) : []).map((r) => ({
			at: str(r.at),
			kind: oneOf(r.kind, CONTAINMENT_KINDS),
			action: oneOf(r.action, CONTAINMENT_ACTIONS),
			mechanism: oneOf(r.mechanism, CONTAINMENT_MECHANISMS),
			exe: str(r.exe),
			parentExe: str(r.parent_exe),
			args: str(r.args),
			path: str(r.path),
			dst: str(r.dst),
			count: num(r.events),
		}));
	} catch (err) {
		if (isMissingTable(err) || isMissingTable((err as { cause?: unknown }).cause)) return [];
		consoleLog(`containment: events unavailable (${err instanceof Error ? err.name : "error"})`);
		return null;
	}
}
