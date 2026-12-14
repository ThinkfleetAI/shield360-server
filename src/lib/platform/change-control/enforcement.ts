import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import type { Principal } from "@/lib/rbac/permissions";
import {
	type EnforcementSettings,
	parseEnforcementSettings,
	storedEnforcementSettings,
} from "@/lib/platform/collector/enforcement-settings";
import { ensureOrganisationPolicy, environmentOf, getEnvironmentOverrides } from "@/lib/platform/collector/enforcement-store";
// SHIELD: policy targeting — a directory group's or a person's settings.
import { getTargetOverrides, targetIdOf } from "@/lib/platform/collector/enforcement-target-store";
import type { TargetKind } from "@/lib/platform/collector/enforcement-targets";
import { ORGANISATION_SCOPE, scopeKeyOf, settingsHashOf } from "@/lib/platform/collector/enforcement-versions";
import { diffValues } from "./diff";
import { configHash } from "./hash";
import { checkChange } from "./settings";
import { ChangeControlError, submitChange, submittedResponse } from "./store";
import { CHANGE_COMMENT_FIELD, CHANGE_LIMITS, type DiffEntry, type PolicyVersionView } from "./types";

// SHIELD: change control for the enforcement policy — what the organisation
// policy, environment override and revert routes call before they save:
// a freeze stops the change (423), a missing required comment refuses it
// (400), and when approval is required it becomes a pending change (202).
// Otherwise the route saves as it always did, with the comment on the version.

export type EnforcementTarget =
	| { type: "enforcement_policy" }
	| { type: "enforcement_override"; databaseConfigId: string; projectId: string | null; title: string }
	| { type: "enforcement_target"; kind: TargetKind; targetKey: string; title: string };

export type EnforcementChange = {
	principal: Principal;
	organisationId: string;
	/** The request body: the comment travels beside the settings. */
	body: unknown;
	target: EnforcementTarget;
	next: EnforcementSettings;
	operation?: "update" | "revert";
	revertOfVersion?: number | null;
	/** For a revert, the comment when the body has none. */
	comment?: string;
};

const commentOf = (body: unknown) =>
	body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>)[CHANGE_COMMENT_FIELD] : undefined;

/** The response to send (frozen, refused, or submitted for approval), or the comment for a direct save. */
export async function gateEnforcementChange(change: EnforcementChange): Promise<{ response: Response } | { comment: string }> {
	const [stopped, context] = await checkChange(change.organisationId, change.principal.userId, commentOf(change.body) ?? change.comment);
	if (stopped) return { response: stopped };
	if (!context.control.requireApproval) return { comment: context.comment };
	const target = change.target;
	const before =
		target.type === "enforcement_policy"
			? (await ensureOrganisationPolicy(change.organisationId)).settings
			: target.type === "enforcement_target"
				? (await getTargetOverrides(change.organisationId, target.kind, target.targetKey)).overrides
				: (await getEnvironmentOverrides(target.databaseConfigId)).overrides;
	const diff = diffValues(before, change.next);
	try {
		const row = await submitChange({
			organisationId: change.organisationId,
			projectId: target.type === "enforcement_override" ? target.projectId : null,
			databaseConfigId: target.type === "enforcement_override" ? target.databaseConfigId : null,
			targetType: target.type,
			targetId:
				target.type === "enforcement_override"
					? target.databaseConfigId
					: target.type === "enforcement_target"
						? targetIdOf(target.kind, target.targetKey)
						: change.organisationId,
			operation: change.operation ?? "update",
			revertOfVersion: change.revertOfVersion ?? null,
			title: target.type === "enforcement_policy" ? "" : target.title,
			// Exactly what a direct save would write.
			payload: JSON.stringify(change.next),
			baseHash: configHash(before),
			diff,
			authorUserId: change.principal.userId,
			comment: context.comment,
		});
		return { response: await submittedResponse(row, change.principal) };
	} catch (err) {
		if (err instanceof ChangeControlError) return { response: Response.json({ err: err.message, code: err.code }, { status: err.status }) };
		throw err;
	}
}

// ------------------------------------------------------------- history

