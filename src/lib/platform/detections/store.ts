import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { DEFAULT_ACTIONS, parseRuleInput, storedActions, storedDefinition, type DetectionRuleFields, type ParseError } from "./parse";
import { assertSignalAccess, DetectionError, isRuleId, type DetectionScope } from "./scope";
import { detectionTemplate, detectionTemplates, isTemplateKey } from "./templates";
import { LIMITS, isKind, isSeverity, type DetectionRuleView, type DetectionVersionView } from "./types";
import { configHash } from "@/lib/platform/change-control/hash";

// SHIELD: detection rules of a database config, in PostgreSQL.
//
// Every change writes a version (the whole rule as saved, who, when) beside
// it, and an audit record naming what changed. A rule that is switched on is
// due at once; the scan (run.ts) then keeps its next run.
//
// SHIELD: change control — the writes take a client (Prisma or a
// transaction's), so an approved change is applied inside the approval's
// transaction, and a change comment and approver ride along on the version.
// Freeze, comment and approval are checked in changes.ts, before these run.

export type Row = {
	id: string;
	name: string;
	description: string;
	kind: string;
	severity: string;
	enabled: boolean;
	definition: unknown;
	actions: unknown;
	scheduleMinutes: number;
	cooldownMinutes: number;
	templateKey: string | null;
	version: number;
	lastRunAt: Date | null;
	nextRunAt: Date | null;
	lastMatchAt: Date | null;
	lastMatchCount: number;
	lastError: string | null;
	lastErrorAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
};

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const VERSIONS_SHOWN = 50;

export function toView(row: Row): DetectionRuleView {
	const definition = storedDefinition(row.definition);
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		kind: isKind(row.kind) ? row.kind : "threshold",
		severity: isSeverity(row.severity) ? row.severity : "warning",
		enabled: row.enabled,
		// A stored definition that no longer validates is shown as it was saved; the scan reports it rather than running it.
		definition: (definition ?? row.definition) as DetectionRuleView["definition"],
		actions: storedActions(row.actions),
		scheduleMinutes: row.scheduleMinutes,
		cooldownMinutes: row.cooldownMinutes,
		templateKey: row.templateKey,
		version: row.version,
		lastRunAt: iso(row.lastRunAt),
		nextRunAt: iso(row.nextRunAt),
		lastMatchAt: iso(row.lastMatchAt),
		lastMatchCount: row.lastMatchCount,
		lastError: row.lastError,
		lastErrorAt: iso(row.lastErrorAt),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** What a version keeps: the rule as saved, nothing about its runs. */
function snapshotOf(fields: DetectionRuleFields) {
	return {
		name: fields.name,
		description: fields.description,
		severity: fields.severity,
		enabled: fields.enabled,
		definition: fields.definition,
		actions: fields.actions,
		scheduleMinutes: fields.scheduleMinutes,
		cooldownMinutes: fields.cooldownMinutes,
	};
}

/** The rule as stored, for its hash: what a change is made against. */
function storedSnapshot(row: Row) {
	return {
		name: row.name,
		description: row.description,
		severity: row.severity,
		enabled: row.enabled,
		definition: row.definition,
		actions: row.actions,
		scheduleMinutes: row.scheduleMinutes,
		cooldownMinutes: row.cooldownMinutes,
	};
}

/** SHIELD: change control — the hash of a rule's live config and version. */
export const ruleHash = (row: Row) => configHash({ version: row.version, snapshot: storedSnapshot(row) });

/** SHIELD: change control — the base hash of a rule that does not exist yet. */
export const NEW_RULE_HASH = configHash({ version: 0, snapshot: null });

export function ruleSnapshot(fields: DetectionRuleFields) {
	return snapshotOf(fields);
}

export function fieldsOf(row: Row): DetectionRuleFields | null {
	const definition = storedDefinition(row.definition);
	if (!definition) return null;
	return {
		name: row.name,
		description: row.description,
		severity: isSeverity(row.severity) ? row.severity : "warning",
		enabled: row.enabled,
		definition,
		actions: storedActions(row.actions),
		scheduleMinutes: row.scheduleMinutes,
		cooldownMinutes: row.cooldownMinutes,
	};
}

function invalid(err: ParseError): never {
	const m = getMessage();
	throw new DetectionError(m.DETECTION_ERRORS[err.code] || m.MALFORMED_INPUTS, 400, err);
}

export async function listDetectionRules(databaseConfigId: string): Promise<DetectionRuleView[]> {
	const rows = (await prisma.detectionRule.findMany({
		where: { databaseConfigId },
		orderBy: { createdAt: "asc" },
		take: LIMITS.maxRulesPerConfig,
	})) as Row[];
	return rows.map(toView);
}

/** SHIELD: change control — Prisma, or a transaction's client. */
type RuleDb = Pick<typeof prisma, "detectionRule" | "detectionRuleVersion">;

export async function findRow(databaseConfigId: string, id: string, db: RuleDb = prisma): Promise<Row> {
	if (!isRuleId(id)) throw new DetectionError(getMessage().DETECTION_NOT_FOUND, 404);
	// Always by config as well as id: a rule of another config is not found, never read.
	const row = (await db.detectionRule.findFirst({ where: { id, databaseConfigId } })) as Row | null;
	if (!row) throw new DetectionError(getMessage().DETECTION_NOT_FOUND, 404);
	return row;
}

export async function getDetectionRule(databaseConfigId: string, id: string): Promise<{ rule: DetectionRuleView; versions: DetectionVersionView[] }> {
	const row = await findRow(databaseConfigId, id);
	const versions = await prisma.detectionRuleVersion.findMany({
		where: { ruleId: row.id },
		orderBy: { version: "desc" },
		take: VERSIONS_SHOWN,
	});
	// Who changed it, as people know them: their email, or nothing when they have gone.
	const ids = Array.from(new Set(versions.flatMap((v) => [v.changedByUserId, v.approvedByUserId]).filter((id): id is string => !!id)));
	const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }) : [];
	const emails = new Map(users.map((u) => [u.id, u.email]));
	return {
		rule: toView(row),
		versions: versions.map((v) => ({
			version: v.version,
			change: v.change,
			changedBy: (v.changedByUserId && emails.get(v.changedByUserId)) || null,
			createdAt: v.createdAt.toISOString(),
			snapshot: (v.snapshot ?? {}) as Record<string, unknown>,
		})),
	};
}

