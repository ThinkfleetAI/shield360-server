import { planRetentionDays } from "@/lib/billing/plan-retention";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { resetCollectionLookupCache } from "@/lib/platform/collector/overrides";
import { syncRetentionToCollector } from "@/lib/platform/ingest/sync";
import {
	type DataRetentionOverride,
	type DataRetentionSettings,
	effectiveRetention,
	isSecretKind,
	keptKinds,
	parseDataRetention,
	type PersonalKind,
	type RetentionKey,
	storesContent,
	validateRetentionOverride,
	widenedKeys,
} from "@/lib/platform/retention/model";
import {
	environmentsWithRetention,
	getEnvironmentRetentionOverride,
	getOrganisationRetention,
	readContentPolicy,
	resetContentPolicyCache,
	saveEnvironmentRetentionOverride,
	saveOrganisationRetention,
} from "@/lib/platform/retention/store";
// SHIELD: log retention — how long the trace and log tables keep rows.
import {
	DEFAULT_LOG_RETENTION_HOURS,
	effectiveLogRetentionHours,
	EU_AI_ACT_LOG_RETENTION_DAYS,
	LOG_KEEPING_EU_ROLES,
	LOG_RETENTION_TABLES,
	type LogRetentionEnvironment,
	type LogRetentionPreview,
	meetsEuLogRetention,
	parseLogRetention,
	previewLogRetention,
	validateLogRetentionOverride,
} from "@/lib/platform/retention/log-retention";
import { applyLogRetention, type LogRetentionOutcome } from "@/lib/platform/retention/log-retention-apply";
import { aiSecurityRetentionView } from "@/lib/platform/retention/ai-security-retention-store";
import { environmentLogRetentionOverrides, getOrganisationLogRetention, saveEnvironmentLogRetention, saveOrganisationLogRetention } from "@/lib/platform/retention/store";
import { rawRetentionMs } from "@/lib/platform/otlp/retention";
// SHIELD: runtime protection retention — how long the RASP tables keep rows.
import {
	effectiveRaspRetention,
	organisationRaspDays,
	parseRaspRetention,
	RASP_RETENTION_DEFAULT_DAYS,
	RASP_RETENTION_MAX_DAYS,
	type RaspRetention,
	type RaspRetentionDays,
	shortenedRaspPeriods,
	validateRaspRetentionOverride,
} from "@/lib/platform/retention/rasp-retention";
import { purgeShortenedRasp, type RaspPurgeOutcome } from "@/lib/platform/retention/rasp-retention-apply";
import { environmentRaspRetentionOverrides, getOrganisationRaspRetention, saveEnvironmentRaspRetention, saveOrganisationRaspRetention } from "@/lib/platform/retention/store";
import prisma from "@/lib/prisma";
import { allowsOrganisationWide, currentPrincipal, type Principal } from "@/lib/rbac/permissions";
// SHIELD: content capture — request and response contents Edge captures.
import { captureView } from "@/lib/platform/capture/store";
import { DEFAULT_CONTENT_CAPTURE, MAX_CAPTURE_BODY_BYTES, MAX_CREDENTIAL_DAYS } from "@/lib/platform/capture/model";
import { entitled } from "@/lib/rbac/entitlements";

// SHIELD: data retention — the API behind Settings → Data retention.
//
//   GET  /api/data-retention                    the organisation's setting, its
//                                               environments and what applies to each
//   PUT  /api/data-retention                    replace the organisation's setting
//   PUT  /api/data-retention/environments/{id}  one environment's override (stricter only)
//   GET  /api/data-retention/current            what applies to the caller's current
//                                               environment (the header indicator)
//
// The setting is the organisation's, so changes check the organisation role
// alone (data_retention.manage is organisation-level): a project role cannot
// widen it. Turning anything on that stores more needs `confirm: true`, which
// the screen sends after showing what will be stored. Every change is
// audited with what it was and what it became; there is never content in it.

const MANAGE = "data_retention.manage";
const KEEP_SECRETS = "data_retention.keep_secrets";
// SHIELD: content capture — keeping captured credentials. Owner-only by default.
const KEEP_CREDENTIALS = "data_retention.keep_credentials";

