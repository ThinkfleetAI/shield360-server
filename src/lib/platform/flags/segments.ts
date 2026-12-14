import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { configHash } from "@/lib/platform/change-control/hash";
import { diffValues } from "@/lib/platform/change-control/diff";
import { checkChange } from "@/lib/platform/change-control/settings";
import { ChangeControlError, submitChange, submittedResponse } from "@/lib/platform/change-control/store";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { isFlagKey, segmentKeysOf, validateSegment, type Condition, type Segment } from "./engine";
import { FlagError } from "./errors";
import { FLAG_LIMITS, SEGMENT_LIMITS, type SegmentFields, type SegmentView } from "./types";

// SHIELD: feature flags — segments: named, reusable condition sets of one
// environment, named by flag rules with in_segment / not_in_segment.
//
// A segment is validated with the engine's validateSegment (the same check
// every SDK applies before using one) plus the server's lengths. Its changes
// go through policy change control like a flag's: a freeze stops them (423),
// a required comment is required (400), and with approval required a change
// waits for a second person (202), applied only while the segment is still the
// version it was made against. A segment some flag names cannot be deleted.

type Db = Pick<typeof prisma, "featureFlagSegment" | "featureFlag">;

export type SegmentRow = {
	id: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	key: string;
	name: string;
	description: string;
	conditions: unknown;
	version: number;
	createdAt: Date;
	updatedAt: Date;
};

export type SegmentScope = { organisationId: string; projectId: string; databaseConfigId: string; userId: string; permissions: Set<string> };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const SEGMENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

function invalid(code: string, path: string): never {
	const m = getMessage();
	throw new FlagError(m.FLAG_ERRORS[code] || m.MALFORMED_INPUTS, 400, { code, path });
}

function text(raw: unknown, path: string, max: number, required: boolean): string {
	if (raw === undefined || raw === null) {
		if (required) invalid(`${path}_required`, path);
		return "";
	}
	if (typeof raw !== "string") invalid(`${path}_invalid`, path);
	const value = raw.trim();
	if (required && !value) invalid(`${path}_required`, path);
	if (value.length > max) invalid("too_long", path);
	return value;
}

const CREATE_FIELDS = new Set(["key", "name", "description", "conditions"]);
const UPDATE_FIELDS = new Set(["name", "description", "conditions"]);

/** A segment from a request body: a create (no `base`) or an update merged over `base`. Throws FlagError (400). */
export function parseSegmentInput(input: unknown, base?: SegmentFields): SegmentFields {
	if (!isRecord(input)) invalid("malformed", "");
	const allowed = base ? UPDATE_FIELDS : CREATE_FIELDS;
	for (const k of Object.keys(input)) {
		if (base && k === "key") {
			if (input.key !== base.key) invalid("key_immutable", "key");
			continue;
		}
		if (!allowed.has(k)) invalid("unknown_field", k);
	}
	const raw: Record<string, unknown> = { ...(base ?? {}), ...input };
	const name = text(raw.name, "name", FLAG_LIMITS.nameLength, true);
	const description = text(raw.description, "description", FLAG_LIMITS.descriptionLength, false);
	const conditions = Array.isArray(raw.conditions)
		? raw.conditions.map((c) => (isRecord(c) ? { attribute: c.attribute, operator: c.operator, values: c.values } : c))
		: raw.conditions;
	const errors = validateSegment({ key: raw.key, conditions });
	if (errors.length) invalid(errors[0].code, errors[0].path);
	(conditions as Condition[]).forEach((c, j) =>
		c.values.forEach((v, k) => {
			if (typeof v === "string" && v.length > FLAG_LIMITS.valueLength) invalid("too_long", `conditions.${j}.values.${k}`);
		})
	);
	return { key: raw.key as string, name, description, conditions: conditions as Condition[] };
}

/** Fields as stored; null when the row no longer validates (shown, never served). */
export function storedSegmentFields(row: Pick<SegmentRow, "key" | "name" | "description" | "conditions">): SegmentFields | null {
	const fields = { key: row.key, name: row.name, description: row.description, conditions: row.conditions as Condition[] };
	return validateSegment({ key: fields.key, conditions: fields.conditions }).length ? null : fields;
}

export const segmentSnapshot = (f: SegmentFields) => ({ key: f.key, name: f.name, description: f.description, conditions: f.conditions });

/** Change control: what a segment change is made against. */
export const segmentHash = (row: Pick<SegmentRow, "version" | "key" | "name" | "description" | "conditions">) =>
	configHash({ version: row.version, snapshot: { key: row.key, name: row.name, description: row.description, conditions: row.conditions } });
export const NEW_SEGMENT_HASH = configHash({ version: 0, snapshot: null });