export type RuleWriter = Pick<DetectionScope, "organisationId" | "projectId" | "databaseConfigId" | "userId">;

/** SHIELD: change control — a version's comment and approver. */
export type RuleChangeMeta = { comment?: string; approvedByUserId?: string | null; change?: "reverted" };

export async function audit(action: string, scope: Pick<DetectionScope, "databaseConfigId" | "projectId">, id: string, metadata: Record<string, unknown>) {
	await recordAuditEvent({
		action,
		category: "change",
		targetType: "detection_rule",
		targetId: id,
		metadata: { tenantId: scope.databaseConfigId, projectId: scope.projectId, ...metadata },
	}).catch(() => undefined);
}

export async function createDetectionRule(scope: DetectionScope, input: unknown, templateKey: string | null = null, meta: RuleChangeMeta = {}): Promise<DetectionRuleView> {
	const fields = parseRuleFor(scope, input);
	const row = await writeRuleCreate(prisma, scope, fields, templateKey, meta);
	await audit("detection-rule.create", scope, row.id, { kind: row.kind, enabled: row.enabled, version: 1, ...(templateKey ? { template: templateKey } : {}) });
	return toView(row);
}

/** A whole rule from a request, validated, over signals the caller may read. */
export function parseRuleFor(scope: Pick<DetectionScope, "permissions"> & { canContain?: boolean }, input: unknown, base?: DetectionRuleFields): DetectionRuleFields {
	const [err, fields] = parseRuleInput(input, base);
	if (err || !fields) invalid(err!);
	assertSignalAccess(scope, fields.definition);
	assertContainAccess(scope, fields, base);
	return fields;
}

/** SHIELD: agent containment — what may change on a containing rule without the kill-switch permission. */
const CONTAIN_NEUTRAL_FIELDS = new Set(["name", "description", "severity"]);