/**
 * SHIELD: sensitive-value reveal — kinds a change starts keeping while
 * personal data stays masked. (Turning masking off altogether is the older
 * switch and keeps every kind; it is confirmed like any other widening.)
 */
function newlyKeptKinds(before: DataRetentionSettings, after: DataRetentionSettings): PersonalKind[] {
	if (!after.maskPii) return [];
	const was = keptKinds(before);
	return keptKinds(after).filter((kind) => !was.includes(kind));
}

/**
 * Keeping a kind needs the plan feature for it (hosted SaaS; self-hosted
 * always includes it) and, for card numbers, the owner-level permission.
 * Throws the refusal.
 */
async function gateKeptKinds(principal: Principal, kinds: PersonalKind[], request?: Request): Promise<void> {
	if (!kinds.length) return;
	const secrets = kinds.some(isSecretKind);
	if (secrets && !allowsOrganisationWide(principal, KEEP_SECRETS)) {
		throw new RetentionRouteError(getMessage().DATA_RETENTION_KEEP_SECRETS_FORBIDDEN, 403);
	}
	const personal = kinds.some((kind) => !isSecretKind(kind));
	for (const feature of [...(personal ? ["sensitive_value_reveal"] : []), ...(secrets ? ["secret_value_reveal"] : [])]) {
		const refused = await entitled(feature, request);
		if (refused) throw refused;
	}
}
export const NO_STORE = { "Cache-Control": "private, no-store" };

export class RetentionRouteError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly extra: Record<string, unknown> = {}
	) {
		super(message);
	}
}

export function retentionError(err: unknown): Response {
	// SHIELD: sensitive-value reveal — a plan refusal (402) passes through as made.
	if (err instanceof Response) return err;
	if (err instanceof RetentionRouteError) return Response.json({ err: err.message, ...err.extra }, { status: err.status });
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
}

export async function placeCaller(request: Request): Promise<{ principal: Principal; organisationId: string }> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new RetentionRouteError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new RetentionRouteError(m.DATA_RETENTION_NO_ORGANISATION, 403);
	return { principal, organisationId: principal.organisationId };
}

export async function retentionView(principal: Principal, organisationId: string) {
	const organisation = await getOrganisationRetention(organisationId);
	const environments = await environmentsWithRetention(organisationId, organisation.settings);
	return {
		organisation: organisation.settings,
		noticeSince: organisation.noticeSince ? organisation.noticeSince.toISOString() : null,
		updatedAt: organisation.updatedAt ? organisation.updatedAt.toISOString() : null,
		environments,
		canEdit: allowsOrganisationWide(principal, MANAGE),
		// SHIELD: sensitive-value reveal — whether this person may start keeping card numbers.
		canKeepSecrets: allowsOrganisationWide(principal, KEEP_SECRETS),
		logRetention: await logRetentionView(organisationId, environments),
		raspRetention: await raspRetentionView(organisationId, environments),
		// SHIELD: AI app security — how long findings are kept.
		aiSecurityRetention: await aiSecurityRetentionView(organisationId, environments),
		// SHIELD: content capture — what is captured, and whether this person may start keeping credentials.
		contentCapture: {
			...(await captureView(organisationId, environments)),
			canKeepCredentials: allowsOrganisationWide(principal, KEEP_CREDENTIALS),
			defaults: DEFAULT_CONTENT_CAPTURE,
			maxBodyBytes: MAX_CAPTURE_BODY_BYTES,
			maxCredentialDays: MAX_CREDENTIAL_DAYS,
		},
	};
}

async function environmentIdsOf(organisationId: string): Promise<string[]> {
	const configs = await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } });
	return configs.map((c) => c.id);
}

function afterChange(ids: string[]) {
	resetContentPolicyCache();
	for (const id of ids) resetCollectionLookupCache(id);
}

