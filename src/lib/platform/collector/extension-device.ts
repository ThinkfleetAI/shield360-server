import prisma from "@/lib/prisma";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { ch, num, readCollector, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { effectiveEnforcementPolicy } from "@/lib/platform/collector/enforcement-store";
import { AI_TOOLS_DEFAULT, type AiGuardAction, type AiGuardKinds, type AiToolAction } from "@/lib/platform/collector/ai-guard";
import { OUTCOME_SQL } from "@/lib/platform/compliance/guard-events";
import { deviceKindOf, type DeviceKind } from "@/lib/platform/collector/enrollment";

// SHIELD: one browser extension, as the Computer page shows it. The extension
// sends no desktop telemetry; what it does send is its policy check-ins (which
// move CollectorDevice.lastSeenAt) and the guard decisions it makes on AI
// sites (shield360_guard_events, source 'extension'). Everything here is read
// within one environment (database config): the device by its
// databaseConfigId, the decisions by the tenant predicate.

/** What the page may know about the device. Never the token hash. */
export type ExtensionDevice = {
	id: string;
	hostname: string;
	username: string;
	osType: string;
	collectorVersion: string;
	kind: DeviceKind;
	enrolledAt: Date;
	lastSeenAt: Date | null;
	revokedAt: Date | null;
};

/** The enforcement the extension is handed on its next check-in. */
export type ExtensionPolicy = {
	/** What happens to a prompt holding sensitive data, for kinds not named below. */
	sensitiveDefault: AiGuardAction;
	/** Per-kind actions that differ from the default. */
	sensitiveKinds: AiGuardKinds;
	/** What happens on an AI tool the list does not name. */
	aiToolsDefault: AiToolAction;
	/** Per-vendor actions. */
	aiTools: Record<string, AiToolAction>;
	/** Whether a person may send anyway after a warning, giving a reason. */
	warnOverride: boolean;
};

/** Decision outcomes as the Violations feed names them. */
export const EXTENSION_OUTCOMES = ["blocked", "masked", "warned", "sent_anyway", "allowed"] as const;
export type ExtensionOutcome = (typeof EXTENSION_OUTCOMES)[number];

export type ExtensionDecisions = {
	total: number;
	byOutcome: Record<ExtensionOutcome, number>;
	/** By site (the guard's client), busiest first. */
	byClient: { client: string; total: number; byOutcome: Record<ExtensionOutcome, number> }[];
	lastAt: string | null;
};

export type ExtensionDeviceReport = {
	device: ExtensionDevice;
	/** Null when the policy could not be read; the rest of the page still shows. */
	policy: ExtensionPolicy | null;
	/** Null when the decisions could not be read. */
	decisions: ExtensionDecisions | null;
};

/** At most this many sites are listed; the rest still count in the totals. */
export const EXTENSION_CLIENT_LIMIT = 20;

const DEVICE_SELECT = {
	id: true,
	hostname: true,
	username: true,
	osType: true,
	collectorVersion: true,
	kind: true,
	enrolledAt: true,
	lastSeenAt: true,
	revokedAt: true,
} as const;

/**
 * The device with this hostname in this environment. A browser that enrolled
 * again keeps its hostname, so the live enrolment is preferred, then the
 * newest. Null when the environment has no such device.
 */
export async function findExtensionDevice(databaseConfigId: string, hostname: string): Promise<ExtensionDevice | null> {
	const rows = await prisma.collectorDevice.findMany({
		where: { databaseConfigId, hostname },
		orderBy: { enrolledAt: "desc" },
		take: 10,
		select: DEVICE_SELECT,
	});
	const row = rows.find((r) => !r.revokedAt) ?? rows[0];
	return row ? { ...row, kind: deviceKindOf(row.kind) } : null;
}

/** The browser channel's enforcement, as the device policy route hands it out. */
export async function extensionPolicyFor(databaseConfigId: string): Promise<ExtensionPolicy> {
	const { view } = await effectiveEnforcementPolicy(databaseConfigId);
	const { [AI_TOOLS_DEFAULT]: toolsDefault, ...vendors } = view.aiTools || {};
	const sensitiveKinds = Object.fromEntries(
		Object.entries(view.aiGuardKinds || {}).filter(([, action]) => action !== view.aiGuard)
	) as AiGuardKinds;
	return {
		sensitiveDefault: view.aiGuard,
		sensitiveKinds,
		aiToolsDefault: toolsDefault ?? "allow",
		aiTools: vendors,
		warnOverride: view.aiWarnOverride,
	};
}

const OUTCOME_OF_GUARD = `transform(${OUTCOME_SQL}, ['blocked', 'redacted', 'warned', 'warned-sent', 'allowed'], ['blocked', 'masked', 'warned', 'sent_anyway', 'allowed'], 'warned')`;

export function extensionDecisionsQuery(tenantId: string, hostname: string, window: Window): string {
	return `SELECT ${OUTCOME_OF_GUARD} AS outcome, client, count() AS n, toUnixTimestamp(max(occurred_at)) AS last
FROM ${COLLECTOR_TABLES.guardEvents} FINAL
WHERE ${tenantPredicate(tenantId)}
	AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}
	AND host_name = '${esc(hostname)}'
	AND source = 'extension'
GROUP BY outcome, client`;
}

const emptyOutcomes = (): Record<ExtensionOutcome, number> => ({ blocked: 0, masked: 0, warned: 0, sent_anyway: 0, allowed: 0 });
const isOutcome = (v: string): v is ExtensionOutcome => (EXTENSION_OUTCOMES as readonly string[]).includes(v);

/** Folds the grouped rows into totals, by outcome and by site. */
export function foldDecisions(rows: { outcome?: unknown; client?: unknown; n?: unknown; last?: unknown }[]): ExtensionDecisions {
	const out: ExtensionDecisions = { total: 0, byOutcome: emptyOutcomes(), byClient: [], lastAt: null };
	const clients = new Map<string, ExtensionDecisions["byClient"][number]>();
	let lastSeconds = 0;
	for (const row of rows) {
		const n = num(row.n);
		if (n <= 0) continue;
		const outcome = String(row.outcome ?? "");
		const key: ExtensionOutcome = isOutcome(outcome) ? outcome : "warned";
		const client = String(row.client ?? "");
		out.total += n;
		out.byOutcome[key] += n;
		const entry = clients.get(client) ?? { client, total: 0, byOutcome: emptyOutcomes() };
		entry.total += n;
		entry.byOutcome[key] += n;
		clients.set(client, entry);
		const last = num(row.last);
		if (last > lastSeconds) lastSeconds = last;
	}
	if (lastSeconds > 0) out.lastAt = new Date(lastSeconds * 1000).toISOString();
	out.byClient = Array.from(clients.values())
		.sort((a, b) => b.total - a.total || a.client.localeCompare(b.client))
		.slice(0, EXTENSION_CLIENT_LIMIT);
	return out;
}

/** The decisions this device sent in the window. */
export async function extensionDecisions(tenantId: string, hostname: string, window: Window): Promise<ExtensionDecisions> {
	try {
		const rows = await readCollector<Record<string, unknown>>(extensionDecisionsQuery(tenantId, hostname, window), tenantId);
		return foldDecisions(rows);
	} catch (err) {
		// A deployment that has never run the collector migration has no table: nothing yet.
		const message = err instanceof Error ? err.message : String(err);
		if (/UNKNOWN_TABLE|doesn't exist|does not exist/i.test(message)) return foldDecisions([]);
		throw err;
	}
}