/**
 * SHIELD: agent containment — a save that leaves a rule able to pull kill
 * switches needs the kill switch's own permission: turning containment on,
 * switching such a rule on, or changing what it matches, how often or for
 * how long it holds off. So an enabled containing rule was always last
 * written by someone who could pull the switch by hand, and the scan acts
 * with their authority (contain.ts). Switching it off, turning containment
 * off, and renaming or re-wording it stay open to anyone who may change rules.
 */
export function assertContainAccess(scope: { canContain?: boolean }, fields: DetectionRuleFields, base?: DetectionRuleFields) {
	if (!fields.actions.contain || !fields.enabled || scope.canContain) return;
	if (base?.actions.contain && base.enabled && changedFields(base, fields).every((key) => CONTAIN_NEUTRAL_FIELDS.has(key))) return;
	throw new DetectionError(getMessage().DETECTION_CONTAIN_FORBIDDEN, 403, { code: "contain_forbidden", path: "actions.contain" });
}

/** SHIELD: change control — makes a rule and its first version, through `db`. */
export async function writeRuleCreate(db: RuleDb, scope: RuleWriter, fields: DetectionRuleFields, templateKey: string | null, meta: RuleChangeMeta = {}): Promise<Row> {
	const count = await db.detectionRule.count({ where: { databaseConfigId: scope.databaseConfigId } });
	if (count >= LIMITS.maxRulesPerConfig) throw new DetectionError(getMessage().DETECTION_TOO_MANY, 400);
	const now = new Date();
	const row = (await db.detectionRule.create({
		data: {
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			databaseConfigId: scope.databaseConfigId,
			kind: fields.definition.kind,
			...snapshotOf(fields),
			definition: fields.definition as object,
			actions: fields.actions as object,
			templateKey,
			version: 1,
			nextRunAt: fields.enabled ? now : null,
			createdByUserId: scope.userId,
			updatedByUserId: scope.userId,
		},
	})) as Row;
	await db.detectionRuleVersion.create({
		data: { ruleId: row.id, version: 1, change: "created", snapshot: snapshotOf(fields) as object, changedByUserId: scope.userId, ...versionMeta(meta) },
	});
	return row;
}

const versionMeta = (meta: RuleChangeMeta) => ({
	...(meta.comment ? { comment: meta.comment } : {}),
	...(meta.approvedByUserId ? { approvedByUserId: meta.approvedByUserId } : {}),
});