/** Replaces the organisation's setting. */
export async function updateOrganisationRetention(principal: Principal, organisationId: string, body: unknown, request?: Request) {
	const m = getMessage();
	const input = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
	const before = (await getOrganisationRetention(organisationId)).settings;
	// SHIELD: activity provenance — a client that predates "Actions (tokenized)"
	// sends no storeActions: it keeps what the organisation has.
	const raw = (input.settings ?? input) as Record<string, unknown>;
	let sent = raw && typeof raw === "object" && !Array.isArray(raw) && raw.storeActions === undefined ? { ...raw, storeActions: before.storeActions } : raw;
	// SHIELD: sensitive-value reveal — likewise a client that predates kept kinds keeps the organisation's.
	if (sent && typeof sent === "object" && !Array.isArray(sent) && sent.keepKinds === undefined) sent = { ...sent, keepKinds: before.keepKinds ?? [] };
	const parsed = parseDataRetention(sent);
	if (!parsed.ok) throw new RetentionRouteError(m.DATA_RETENTION_INVALID, 400);
	const newKinds = newlyKeptKinds(before, parsed.value);
	await gateKeptKinds(principal, newKinds, request);
	const widened = widenedKeys(before, parsed.value);
	if ((widened.length || newKinds.length) && input.confirm !== true) {
		throw new RetentionRouteError(m.DATA_RETENTION_CONFIRM_REQUIRED, 409, { confirm: widened, confirmKinds: newKinds });
	}
	const saved = await saveOrganisationRetention(organisationId, parsed.value, principal.userId);
	const ids = await environmentIdsOf(organisationId);
	afterChange(ids);
	const changed = changedKeys(before, saved.settings);
	if (changed.length) {
		await recordAuditEvent({
			action: "data_retention.update",
			category: "change",
			targetType: "data_retention_policy",
			targetId: organisationId,
			metadata: { changed, before, after: saved.settings, confirmed: widened.length > 0 || newKinds.length > 0 },
		}).catch(() => undefined);
	}
	await syncRetentionToCollector(ids);
	return retentionView(principal, organisationId);
}

/** Replaces one environment's override. */
export async function updateEnvironmentRetention(principal: Principal, organisationId: string, databaseConfigId: string, body: unknown) {
	const m = getMessage();
	if (typeof databaseConfigId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(databaseConfigId)) {
		throw new RetentionRouteError(m.DATA_RETENTION_ENVIRONMENT_NOT_FOUND, 404);
	}
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
	if (config?.project?.organisationId !== organisationId) throw new RetentionRouteError(m.DATA_RETENTION_ENVIRONMENT_NOT_FOUND, 404);
	const organisation = (await getOrganisationRetention(organisationId)).settings;
	const input = (body && typeof body === "object" && !Array.isArray(body) ? body : null) as Record<string, unknown> | null;
	const result = validateRetentionOverride(input ? (input.override ?? input) : input, organisation);
	if (!result.ok) {
		throw new RetentionRouteError(result.reason === "widens" ? m.DATA_RETENTION_OVERRIDE_WIDENS(result.key || "") : m.DATA_RETENTION_OVERRIDE_INVALID, 400);
	}
	const { override: before } = await getEnvironmentRetentionOverride(databaseConfigId);
	const saved = await saveEnvironmentRetentionOverride(databaseConfigId, result.value, principal.userId);
	afterChange([databaseConfigId]);
	const effectiveBefore = effectiveRetention(organisation, before);
	const effectiveAfter = effectiveRetention(organisation, saved);
	const changed = changedKeys(effectiveBefore, effectiveAfter);
	if (changed.length || JSON.stringify(before) !== JSON.stringify(saved)) {
		await recordAuditEvent({
			action: "data_retention.override.update",
			category: "change",
			targetType: "data_retention_override",
			targetId: databaseConfigId,
			metadata: { tenantId: databaseConfigId, changed, before: overrideForAudit(before), after: overrideForAudit(saved) },
		}).catch(() => undefined);
	}
	await syncRetentionToCollector([databaseConfigId]);
	return retentionView(principal, organisationId);
}

// ---------------------------------------------------------------------------
// SHIELD: log retention.
//
//   PUT /api/data-retention/log-retention                    the organisation's period
//                                                            ({ preset } or { days })
//   PUT /api/data-retention/environments/{id}/log-retention  one environment's shorter one
//
// Changing how long logs are kept changes what is deleted and when, either
// way, so every change needs `confirm: true`; without it the answer is 409
// with what the change would do (the tables, each environment's period before
// and after, how much more the tables would hold), which the screen shows.
// The new period is applied to each environment's ClickHouse tables at once
// (log-retention-apply.ts) and audited with the periods before and after.