type VersionRow = {
	id: string;
	organisationId: string;
	scopeKey: string;
	databaseConfigId: string | null;
	version: number;
	settings: string;
	hash: string;
	change: string;
	source: string;
	comment: string;
	changedByUserId: string | null;
	approvedByUserId: string | null;
	revertedFromVersion: number | null;
	createdAt: Date;
};

/**
 * The versions of one scope (the organisation's policy, or one environment's
 * overrides), newest first, each with what changed from the one before and
 * whether it is what applies now.
 */
export async function listEnforcementVersions(organisationId: string, databaseConfigId: string | null): Promise<PolicyVersionView[]> {
	const scopeKey = scopeKeyOf(databaseConfigId);
	// One more than shown, so the oldest shown still has a version to compare with.
	const rows = (await prisma.enforcementPolicyVersion.findMany({
		where: { organisationId, scopeKey },
		orderBy: { version: "desc" },
		take: CHANGE_LIMITS.versionsShown + 1,
	})) as VersionRow[];
	const live = databaseConfigId
		? settingsHashOf((await getEnvironmentOverrides(databaseConfigId)).overrides)
		: settingsHashOf((await ensureOrganisationPolicy(organisationId)).settings);
	const ids = Array.from(new Set(rows.flatMap((r) => [r.changedByUserId, r.approvedByUserId]).filter((id): id is string => !!id)));
	const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }) : [];
	const emails = new Map(users.map((u) => [u.id, u.email]));
	const shown = rows.slice(0, CHANGE_LIMITS.versionsShown);
	return shown.map((row, i) => {
		const previous = rows[i + 1];
		const diff: DiffEntry[] = diffValues(previous ? storedEnforcementSettings(previous.settings) : null, storedEnforcementSettings(row.settings));
		return {
			id: row.id,
			version: row.version,
			change: row.change,
			source: row.source,
			comment: row.comment,
			changedBy: (row.changedByUserId && emails.get(row.changedByUserId)) || null,
			approvedBy: (row.approvedByUserId && emails.get(row.approvedByUserId)) || null,
			revertedFromVersion: row.revertedFromVersion,
			createdAt: row.createdAt.toISOString(),
			diff,
			current: row.hash === live,
		};
	});
}

export type RevertSource = {
	row: VersionRow;
	settings: EnforcementSettings;
	/** SHIELD: policy targeting — group and person versions are not reverted from here. */
	target: Exclude<EnforcementTarget, { type: "enforcement_target" }>;
};

const VERSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A version of the organisation's policy or of one of its environments'
 * overrides to restore, validated as a save would be. 404 for an id that is
 * malformed or another organisation's; 409 when it no longer validates or
 * its environment has gone.
 */
export async function revertSource(organisationId: string, id: string): Promise<RevertSource> {
	const m = getMessage();
	if (!VERSION_ID.test(id)) throw new ChangeControlError(m.POLICY_VERSION_NOT_FOUND, 404);
	const row = (await prisma.enforcementPolicyVersion.findFirst({ where: { id, organisationId } })) as VersionRow | null;
	if (!row) throw new ChangeControlError(m.POLICY_VERSION_NOT_FOUND, 404);
	const organisationScope = row.scopeKey === ORGANISATION_SCOPE;
	let raw: unknown;
	try {
		raw = JSON.parse(row.settings);
	} catch {
		raw = undefined;
	}
	const parsed = parseEnforcementSettings(raw, { complete: organisationScope });
	if (!parsed.ok) throw new ChangeControlError(m.POLICY_VERSION_NO_LONGER_VALID, 409, "invalid");
	if (organisationScope) return { row, settings: parsed.settings, target: { type: "enforcement_policy" } };
	const env = row.databaseConfigId ? await environmentOf(row.databaseConfigId) : null;
	if (!env?.project || env.project.organisationId !== organisationId) throw new ChangeControlError(m.POLICY_VERSION_NO_LONGER_VALID, 409, "environment_gone");
	return {
		row,
		settings: parsed.settings,
		target: { type: "enforcement_override", databaseConfigId: env.id, projectId: env.project.id, title: `${env.project.name} / ${env.environment}` },
	};
}
