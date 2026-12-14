import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { StaleChangeError } from "./hash";
import type { PendingRow, Target } from "./store";

// SHIELD: change control — applying an approved change to an environment's
// security rule set (Security → Application security → Rules). Its own
// module, loaded only when one is approved.
//
// The payload is { set, appRoutes, change, rolledBackFromVersion }: the whole
// rule set as validated when it was submitted. It is validated again (it
// must come back with the same hash), the guardrails are checked again
// against the organization's people as they are now, its environment must
// still be a project's of the organization, and it applies only while the
// rule set in force is still the one it was made against.
//
// It also carries the RASP setting changes the author confirmed (an app's
// custom-rule mode raised to block, rules/overrides.ts). They are worked out
// again on approval and must be the same ones, or the change is no longer
// valid; they are written in the same transaction as the version.

type Payload = {
	set: import("@/lib/security/rules/model").SecurityRuleSet;
	appRoutes: Record<string, string[]>;
	change: "updated" | "rolled_back";
	rolledBackFromVersion: number | null;
	settingChanges: { app: string; attack: import("@/lib/security/rasp/types").RaspAttackType; from: import("@/lib/security/rasp/types").RaspMode; to: import("@/lib/security/rasp/types").RaspMode }[];
	settingDigest: string | null;
};

async function payloadOf(text: string): Promise<Payload | null> {
	const { parseRuleSet } = await import("@/lib/security/rules/model");
	const { ruleSetHash, storedAppRoutes } = await import("@/lib/security/rules/store");
	let raw: Record<string, unknown>;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object") return null;
	const parsed = parseRuleSet(raw.set, () => "invalid-id-missing");
	if (!parsed.ok || ruleSetHash(parsed.set) !== ruleSetHash(raw.set as Payload["set"])) return null;
	const change = raw.change === "rolled_back" ? "rolled_back" : "updated";
	const from = typeof raw.rolledBackFromVersion === "number" && Number.isInteger(raw.rolledBackFromVersion) ? raw.rolledBackFromVersion : null;
	const { isRaspAttackType, isRaspMode } = await import("@/lib/security/rasp/types");
	const settingChanges = (Array.isArray(raw.settingChanges) ? raw.settingChanges : []).slice(0, 400).filter(
		(c): c is Payload["settingChanges"][number] => !!c && typeof c === "object" && typeof c.app === "string" && isRaspAttackType(c.attack) && isRaspMode(c.to) && isRaspMode(c.from)
	);
	const settingDigest = typeof raw.settingDigest === "string" ? raw.settingDigest : null;
	return { set: parsed.set, appRoutes: storedAppRoutes(raw.appRoutes), change, rolledBackFromVersion: from, settingChanges, settingDigest };
}

async function environment(row: PendingRow) {
	if (!row.databaseConfigId || !row.projectId || row.targetId !== row.databaseConfigId) return null;
	const config = await prisma.databaseConfig.findUnique({ where: { id: row.databaseConfigId }, select: { projectId: true, project: { select: { organisationId: true } } } });
	return config && config.projectId === row.projectId && config.project?.organisationId === row.organisationId ? config : null;
}

export const securityRulesTarget: Target = {
	async validate(row) {
		if (!(await environment(row))) throw new StaleChangeError();
		const payload = await payloadOf(row.payload);
		if (!payload) return getMessage().CHANGE_NO_LONGER_VALID;
		const { checkGuardrails } = await import("@/lib/security/rules/guardrails");
		const { consoleAddresses } = await import("@/lib/platform/response-rules/store");
		const { getRuleSet } = await import("@/lib/security/rules/store");
		const current = await getRuleSet(row.databaseConfigId!);
		const refused = checkGuardrails(payload.set, await consoleAddresses(row.organisationId), null, current.set);
		if (refused) return getMessage().SR_GUARDRAIL(refused.index + 1, getMessage().SR_GUARDRAILS[refused.reason]);
		// The setting changes the author confirmed must still be exactly the ones this set needs.
		const { pendingSettingChanges } = await import("@/lib/security/rules/read");
		const { settingChangesDigest } = await import("@/lib/security/rules/overrides");
		const pending = await pendingSettingChanges(row.databaseConfigId!, payload.set, current);
		if (!pending) return getMessage().SR_SETTINGS_UNKNOWN;
		const digest = pending.changes.length ? settingChangesDigest(pending.changes) : null;
		return digest === (payload.settingChanges.length ? payload.settingDigest : null) ? null : getMessage().CHANGE_NO_LONGER_VALID;
	},
	async apply(tx, row, approverUserId) {
		const { writeVersion, StaleRuleSetError } = await import("@/lib/security/rules/store");
		const payload = (await payloadOf(row.payload))!;
		try {
			const written = await writeVersion(tx, row.databaseConfigId!, payload.set, payload.appRoutes, {
				userId: row.authorUserId,
				change: payload.change,
				source: "approval",
				comment: row.comment,
				approvedByUserId: approverUserId,
				rolledBackFromVersion: payload.rolledBackFromVersion,
				baseHash: row.baseHash,
			});
			if (payload.settingChanges.length) {
				const { applySettingChanges } = await import("@/lib/security/rules/overrides");
				await applySettingChanges(tx, row.databaseConfigId!, payload.settingChanges, row.authorUserId);
			}
			return written;
		} catch (err) {
			if (err instanceof StaleRuleSetError) throw new StaleChangeError();
			throw err;
		}
	},
	async after(row, applied) {
		const { invalidateDelivery } = await import("@/lib/platform/response-rules/delivery-cache");
		invalidateDelivery(row.databaseConfigId!);
		const version = (applied as { version?: number } | null)?.version ?? null;
		const payload = await payloadOf(row.payload);
		const { settingChangesLine } = await import("@/lib/security/rules/overrides");
		const changes = payload?.settingChanges ?? [];
		await recordAuditEvent({
			action: "security_rules.update",
			category: "change",
			targetType: "environment",
			targetId: row.databaseConfigId!,
			metadata: { tenantId: row.databaseConfigId, version, approvedChange: row.id, ...(changes.length ? { settingChanges: settingChangesLine(changes), settingChangesConfirmed: true } : {}) },
		}).catch(() => undefined);
	},
};