type EnvironmentRow = Awaited<ReturnType<typeof environmentsWithRetention>>[number];

export type LogRetentionEnvironmentView = LogRetentionEnvironment & {
	effectiveHours: number;
	/** The environment records an EU AI Act role that keeps logs. */
	euRole: boolean;
	meetsEuAiAct: boolean;
};

/** How long the tables keep logs now: the shorter of the traces and the log events. */
async function appliedLogHours(databaseConfigId: string): Promise<number | null | undefined> {
	try {
		const kept = await rawRetentionMs(databaseConfigId);
		const limits = [kept.traces, kept.logs].filter((ms): ms is number => typeof ms === "number");
		return limits.length ? Math.round(Math.min(...limits) / 3_600_000) : null;
	} catch {
		return undefined;
	}
}

async function euRolesByEnvironment(ids: string[]): Promise<Set<string>> {
	if (!ids.length) return new Set();
	try {
		const rows = await prisma.euAiActProfile.findMany({ where: { databaseConfigId: { in: ids } }, select: { databaseConfigId: true, roles: true } });
		return new Set((rows || []).filter((r) => (r.roles || []).some((role: string) => LOG_KEEPING_EU_ROLES.includes(role))).map((r) => r.databaseConfigId));
	} catch {
		return new Set();
	}
}

async function logEnvironments(organisationId: string, environments: Pick<EnvironmentRow, "databaseConfigId" | "name" | "projectName">[], withApplied: boolean) {
	const ids = environments.map((e) => e.databaseConfigId);
	const [organisationDays, overrides] = await Promise.all([getOrganisationLogRetention(organisationId), environmentLogRetentionOverrides(ids)]);
	const applied = withApplied ? await Promise.all(ids.map((id) => appliedLogHours(id))) : ids.map(() => undefined);
	const rows: LogRetentionEnvironment[] = environments.map((e, i) => ({
		databaseConfigId: e.databaseConfigId,
		name: e.name,
		projectName: e.projectName,
		overrideDays: overrides.get(e.databaseConfigId) ?? null,
		appliedHours: applied[i],
	}));
	return { organisationDays, rows };
}

export async function logRetentionView(organisationId: string, environments: Pick<EnvironmentRow, "databaseConfigId" | "name" | "projectName">[]) {
	const { organisationDays, rows } = await logEnvironments(organisationId, environments, true);
	const roles = await euRolesByEnvironment(rows.map((r) => r.databaseConfigId));
	const views: LogRetentionEnvironmentView[] = rows.map((r) => {
		const effectiveHours = effectiveLogRetentionHours(organisationDays, r.overrideDays);
		const kept = r.appliedHours === undefined ? effectiveHours : r.appliedHours;
		return { ...r, effectiveHours, euRole: roles.has(r.databaseConfigId), meetsEuAiAct: meetsEuLogRetention(kept) };
	});
	return {
		organisationDays,
		// SHIELD: plans — the most the plan keeps, or null when it does not limit it.
		planDays: await planRetentionDays(organisationId),
		defaultHours: DEFAULT_LOG_RETENTION_HOURS,
		euAiActDays: EU_AI_ACT_LOG_RETENTION_DAYS,
		tables: LOG_RETENTION_TABLES.map((t) => t.table),
		environments: views,
		// The EU AI Act check is a gap where a role that keeps logs is recorded.
		suggestEuAiAct: views.some((v) => v.euRole && !v.meetsEuAiAct),
	};
}

function confirmOrThrow(preview: LogRetentionPreview, confirm: unknown) {
	if (preview.changes && confirm !== true) throw new RetentionRouteError(getMessage().LOG_RETENTION_CONFIRM_REQUIRED, 409, { preview });
}

const appliedForAudit = (outcomes: LogRetentionOutcome[]) =>
	outcomes.map((o) => ({ tenantId: o.databaseConfigId, hours: o.hours, ok: o.ok, tables: o.tables.map((t) => ({ table: t.table, status: t.status, beforeHours: t.beforeHours ?? null })) }));

