import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { checkChange } from "@/lib/platform/change-control/settings";
import { ChangeControlError, submitChange, submittedResponse } from "@/lib/platform/change-control/store";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { NO_STORE, responseCaller, type ResponseCaller } from "@/lib/platform/response-rules/http";
import { consoleAddresses } from "@/lib/platform/response-rules/store";
import { allows, currentPrincipal, type Principal } from "@/lib/rbac/permissions";
import { isKnownCrsRule } from "./compile";
import { checkGuardrails } from "./guardrails";
import { isThresholdRule, ruleContent, stampChanges, type RuleProblem, type SecurityRuleSet } from "./model";
import { importLegacyRules, RuleImportError } from "./import";
import { applySettingChanges, confirmed, settingChangesDigest, settingChangesLine, type AppSettingChange } from "./overrides";
import { pendingSettingChanges } from "./read";
import { getRuleSet, ruleSetDiff, ruleSetHash, saveRuleSet, StaleRuleSetError, type StoredRuleSet } from "./store";
import { gapInstances, gapsFingerprint, signInGaps, type SignInGap } from "./sign-in-coverage";

// SHIELD: security rules engine — what every Rules route does first, and the
// one way a rule set is changed (a save and a rollback alike).
//
// The environment is the caller's current one (responseCaller: never named
// by the request, and refused when it belongs to another organization).
// Reading needs collector.read (the route); changing needs collector.manage
// (the route) and policies.manage (here): a rule set changes both Edge and
// RASP, so it needs both layers' manage permissions.

export const RASP_READ = "compliance.dataprotection.view";
export const RASP_MANAGE = "policies.manage";
export const EDGE_MANAGE = "collector.manage";

// SHIELD: one rules engine — threshold rules (the response rules, moved) keep
// the permission response rules had: collector.manage alone. A save that
// changes nothing but threshold rules needs that; any other change needs
// both, as before (commitRuleSet checks which). Nobody gains access.
export type RulesCaller = ResponseCaller & { principal: Principal; canManage: boolean; canManageThreshold: boolean; canReadRasp: boolean };

/** write: true needs both manage permissions; "threshold" needs collector.manage, and commitRuleSet checks the rest. */
export async function rulesCaller(request: Request, write: boolean | "threshold"): Promise<[Response, null] | [null, RulesCaller]> {
	const [denied, caller] = await responseCaller(request);
	if (denied) return [denied, null];
	const principal = await currentPrincipal(request);
	if (!principal) return [Response.json({ err: getMessage().UNAUTHORIZED_USER }, { status: 401, headers: NO_STORE }), null];
	const canManageThreshold = allows(principal.permissions, EDGE_MANAGE);
	const canManage = canManageThreshold && allows(principal.permissions, RASP_MANAGE);
	if (write === true && !canManage) return [Response.json({ err: getMessage().SR_MANAGE_FORBIDDEN }, { status: 403, headers: NO_STORE }), null];
	if (write === "threshold" && !canManageThreshold) return [Response.json({ err: getMessage().SR_MANAGE_FORBIDDEN }, { status: 403, headers: NO_STORE }), null];
	return [null, { ...caller, principal, canManage, canManageThreshold, canReadRasp: allows(principal.permissions, RASP_READ) }];
}

/** SHIELD: one rules engine — whether `next` differs from `before` only in threshold rules (added, changed, removed or moved). */
export function onlyThresholdChanged(before: SecurityRuleSet, next: SecurityRuleSet): boolean {
	const layered = (s: SecurityRuleSet) => JSON.stringify({ rules: s.rules.filter((r) => !isThresholdRule(r)).map(ruleContent), groups: s.groups });
	return layered(before) === layered(next);
}

export function problemResponse(index: number, problem: RuleProblem): Response {
	const m = getMessage();
	const what = m.SR_PROBLEMS[problem] ?? problem;
	return Response.json({ err: index >= 0 ? m.SR_RULE_INVALID(index + 1, what) : what, problem, index }, { status: 400, headers: NO_STORE });
}

