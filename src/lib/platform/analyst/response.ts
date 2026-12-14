import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { canonicalAddress, blockRefusal } from "@/lib/platform/edge/block-address";
import { listEdgeInstances } from "@/lib/platform/edge/store";
import { readStoredEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { allows } from "@/lib/rbac/permissions";
import { canBlockFrom, isActiveDecision, sourceOfSink, type QueueSource } from "@/lib/security/rasp/queue";
import { RASP_ALERT_KIND } from "@/lib/security/rasp/alerts";
import { isRaspAttackType, type RaspAttackType } from "@/lib/security/rasp/types";
import { readEdgeActors } from "@/lib/security/runtime-events/read";
import type { RuntimeWindow, WafFilters } from "@/lib/security/runtime-events/shared";
import { consoleLog } from "@/utils/log";
import { getFindingRow } from "./findings";
import { AnalystError, type AnalystScope } from "./scope";

// SHIELD: what a person may do about a finding, from the finding. Two answers,
// each only for someone whose role could act on it:
//
//   addresses  the clients Edge saw doing what the alert reports, to block.
//              They come from Edge's own events, read here by app, kind of
//              attack and time. Never from the finding's text: the model wrote
//              that from what an attacker sent. Needs collector.manage, the
//              same permission that shows full addresses.
//   attack     the rule to turn on: this attack type to block, through the
//              decision queue (policies.manage, and collector.manage when
//              Edge reported it), so the audit trail and undo are the queue's.
//
// Reading this changes nothing; each action goes through its own route, which
// checks its own permission again.

/** How far before the alert fired to look: its first event can be older than the alert. */
const LEAD_MS = 3_600_000;
const TAIL_MS = 5 * 60_000;
/** Bounded, however long an alert stayed open: one span scan per opened finding. */
const MAX_WINDOW_MS = 7 * 86_400_000;

// The rasp.attack types Edge's WAF reports, as its rule set names them.
const EDGE_ATTACK_OF: Partial<Record<RaspAttackType, string>> = { sql_injection: "sqli", xss: "xss", command_injection: "rce", code_injection: "rce", path_traversal: "lfi" };

type AlertLike = { kind: string; attributes: unknown; firedAt: Date; lastSeenAt: Date };

export type ResponseTarget = { app: string; attack: RaspAttackType; rule: string; route: string; decision: string; source: QueueSource };

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** What a runtime protection alert is about, or null for any other alert. */
export function responseTarget(alert: Pick<AlertLike, "kind" | "attributes">): ResponseTarget | null {
	if (alert.kind !== RASP_ALERT_KIND || !alert.attributes || typeof alert.attributes !== "object") return null;
	const a = alert.attributes as Record<string, unknown>;
	const app = text(a.app);
	if (!app || !isRaspAttackType(a.attack)) return null;
	return { app, attack: a.attack, rule: text(a.rule), route: text(a.route), decision: text(a.decision), source: sourceOfSink(text(a.sink)) };
}

/** Which Edge events show the same thing, or null for an attack Edge does not see. */
export function edgeFiltersFor(target: ResponseTarget): WafFilters | null {
	if (target.attack === "deception") return { app: target.app, category: "decoy" };
	const attack = EDGE_ATTACK_OF[target.attack];
	return attack ? { app: target.app, category: "waf", attack } : null;
}

export function actorWindow(alert: Pick<AlertLike, "firedAt" | "lastSeenAt">, now: Date): RuntimeWindow {
	const end = new Date(Math.min(alert.lastSeenAt.getTime() + TAIL_MS, now.getTime()));
	const start = new Date(Math.max(alert.firedAt.getTime() - LEAD_MS, end.getTime() - MAX_WINDOW_MS));
	return { start, end };
}

/** Whether "block this attack" means anything: it got through, it can block, and the queue can make the change. */
export function attackBlockable(t: ResponseTarget): boolean {
	return t.decision !== "blocked" && !!t.rule && t.attack !== "custom_rule" && canBlockFrom(t.attack, t.source);
}

export type FindingActor = { address: string; kind: string; events: number; lastSeen: string; blocked: boolean };

export type FindingResponseView = {
	addresses: { actors: FindingActor[]; failed: boolean; enrolledEdge: boolean; from: string; to: string } | null;
	attack: (Omit<ResponseTarget, "decision"> & { decisionId: string | null }) | null;
};

const NOTHING: FindingResponseView = { addresses: null, attack: null };

async function addressesFor(scope: AnalystScope, filters: WafFilters, window: RuntimeWindow): Promise<FindingResponseView["addresses"]> {
	const [settings, instances, rows] = await Promise.all([
		prisma.edgeSettings.findUnique({ where: { databaseConfigId: scope.databaseConfigId }, select: { waf: true } }),
		listEdgeInstances(scope.databaseConfigId),
		readEdgeActors(scope.databaseConfigId, window, filters).catch((err: unknown) => {
			consoleLog(`Finding clients not read: ${err instanceof Error ? err.name : "error"}`);
			return null;
		}),
	]);
	const deny = new Set(readStoredEdgeWaf(settings?.waf ?? null).access.deny.map(canonicalAddress));
	return {
		// An address the block route would refuse (a health check, a load balancer) is not offered.
		actors: (rows ?? []).filter((r) => !blockRefusal(r.address)).map((r) => ({ ...r, blocked: deny.has(canonicalAddress(r.address)) })),
		failed: rows === null,
		enrolledEdge: instances.some((i) => !i.revokedAt),
		from: window.start.toISOString(),
		to: window.end.toISOString(),
	};
}

async function activeBlock(databaseConfigId: string, t: ResponseTarget, now: Date): Promise<string | null> {
	const rows = await prisma.raspQueueDecision.findMany({
		where: { databaseConfigId, app: t.app, attack: t.attack, rule: t.rule, route: t.route, action: "block", undoneAt: null },
		select: { id: true, action: true, undoneAt: true, snoozeUntil: true },
	});
	return rows.find((d) => isActiveDecision(d, now))?.id ?? null;
}

export async function findingResponse(scope: AnalystScope, id: string, now = new Date()): Promise<FindingResponseView> {
	const m = getMessage();
	const row = await getFindingRow(scope.databaseConfigId, id);
	if (!row) throw new AnalystError(m.ANALYST_FINDING_NOT_FOUND, 404);
	if (!row.alertEventId) return NOTHING;
	const alert = await prisma.alertEvent.findFirst({
		where: { id: row.alertEventId, organisationId: scope.organisationId },
		select: { kind: true, attributes: true, firedAt: true, lastSeenAt: true },
	});
	const target = alert && responseTarget(alert);
	if (!alert || !target) return NOTHING;

	const { permissions } = scope.principal;
	const canEdge = allows(permissions, "collector.manage");
	const filters = canEdge ? edgeFiltersFor(target) : null;
	const canAttack = allows(permissions, "policies.manage") && attackBlockable(target) && (target.source === "app" || canEdge);
	const { decision: _decision, ...attack } = target;
	return {
		addresses: filters ? await addressesFor(scope, filters, actorWindow(alert, now)) : null,
		attack: canAttack ? { ...attack, decisionId: await activeBlock(scope.databaseConfigId, target, now) } : null,
	};
}