/** Sets the organisation's log period (a preset or a number of days) and applies it to every environment. */
export async function updateOrganisationLogRetention(principal: Principal, organisationId: string, body: unknown) {
	const m = getMessage();
	const parsed = parseLogRetention(body);
	if (!parsed.ok) throw new RetentionRouteError(m.LOG_RETENTION_INVALID, 400);
	// SHIELD: plans — a period the plan does not include is refused, with the way to more.
	const planDays = await planRetentionDays(organisationId);
	if (planDays !== null && parsed.value !== null && parsed.value > planDays) throw new RetentionRouteError(m.LOG_RETENTION_ABOVE_PLAN(planDays), 400, { planDays });
	const input = body as Record<string, unknown>;
	const organisation = await getOrganisationRetention(organisationId);
	const environments = await environmentsWithRetention(organisationId, organisation.settings);
	const { organisationDays: before, rows } = await logEnvironments(organisationId, environments, true);
	const preview = previewLogRetention(before, parsed.value, rows);
	// Nothing would change, here or in the tables: nothing to save or record.
	if (!preview.changes) return { ...(await retentionView(principal, organisationId)), applied: [] as LogRetentionOutcome[] };
	confirmOrThrow(preview, input.confirm);
	const after = await saveOrganisationLogRetention(organisationId, parsed.value, principal.userId);
	const outcomes: LogRetentionOutcome[] = [];
	for (const row of preview.environments) {
		// Every environment, even one whose period did not change: its tables may not have it yet.
		outcomes.push(await applyLogRetention(row.databaseConfigId, row.afterHours));
	}
	await recordAuditEvent({
		action: "data_retention.log_retention.update",
		category: "change",
		targetType: "data_retention_policy",
		targetId: organisationId,
		metadata: {
			preset: parsed.preset,
			before: { days: before, hours: preview.beforeHours },
			after: { days: after, hours: preview.afterHours },
			environments: preview.environments.map((e) => ({ tenantId: e.databaseConfigId, beforeHours: e.beforeHours, afterHours: e.afterHours, narrowed: e.narrowed })),
			applied: appliedForAudit(outcomes),
		},
	}).catch(() => undefined);
	return { ...(await retentionView(principal, organisationId)), applied: outcomes };
}

/** Sets one environment's shorter log period, or clears it, and applies it. */
export async function updateEnvironmentLogRetention(principal: Principal, organisationId: string, databaseConfigId: string, body: unknown) {
	const m = getMessage();
	if (typeof databaseConfigId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(databaseConfigId)) {
		throw new RetentionRouteError(m.DATA_RETENTION_ENVIRONMENT_NOT_FOUND, 404);
	}
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { name: true, project: { select: { organisationId: true, name: true } } } });
	if (config?.project?.organisationId !== organisationId) throw new RetentionRouteError(m.DATA_RETENTION_ENVIRONMENT_NOT_FOUND, 404);
	const organisationDays = await getOrganisationLogRetention(organisationId);
	const result = validateLogRetentionOverride(body, organisationDays);
	if (!result.ok) throw new RetentionRouteError(result.reason === "widens" ? m.LOG_RETENTION_OVERRIDE_WIDENS : m.LOG_RETENTION_INVALID, 400);
	const beforeDays = (await environmentLogRetentionOverrides([databaseConfigId])).get(databaseConfigId) ?? null;
	const beforeHours = effectiveLogRetentionHours(organisationDays, beforeDays);
	const afterHours = effectiveLogRetentionHours(organisationDays, result.value);
	const appliedHours = await appliedLogHours(databaseConfigId);
	const changes = beforeHours !== afterHours || beforeDays !== result.value || (appliedHours !== undefined && appliedHours !== afterHours);
	if (changes && (body as Record<string, unknown>).confirm !== true) {
		const env = { databaseConfigId, name: config?.name ?? databaseConfigId, projectName: config?.project?.name ?? null, overrideDays: beforeDays, appliedHours };
		const preview = previewLogRetention(organisationDays, organisationDays, [env]);
		// The organisation's period stays; only this environment's changes.
		preview.environments = [{ ...preview.environments[0], afterHours, narrowed: afterHours < preview.afterHours, deletes: afterHours < (typeof appliedHours === "number" ? appliedHours : beforeHours), meetsEuAiAct: meetsEuLogRetention(afterHours) }];
		preview.changes = true;
		throw new RetentionRouteError(m.LOG_RETENTION_CONFIRM_REQUIRED, 409, { preview });
	}
	const saved = await saveEnvironmentLogRetention(databaseConfigId, result.value, principal.userId);
	const outcome = await applyLogRetention(databaseConfigId, afterHours);
	await recordAuditEvent({
		action: "data_retention.log_retention.override.update",
		category: "change",
		targetType: "data_retention_override",
		targetId: databaseConfigId,
		metadata: {
			tenantId: databaseConfigId,
			before: { days: beforeDays, hours: beforeHours },
			after: { days: saved, hours: afterHours },
			applied: appliedForAudit([outcome]),
		},
	}).catch(() => undefined);
	return { ...(await retentionView(principal, organisationId)), applied: [outcome] };
}