export function toSegmentView(row: SegmentRow, usedBy: string[] = []): SegmentView {
	return {
		id: row.id,
		key: row.key,
		name: row.name,
		description: row.description,
		conditions: (Array.isArray(row.conditions) ? row.conditions : []) as Condition[],
		version: row.version,
		usedBy,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** The keys of flags in this environment whose rules name each segment. */
async function usage(databaseConfigId: string, db: Db = prisma): Promise<Map<string, string[]>> {
	const flags = await db.featureFlag.findMany({ where: { databaseConfigId }, select: { key: true, rules: true }, take: FLAG_LIMITS.flagsPerEnvironment });
	const used = new Map<string, string[]>();
	for (const f of flags) {
		for (const key of segmentKeysOf({ rules: (Array.isArray(f.rules) ? f.rules : []) as never })) {
			used.set(key, [...(used.get(key) ?? []), f.key]);
		}
	}
	return used;
}

export async function listSegments(databaseConfigId: string): Promise<SegmentView[]> {
	const rows = (await prisma.featureFlagSegment.findMany({ where: { databaseConfigId }, orderBy: { key: "asc" }, take: SEGMENT_LIMITS.perEnvironment })) as SegmentRow[];
	const used = await usage(databaseConfigId);
	return rows.map((r) => toSegmentView(r, used.get(r.key) ?? []));
}

/** The environment's segments as the engine reads them (only valid ones). */
export async function liveSegments(databaseConfigId: string): Promise<Segment[]> {
	const rows = (await prisma.featureFlagSegment.findMany({ where: { databaseConfigId }, orderBy: { key: "asc" }, take: SEGMENT_LIMITS.perEnvironment })) as SegmentRow[];
	const out: Segment[] = [];
	for (const row of rows) {
		const fields = storedSegmentFields(row);
		if (fields) out.push({ key: fields.key, conditions: fields.conditions, version: row.version });
	}
	return out;
}

/** 400 naming the first segment a flag's rules name that this environment does not have. */
export async function assertSegmentsExist(databaseConfigId: string, rules: unknown) {
	const keys = segmentKeysOf({ rules: (Array.isArray(rules) ? rules : []) as never });
	if (!keys.length) return;
	const rows = await prisma.featureFlagSegment.findMany({ where: { databaseConfigId, key: { in: keys } }, select: { key: true } });
	const have = new Set(rows.map((r) => r.key));
	const missing = keys.find((k) => !have.has(k));
	if (missing) throw new FlagError(getMessage().FLAG_SEGMENT_UNKNOWN(missing), 400, { code: "segment_unknown", path: "rules" });
}

export async function findSegmentRow(databaseConfigId: string, id: string, db: Db = prisma): Promise<SegmentRow> {
	if (!SEGMENT_ID.test(id)) throw new FlagError(getMessage().FLAG_SEGMENT_NOT_FOUND, 404);
	const row = (await db.featureFlagSegment.findFirst({ where: { id, databaseConfigId } })) as SegmentRow | null;
	if (!row) throw new FlagError(getMessage().FLAG_SEGMENT_NOT_FOUND, 404);
	return row;
}

export async function auditSegment(action: string, scope: Pick<SegmentScope, "databaseConfigId" | "projectId">, id: string, metadata: Record<string, unknown>) {
	await recordAuditEvent({
		action,
		category: "change",
		targetType: "feature_flag_segment",
		targetId: id,
		metadata: { tenantId: scope.databaseConfigId, projectId: scope.projectId, ...metadata },
	}).catch(() => undefined);
}

// ------------------------------------------------------------------ writes

export type SegmentPayload = { op: "create"; fields: SegmentFields } | { op: "update"; fields: SegmentFields } | { op: "delete"; key: string };
type Writer = Pick<SegmentScope, "organisationId" | "projectId" | "databaseConfigId" | "userId">;

/** Applies a segment change through `db`, conditional on the version read. 409 when it no longer applies. */
export async function writeSegment(db: Db, writer: Writer, row: SegmentRow | null, payload: SegmentPayload): Promise<SegmentRow | null> {
	const m = getMessage();
	if (payload.op === "create") {
		const count = await db.featureFlagSegment.count({ where: { databaseConfigId: writer.databaseConfigId } });
		if (count >= SEGMENT_LIMITS.perEnvironment) throw new FlagError(m.FLAG_SEGMENT_TOO_MANY, 400);
		const taken = await db.featureFlagSegment.findFirst({ where: { databaseConfigId: writer.databaseConfigId, key: payload.fields.key }, select: { id: true } });
		if (taken) throw new FlagError(m.FLAG_SEGMENT_KEY_TAKEN, 409, { code: "key_taken", path: "key" });
		try {
			return (await db.featureFlagSegment.create({
				data: {
					organisationId: writer.organisationId,
					projectId: writer.projectId,
					databaseConfigId: writer.databaseConfigId,
					key: payload.fields.key,
					name: payload.fields.name,
					description: payload.fields.description,
					conditions: payload.fields.conditions as object,
					version: 1,
					createdByUserId: writer.userId,
					updatedByUserId: writer.userId,
				},
			})) as SegmentRow;
		} catch (err) {
			if ((err as { code?: string })?.code === "P2002") throw new FlagError(m.FLAG_SEGMENT_KEY_TAKEN, 409, { code: "key_taken", path: "key" });
			throw err;
		}
	}
	if (!row) throw new FlagError(m.FLAG_SEGMENT_NOT_FOUND, 404);
	if (payload.op === "delete") {
		const used = (await usage(writer.databaseConfigId, db)).get(row.key) ?? [];
		if (used.length) throw new FlagError(m.FLAG_SEGMENT_IN_USE(used.join(", ")), 409, { code: "segment_in_use", path: "key" });
		const { count } = await db.featureFlagSegment.deleteMany({ where: { id: row.id, databaseConfigId: writer.databaseConfigId, version: row.version } });
		if (count !== 1) throw new FlagError(m.FLAG_CHANGED_ELSEWHERE, 409);
		return null;
	}
	const { count } = await db.featureFlagSegment.updateMany({
		where: { id: row.id, databaseConfigId: writer.databaseConfigId, version: row.version },
		data: {
			name: payload.fields.name,
			description: payload.fields.description,
			conditions: payload.fields.conditions as object,
			version: row.version + 1,
			updatedByUserId: writer.userId,
		},
	});
	if (count !== 1) throw new FlagError(m.FLAG_CHANGED_ELSEWHERE, 409);
	return findSegmentRow(writer.databaseConfigId, row.id, db);
}

const split = (body: unknown) => {
	if (!isRecord(body)) return { input: body, comment: undefined as unknown };
	const { [CHANGE_COMMENT_FIELD]: comment, ...input } = body;
	return { input, comment };
};

/** Create, update or delete a segment under change control. */
export async function segmentChange(scope: SegmentScope, op: "create" | "update" | "delete", id: string | null, body: unknown): Promise<SegmentView | Response | { deleted: true }> {
	const { input, comment } = split(body);
	const row = id ? await findSegmentRow(scope.databaseConfigId, id) : null;
	let payload: SegmentPayload;
	if (op === "create") payload = { op, fields: parseSegmentInput(input) };
	else if (op === "update") {
		const base = storedSegmentFields(row!);
		if (!base) throw new FlagError(getMessage().FLAG_STORED_INVALID, 409);
		payload = { op, fields: parseSegmentInput(input, base) };
	} else payload = { op, key: row!.key };
	if (payload.op === "delete") {
		const used = (await usage(scope.databaseConfigId)).get(row!.key) ?? [];
		if (used.length) throw new FlagError(getMessage().FLAG_SEGMENT_IN_USE(used.join(", ")), 409, { code: "segment_in_use", path: "key" });
	}
	const [stopped, context] = await checkChange(scope.organisationId, scope.userId, comment);
	if (stopped) return stopped;
	const before = row ? storedSegmentFields(row) : null;
	if (context!.control.requireApproval) {
		const after = payload.op === "delete" ? null : segmentSnapshot(payload.fields);
		try {
			const pending = await submitChange({
				organisationId: scope.organisationId,
				projectId: scope.projectId,
				databaseConfigId: scope.databaseConfigId,
				targetType: "feature_flag_segment",
				targetId: row?.id ?? "",
				operation: op,
				title: payload.op === "delete" ? row!.name || row!.key : payload.fields.name || payload.fields.key,
				payload: JSON.stringify(payload),
				baseHash: row ? segmentHash(row) : NEW_SEGMENT_HASH,
				diff: diffValues(before ? segmentSnapshot(before) : null, after),
				authorUserId: scope.userId,
				comment: context!.comment,
			});
			const viewer = { kind: "user" as const, userId: scope.userId, organisationId: scope.organisationId, roleKey: "", permissions: scope.permissions };
			return submittedResponse(pending, viewer, { data: null });
		} catch (err) {
			if (err instanceof ChangeControlError) throw new FlagError(err.message, err.status);
			throw err;
		}
	}
	const written = await writeSegment(prisma, scope, row, payload);
	const target = written?.id ?? row!.id;
	await auditSegment(`feature-flag-segment.${op}`, scope, target, {
		key: payload.op === "delete" ? payload.key : payload.fields.key,
		...(written ? { version: written.version } : {}),
		...(context!.comment ? { hasComment: true } : {}),
	});
	if (!written) return { deleted: true };
	return toSegmentView(written, (await usage(scope.databaseConfigId)).get(written.key) ?? []);
}

/** A stored segment change payload, validated again exactly as submitted; null when it no longer is. */
export function parseSegmentPayload(text: string): SegmentPayload | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	if (!isRecord(raw)) return null;
	if (raw.op === "delete") return isFlagKey(raw.key) ? { op: "delete", key: raw.key } : null;
	if (raw.op !== "create" && raw.op !== "update") return null;
	try {
		const stored = raw.fields;
		const fields = parseSegmentInput(stored);
		if (configHash(fields) !== configHash(stored)) return null;
		return { op: raw.op, fields };
	} catch {
		return null;
	}
}