/** The first managed rule a set names that Edge does not run, as a 400. */
export function unknownManagedRule(set: SecurityRuleSet): Response | null {
	const i = set.rules.findIndex((r) => r.threat.kind === "managed_rule" && !isKnownCrsRule(r.threat.ruleId));
	return i >= 0 ? problemResponse(i, "managed_rule") : null;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** SHIELD: identity-aware access — the field a save acknowledges Edge instances that would not enforce its sign-in rules with. */
export const ACK_SIGN_IN_GAPS_FIELD = "acknowledgeSignInGaps";
export const signInGapsDigest = (gaps: readonly SignInGap[]) => sha(`sign-in-gaps\u0000${gapsFingerprint(gaps)}`);

/** SHIELD: the gaps of a rule set against the environment's active Edge instances (an instance list that cannot be read counts as unknown: refused). */
export async function readSignInGaps(databaseConfigId: string, set: SecurityRuleSet, appRoutes: Record<string, string[]>): Promise<SignInGap[]> {
	const { listEdgeInstances } = await import("@/lib/platform/edge/store");
	return signInGaps(set, appRoutes, await listEdgeInstances(databaseConfigId));
}

/** SHIELD: the 409 that names the instances that would not enforce the sign-in rules; the same save with the digest goes ahead. */
export function signInGapsResponse(gaps: SignInGap[]): Response {
	const m = getMessage();
	const instances = gapInstances(gaps);
	return Response.json(
		{ err: m.SR_SIGN_IN_GAPS_REFUSED(instances.length), code: "edge_cannot_enforce_sign_in", gaps, instances, digest: signInGapsDigest(gaps) },
		{ status: 409, headers: NO_STORE }
	);
}

/** What the audit record keeps: counts, ids added, removed and changed, digests — never addresses or paths. */
export function auditSummary(before: SecurityRuleSet, after: SecurityRuleSet): Record<string, unknown> {
	const old = new Map(before.rules.map((r) => [r.id, JSON.stringify(ruleContent(r))]));
	const now = new Map(after.rules.map((r) => [r.id, JSON.stringify(ruleContent(r))]));
	const ids = (list: string[]) => list.slice(0, 40).join(",");
	const moved = after.rules.filter((r, i) => old.has(r.id) && before.rules.findIndex((b) => b.id === r.id) !== i).map((r) => r.id);
	return {
		rulesBefore: before.rules.length,
		rulesAfter: after.rules.length,
		added: ids(after.rules.filter((r) => !old.has(r.id)).map((r) => r.id)),
		removed: ids(before.rules.filter((r) => !now.has(r.id)).map((r) => r.id)),
		changed: ids(after.rules.filter((r) => old.has(r.id) && old.get(r.id) !== now.get(r.id)).map((r) => r.id)),
		reordered: ids(moved),
		digestBefore: sha(JSON.stringify(before)),
		digestAfter: sha(JSON.stringify(after)),
	};
}

const commentOf = (body: unknown) => (body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>)[CHANGE_COMMENT_FIELD] : undefined);

export type Commit = {
	caller: RulesCaller;
	next: SecurityRuleSet;
	body: unknown;
	/** The hash the editor loaded: a save over newer work is refused (409). */
	baseHash?: string;
	change: "updated" | "rolled_back";
	rolledBackFromVersion?: number | null;
};

/** The 409 that asks the person to confirm the setting changes a save makes (the editor shows them and sends the digest back). */
export function confirmResponse(changes: AppSettingChange[]): Response {
	return Response.json(
		{ err: getMessage().SR_CONFIRM_REQUIRED, code: "confirm_setting_changes", settingChanges: changes, digest: settingChangesDigest(changes) },
		{ status: 409, headers: NO_STORE }
	);
}

/**
 * The old custom rules first (import.ts), then guardrails, the setting
 * changes the set needs (409 until confirmed), change control (freeze 423,
 * comment 400, approval 202), then a new version with the confirmed changes
 * written in the same transaction. The answer to send.
 */