/** What applies to the caller's current environment. */
export async function currentRetention(databaseConfigId: string | null, noticeSince: Date | null) {
	if (!databaseConfigId) return { storesContent: false, settings: null, noticeSince: noticeSince ? noticeSince.toISOString() : null };
	const policy = await readContentPolicy(databaseConfigId);
	return { storesContent: storesContent(policy.settings), settings: policy.settings, noticeSince: noticeSince ? noticeSince.toISOString() : null };
}

function changedKeys(before: DataRetentionSettings, after: DataRetentionSettings): RetentionKey[] {
	// SHIELD: sensitive-value reveal — kept kinds are a list: compared by content.
	return (Object.keys(after) as RetentionKey[]).filter((key) => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null));
}

function overrideForAudit(override: DataRetentionOverride): Record<string, boolean | null> {
	return {
		storeContent: override.storeContent ?? null,
		storeToolContent: override.storeToolContent ?? null,
		storeSensitiveValues: override.storeSensitiveValues ?? null,
		storeFreeText: override.storeFreeText ?? null,
		storeActions: override.storeActions ?? null,
		maskPii: override.maskPii ?? null,
	};
}

// ---------------------------------------------------------------------------
// SHIELD: runtime protection retention — the organisation's RASP periods and
// each environment's shorter ones (rasp-retention.ts). Shortening a period
// needs `confirm: true` (409 with what it removes first), then removes the
// tenant's older rows (rasp-retention-apply.ts). Audited with the periods
// before and after and what the purge did.

type RaspEnvironmentInput = Pick<EnvironmentRow, "databaseConfigId" | "name" | "projectName">;

export type RaspRetentionEnvironmentView = { databaseConfigId: string; name: string; projectName: string | null; override: RaspRetention | null; effective: RaspRetentionDays };

export type RaspRetentionPreview = {
	environments: { databaseConfigId: string; name: string; projectName: string | null; before: RaspRetentionDays; after: RaspRetentionDays; shortened: Partial<RaspRetentionDays> }[];
};

export async function raspRetentionView(organisationId: string, environments: RaspEnvironmentInput[]) {
	const ids = environments.map((e) => e.databaseConfigId);
	const [organisation, overrides] = await Promise.all([getOrganisationRaspRetention(organisationId), environmentRaspRetentionOverrides(ids)]);
	return {
		organisation,
		organisationDays: organisationRaspDays(organisation),
		defaults: RASP_RETENTION_DEFAULT_DAYS,
		max: RASP_RETENTION_MAX_DAYS,
		environments: environments.map((e): RaspRetentionEnvironmentView => {
			const override = overrides.get(e.databaseConfigId) ?? null;
			return { databaseConfigId: e.databaseConfigId, name: e.name, projectName: e.projectName, override, effective: effectiveRaspRetention(organisation, override) };
		}),
	};
}

const raspPurgeForAudit = (outcomes: RaspPurgeOutcome[]) => outcomes.map((o) => ({ tenantId: o.databaseConfigId, status: o.status, statements: o.statements }));

/** The environments a change shortens; 409 with them until confirmed. */
async function shortenedOrConfirm(rows: RaspRetentionPreview["environments"], confirm: unknown): Promise<RaspRetentionPreview["environments"]> {
	const shortening = rows.filter((r) => Object.keys(r.shortened).length > 0);
	if (shortening.length && confirm !== true) throw new RetentionRouteError(getMessage().RASP_RETENTION_CONFIRM_REQUIRED, 409, { preview: { environments: shortening } });
	return shortening;
}