/** Which top-level fields differ, for the version's change and the audit record. */
export function changedFields(before: DetectionRuleFields | null, after: DetectionRuleFields): string[] {
	if (!before) return Object.keys(snapshotOf(after));
	const a = snapshotOf(before) as Record<string, unknown>;
	const b = snapshotOf(after) as Record<string, unknown>;
	return Object.keys(b).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

export async function updateDetectionRule(scope: DetectionScope, id: string, input: unknown, meta: RuleChangeMeta = {}): Promise<DetectionRuleView> {
	const row = await findRow(scope.databaseConfigId, id);
	const before = fieldsOf(row);
	// A rule whose stored definition no longer validates can only be saved with a new one.
	const fields = parseRuleFor(scope, input, before ?? undefined);
	const written = await writeRuleUpdate(prisma, scope, row, fields, meta);
	if (!written) return toView(row);
	await auditRuleUpdate(scope, row.id, fields, written);
	return toView((await findRow(scope.databaseConfigId, row.id)) as Row);
}

export type RuleUpdateWritten = { version: number; change: string; changed: string[] };

export async function auditRuleUpdate(scope: Pick<DetectionScope, "databaseConfigId" | "projectId">, id: string, fields: DetectionRuleFields, written: RuleUpdateWritten, extra: Record<string, unknown> = {}) {
	const { change } = written;
	const verb = change === "updated" ? "update" : change === "enabled" ? "enable" : change === "disabled" ? "disable" : "revert";
	await audit(`detection-rule.${verb}`, scope, id, {
		kind: fields.definition.kind,
		version: written.version,
		// Names only, never values; a string, so the audit record keeps it.
		changes: written.changed.join(", "),
		...extra,
	});
}

/**
 * SHIELD: change control — writes `fields` over `row` and its next version,
 * through `db`, conditional on the version read: of two saves at once, the
 * second is refused (409) rather than lost. Null when nothing changed.
 */
export async function writeRuleUpdate(db: RuleDb, scope: Pick<RuleWriter, "databaseConfigId" | "userId">, row: Row, fields: DetectionRuleFields, meta: RuleChangeMeta = {}): Promise<RuleUpdateWritten | null> {
	const changed = changedFields(fieldsOf(row), fields);
	if (!changed.length) return null;
	const change = meta.change ?? (changed.length === 1 && changed[0] === "enabled" ? (fields.enabled ? "enabled" : "disabled") : "updated");
	const version = row.version + 1;
	const now = new Date();
	const { count } = await db.detectionRule.updateMany({
		where: { id: row.id, databaseConfigId: scope.databaseConfigId, version: row.version },
		data: {
			kind: fields.definition.kind,
			...snapshotOf(fields),
			definition: fields.definition as object,
			actions: fields.actions as object,
			version,
			updatedByUserId: scope.userId,
			// Switched on, or changed while on: due now. Switched off: nothing due.
			nextRunAt: fields.enabled ? now : null,
			...(changed.includes("definition") ? { lastError: null, lastErrorAt: null, consecutiveErrors: 0 } : {}),
		},
	});
	if (count !== 1) throw new DetectionError(getMessage().DETECTION_CHANGED_ELSEWHERE, 409);
	await db.detectionRuleVersion.create({
		data: { ruleId: row.id, version, change, snapshot: snapshotOf(fields) as object, changedByUserId: scope.userId, ...versionMeta(meta) },
	});
	return { version, change, changed };
}

export async function deleteDetectionRule(scope: DetectionScope, id: string): Promise<{ id: string }> {
	const row = await findRow(scope.databaseConfigId, id);
	await writeRuleDelete(prisma, scope.databaseConfigId, row);
	await audit("detection-rule.delete", scope, row.id, { kind: row.kind, version: row.version, ...(row.templateKey ? { template: row.templateKey } : {}) });
	return { id: row.id };
}

/** SHIELD: change control — removes a rule as it was read (its version), through `db`. */
export async function writeRuleDelete(db: RuleDb, databaseConfigId: string, row: Row): Promise<void> {
	const { count } = await db.detectionRule.deleteMany({ where: { id: row.id, databaseConfigId, version: row.version } });
	if (count !== 1) throw new DetectionError(getMessage().DETECTION_CHANGED_ELSEWHERE, 409);
}

// ---------------------------------------------------------------- templates

export type TemplateView = {
	key: string;
	name: string;
	description: string;
	kind: string;
	severity: string;
	ruleId: string | null;
	enabled: boolean;
	/** False when it needs a signal this deployment does not emit yet. */
	available: boolean;
};

export async function listTemplates(databaseConfigId: string): Promise<TemplateView[]> {
	const rows = await prisma.detectionRule.findMany({
		where: { databaseConfigId, templateKey: { not: null } },
		select: { id: true, templateKey: true, enabled: true },
	});
	const byKey = new Map(rows.map((r) => [r.templateKey as string, r]));
	return detectionTemplates().map((t) => {
		const rule = byKey.get(t.key);
		return { key: t.key, name: t.name, description: t.description, kind: t.definition.kind, severity: t.severity, ruleId: rule?.id ?? null, enabled: !!rule?.enabled, available: t.available };
	});
}

/**
 * One click: the template's rule, switched on. Made from the template the
 * first time; afterwards the rule made from it is switched on as it now
 * stands, so changes made to it since are kept.
 */
export async function enableTemplate(scope: DetectionScope, key: unknown): Promise<DetectionRuleView> {
	const template = isTemplateKey(key) ? detectionTemplate(key) : undefined;
	if (!template) throw new DetectionError(getMessage().DETECTION_TEMPLATE_NOT_FOUND, 404);
	if (!template.available) throw new DetectionError(getMessage().DETECTION_TEMPLATE_UNAVAILABLE, 409);
	const existing = await prisma.detectionRule.findFirst({ where: { databaseConfigId: scope.databaseConfigId, templateKey: template.key }, select: { id: true } });
	if (existing) return updateDetectionRule(scope, existing.id, { enabled: true });
	const { key: templateKey, requires: _requires, available: _available, ...fields } = template;
	return createDetectionRule(scope, { ...fields, actions: fields.actions ?? DEFAULT_ACTIONS, enabled: true }, templateKey);
}