export async function commitRuleSet(c: Commit, now = new Date()): Promise<Response> {
	const m = getMessage();
	const { caller } = c;
	const dbId = caller.env.databaseConfigId;
	try {
		await importLegacyRules(dbId, caller.userId);
	} catch (err) {
		// A save on top of rules not yet moved would leave two writers: refused until the import goes through.
		if (err instanceof RuleImportError) return Response.json({ err: m.SR_IMPORT_FAILED, code: "import_failed", problem: err.problem }, { status: 409, headers: NO_STORE });
		throw err;
	}
	// SHIELD: one rules engine — the old response rules too: a save on top of rules not moved yet would leave two writers.
	try {
		const { importResponseRules } = await import("./threshold");
		await importResponseRules(dbId, caller.userId);
	} catch (err) {
		const { ThresholdImportError } = await import("./threshold");
		if (err instanceof ThresholdImportError) return Response.json({ err: m.SR_IMPORT_FAILED, code: "import_failed", problem: err.problem }, { status: 409, headers: NO_STORE });
		throw err;
	}
	const current: StoredRuleSet = await getRuleSet(dbId);
	if (c.baseHash !== undefined && c.baseHash !== current.hash) return Response.json({ err: m.SR_STALE, code: "stale" }, { status: 409, headers: NO_STORE });
	// SHIELD: one rules engine — without policies.manage, only threshold rules may change.
	if (!caller.canManage && !(caller.canManageThreshold && onlyThresholdChanged(current.set, c.next))) {
		return Response.json({ err: m.SR_THRESHOLD_ONLY_FORBIDDEN, code: "every_time_forbidden" }, { status: 403, headers: NO_STORE });
	}
	const next = stampChanges(current.set, c.next, caller.userId, now);
	const refused = checkGuardrails(next, await consoleAddresses(caller.organisationId, now), caller.callerAddress, current.set);
	if (refused) {
		return Response.json({ err: m.SR_GUARDRAIL(refused.index + 1, m.SR_GUARDRAILS[refused.reason]), code: "guardrail", reason: refused.reason, index: refused.index }, { status: 400, headers: NO_STORE });
	}
	if (ruleSetHash(next) === current.hash) return Response.json({ version: current.version, hash: current.hash, unchanged: true }, { headers: NO_STORE });

	const pending = await pendingSettingChanges(dbId, next, current, now);
	if (!pending) return Response.json({ err: m.SR_SETTINGS_UNKNOWN, code: "settings_unknown" }, { status: 503, headers: NO_STORE });
	const { changes, appRoutes } = pending;
	// SHIELD: identity-aware access — a sign-in rule an Edge instance would not enforce is saved only once acknowledged.
	const gaps = await readSignInGaps(dbId, next, appRoutes);
	const gapsDigest = gaps.length ? signInGapsDigest(gaps) : null;
	if (gapsDigest && (c.body as Record<string, unknown> | null)?.[ACK_SIGN_IN_GAPS_FIELD] !== gapsDigest) return signInGapsResponse(gaps);
	// No setting is overridden without the person saving seeing exactly what changes and saying yes.
	if (!confirmed(c.body, changes)) return confirmResponse(changes);

	const [stopped, context] = await checkChange(caller.organisationId, caller.userId, commentOf(c.body));
	if (stopped) return stopped;
	const settingChanges = changes.map(({ app, attack, from, to }) => ({ app, attack, from, to }));

	if (context.control.requireApproval) {
		try {
			const row = await submitChange({
				organisationId: caller.organisationId,
				projectId: caller.env.projectId,
				databaseConfigId: dbId,
				targetType: "security_rules",
				targetId: dbId,
				operation: c.change === "rolled_back" ? "revert" : "update",
				revertOfVersion: c.rolledBackFromVersion ?? null,
				title: m.SR_CHANGE_TITLE,
				payload: JSON.stringify({ set: next, appRoutes, change: c.change, rolledBackFromVersion: c.rolledBackFromVersion ?? null, settingChanges, settingDigest: settingChangesDigest(changes) }),
				baseHash: current.hash,
				diff: ruleSetDiff(current.set, next),
				authorUserId: caller.userId,
				comment: context.comment,
			});
			return await submittedResponse(row, caller.principal);
		} catch (err) {
			if (err instanceof ChangeControlError) return Response.json({ err: err.message, code: err.code }, { status: err.status, headers: NO_STORE });
			throw err;
		}
	}
	let saved: StoredRuleSet;
	try {
		saved = await saveRuleSet(
			dbId,
			next,
			appRoutes,
			{
				userId: caller.userId,
				change: c.change,
				source: "direct",
				comment: context.comment,
				rolledBackFromVersion: c.rolledBackFromVersion ?? null,
				baseHash: current.hash,
			},
			settingChanges.length ? (tx) => applySettingChanges(tx, dbId, settingChanges, caller.userId) : undefined
		);
	} catch (err) {
		if (err instanceof StaleRuleSetError) return Response.json({ err: m.SR_STALE, code: "stale" }, { status: 409, headers: NO_STORE });
		throw err;
	}
	await recordAuditEvent({
		action: c.change === "rolled_back" ? "security_rules.rollback" : "security_rules.update",
		category: "change",
		targetType: "environment",
		targetId: dbId,
		metadata: {
			tenantId: dbId,
			version: saved.version,
			...(c.rolledBackFromVersion ? { rolledBackFromVersion: c.rolledBackFromVersion } : {}),
			...auditSummary(current.set, next),
			// The settings the person confirmed overriding, written with this version.
			...(settingChanges.length ? { settingChanges: settingChangesLine(settingChanges), settingChangesConfirmed: true } : {}),
			// SHIELD: the Edge instances the person acknowledged would not enforce the sign-in rules.
			...(gaps.length ? { signInGapsAcknowledged: gapInstances(gaps).length, signInGapRules: gaps.map((g) => g.ruleId).slice(0, 40).join(",") } : {}),
		},
	}).catch(() => undefined);
	return Response.json({ version: saved.version, hash: saved.hash, ...(settingChanges.length ? { settingChanges } : {}) }, { headers: NO_STORE });
}