/** Sets the organisation's RASP periods and brings every environment's rows in line. */
export async function updateOrganisationRaspRetention(principal: Principal, organisationId: string, body: unknown) {
	const m = getMessage();
	const parsed = parseRaspRetention(body);
	if (!parsed.ok) throw new RetentionRouteError(m.RASP_RETENTION_INVALID, 400);
	const organisation = await getOrganisationRetention(organisationId);
	const environments = await environmentsWithRetention(organisationId, organisation.settings);
	const ids = environments.map((e) => e.databaseConfigId);
	const [before, overrides] = await Promise.all([getOrganisationRaspRetention(organisationId), environmentRaspRetentionOverrides(ids)]);
	const rows = environments.map((e) => {
		const override = overrides.get(e.databaseConfigId) ?? null;
		const b = effectiveRaspRetention(before, override);
		const a = effectiveRaspRetention(parsed.value, override);
		return { databaseConfigId: e.databaseConfigId, name: e.name, projectName: e.projectName, before: b, after: a, shortened: shortenedRaspPeriods(b, a) };
	});
	const shortening = await shortenedOrConfirm(rows, (body as Record<string, unknown>).confirm);
	const after = await saveOrganisationRaspRetention(organisationId, parsed.value, principal.userId);
	const outcomes: RaspPurgeOutcome[] = [];
	for (const row of shortening) outcomes.push(await purgeShortenedRasp(row.databaseConfigId, row.shortened));
	await recordAuditEvent({
		action: "data_retention.rasp_retention.update",
		category: "change",
		targetType: "data_retention_policy",
		targetId: organisationId,
		metadata: {
			before,
			after,
			environments: rows.map((r) => ({ tenantId: r.databaseConfigId, before: r.before, after: r.after, shortened: r.shortened })),
			purged: raspPurgeForAudit(outcomes),
		},
	}).catch(() => undefined);
	return { ...(await retentionView(principal, organisationId)), purged: outcomes };
}

/** Sets one environment's shorter RASP periods, or clears them, and brings its rows in line. */
export async function updateEnvironmentRaspRetention(principal: Principal, organisationId: string, databaseConfigId: string, body: unknown) {
	const m = getMessage();
	if (typeof databaseConfigId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(databaseConfigId)) throw new RetentionRouteError(m.DATA_RETENTION_ENVIRONMENT_NOT_FOUND, 404);
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { name: true, project: { select: { organisationId: true, name: true } } } });
	if (config?.project?.organisationId !== organisationId) throw new RetentionRouteError(m.DATA_RETENTION_ENVIRONMENT_NOT_FOUND, 404);
	const organisation = await getOrganisationRaspRetention(organisationId);
	const result = validateRaspRetentionOverride(body, organisation);
	if (!result.ok) throw new RetentionRouteError(result.reason === "widens" ? m.RASP_RETENTION_OVERRIDE_WIDENS : m.RASP_RETENTION_INVALID, 400);
	const previous = (await environmentRaspRetentionOverrides([databaseConfigId])).get(databaseConfigId) ?? null;
	const before = effectiveRaspRetention(organisation, previous);
	const after = effectiveRaspRetention(organisation, result.value);
	const row = { databaseConfigId, name: config?.name ?? databaseConfigId, projectName: config?.project?.name ?? null, before, after, shortened: shortenedRaspPeriods(before, after) };
	const shortening = await shortenedOrConfirm([row], (body as Record<string, unknown>).confirm);
	const saved = await saveEnvironmentRaspRetention(databaseConfigId, result.value, principal.userId);
	const outcomes = shortening.length ? [await purgeShortenedRasp(databaseConfigId, row.shortened)] : [];
	await recordAuditEvent({
		action: "data_retention.rasp_retention.override.update",
		category: "change",
		targetType: "data_retention_override",
		targetId: databaseConfigId,
		metadata: { tenantId: databaseConfigId, before: { override: previous, effective: before }, after: { override: saved, effective: after }, purged: raspPurgeForAudit(outcomes) },
	}).catch(() => undefined);
	return { ...(await retentionView(principal, organisationId)), purged: outcomes };
}
