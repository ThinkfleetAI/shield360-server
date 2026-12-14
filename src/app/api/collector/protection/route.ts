import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import {
	canaryInputMessage,
	collectorRulesInputMessage,
	parseCanaryInput,
	parseCollectorRulesInput,
	type CanarySettings,
	type CollectorRule,
} from "@/lib/platform/collector/protection";
import { getProtection, saveProtection } from "@/lib/platform/collector/protection-store";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: collector protection — the environment's collector rules (custom
// rules for coding-agent tool calls and AI proxy requests, sdk/rasp/README.md
// "Collector contexts") and decoy credential settings.
//
// GET /api/collector/protection — { rules, canary, canManage, updatedAt }.
// PUT /api/collector/protection { rules: [{ id, name, context, expression,
//   action, enabled }], canary: { enabled, presets, envPaths } } — replaces
//   both, all or nothing. Every expression is compiled for its context with
//   the collector's own grammar; the first invalid rule is a 400 naming it.
//   Needs policies.manage; audited as a summary (expressions as hashes).
//
// The environment is always the caller's current one, checked to belong to
// their organization (policyScope); a config id in the request is ignored.

const NO_STORE = { "Cache-Control": "private, no-store" };

function scopeError(err: unknown, fallback: string): Response {
	if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
	consoleLog(`Collector protection request failed: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: fallback }, { status: 500, headers: NO_STORE });
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const state = (r: CollectorRule) => `${r.context} ${r.action} ${r.enabled ? "enabled" : "disabled"} ${sha256(r.expression)}`;

/**
 * What the audit record keeps (the shape lib/audit/record.ts stores: scalars
 * and nested objects, at most 20 keys, 256 characters a string): counts, ids
 * added, removed and changed, digests, one line per changed rule with its
 * expression hash (never the expression), and the decoy switch, presets and
 * how many custom paths (never the paths: they may name a project).
 */
function auditSummary(before: { rules: CollectorRule[]; canary: CanarySettings }, after: { rules: CollectorRule[]; canary: CanarySettings }): Record<string, unknown> {
	const old = new Map(before.rules.map((r) => [r.id, r]));
	const now = new Map(after.rules.map((r) => [r.id, r]));
	const removed = before.rules.filter((r) => !now.has(r.id));
	const added = after.rules.filter((r) => !old.has(r.id));
	const changed = after.rules.filter((r) => old.has(r.id) && JSON.stringify(old.get(r.id)) !== JSON.stringify(r));
	const rules: Record<string, string> = {};
	for (const r of removed) rules[`r_${r.id}`] = `removed ${state(r)}`;
	for (const r of changed) rules[`r_${r.id}`] = `changed ${state(r)} was ${state(old.get(r.id) as CollectorRule)}`;
	for (const r of added) rules[`r_${r.id}`] = `added ${state(r)}`;
	const ids = (list: CollectorRule[]) => list.map((r) => r.id).join(",");
	return {
		rulesBefore: before.rules.length,
		rulesAfter: after.rules.length,
		added: ids(added),
		removed: ids(removed),
		changed: ids(changed),
		digestBefore: sha256(JSON.stringify(before.rules)),
		digestAfter: sha256(JSON.stringify(after.rules)),
		rules,
		canary: {
			enabledBefore: before.canary.enabled,
			enabledAfter: after.canary.enabled,
			presets: after.canary.presets.join(","),
			envPaths: after.canary.envPaths.length,
		},
	};
}

async function GETHandler(request: Request) {
	const m = getMessage();
	try {
		const scope = await policyScope(request);
		const stored = await getProtection(scope.databaseConfigId);
		return Response.json({ data: { ...stored, canManage: scope.canManage } }, { headers: NO_STORE });
	} catch (err) {
		return scopeError(err, m.COLLECTOR_PROTECTION_LOAD_FAILED);
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data;
	if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const input = body as Record<string, unknown>;
	const rules = parseCollectorRulesInput(input.rules);
	if (!rules.ok) return Response.json({ err: collectorRulesInputMessage(rules) }, { status: 400, headers: NO_STORE });
	const canary = parseCanaryInput(input.canary);
	if (!canary.ok) return Response.json({ err: canaryInputMessage(canary) }, { status: 400, headers: NO_STORE });
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return scopeError(err, m.COLLECTOR_PROTECTION_SAVE_FAILED);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		const { before, after } = await saveProtection(scope.databaseConfigId, { rules: rules.rules, canary: canary.canary }, scope.userId || null);
		await recordAuditEvent({
			action: "collector.protection.update",
			category: "change",
			targetType: "environment",
			targetId: scope.databaseConfigId,
			metadata: { tenantId: scope.databaseConfigId, ...auditSummary(before, after) },
		});
		return Response.json({ data: { ...after, saved: true } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Collector protection could not be saved: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.COLLECTOR_PROTECTION_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("policies.read", GETHandler, { requireDbConfig: true });
export const PUT = withLicensedChange(withRouteAccess("policies.manage", PUTHandler, { requireDbConfig: true }));
