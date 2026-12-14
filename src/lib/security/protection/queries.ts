import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

// SHIELD: WAF & RASP — who may read which layer, and the query for the last
// day of runtime protection decisions, built without running it.

export const PROTECTION_PART_ACCESS = { runtime: "compliance.dataprotection.view", waf: "collector.read" } as const;
export type ProtectionPart = keyof typeof PROTECTION_PART_ACCESS;

const LIMIT = 1000;

export const raspActivityQuery = (tenantId: string, since: Date) =>
	`SELECT app, sumIf(count, decision = 'blocked') AS blocked, sumIf(count, decision = 'monitored') AS monitored, argMax(config_version, occurred_at) AS config_version, toString(max(occurred_at)) AS last_event
		FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(since)} AND app != '' GROUP BY app ORDER BY app LIMIT ${LIMIT}`;
