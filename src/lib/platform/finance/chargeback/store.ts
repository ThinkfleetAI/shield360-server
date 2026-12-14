import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { allowsOrganisationWide, currentPrincipal } from "@/lib/rbac/permissions";
import {
	isAllocationMethod,
	isChargebackMode,
	isCostCentreKind,
	type AllocationRuleView,
	type AllocationTarget,
	type ChargebackConfig,
	type ChargebackMode,
	type CostCentreKind,
	type CostCentreView,
	type MappingImportResult,
} from "@/lib/platform/finance/chargeback/shared";
import { parseCsv } from "@/lib/platform/finance/chargeback/csv";

// SHIELD: chargeback — cost centres, what maps to them, allocation rules and
// the showback/chargeback setting. Organisation-scoped like billing: every
// read and write names the caller's organisation, and an id from another
// organisation is simply not found. Routes check costs.read / costs.manage on
// the caller's organisation role (withRouteAccess, organisationWide).

export class ChargebackError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

export type ChargebackCaller = { organisationId: string; userId: string; canManage: boolean };

export async function chargebackCaller(request: Request): Promise<ChargebackCaller> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new ChargebackError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new ChargebackError(m.NO_ORGANISATION_SELECTED, 403);
	return { organisationId: principal.organisationId, userId: principal.userId, canManage: allowsOrganisationWide(principal, "costs.manage") };
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CODE = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,39}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_NAME = 120;
const MAX_VALUE = 256;
const MAX_TARGETS = 50;
export const MAX_IMPORT_ROWS = 2000;
export const MAX_IMPORT_BYTES = 256 * 1024;

function text(value: unknown, max: number): string | null {
	if (typeof value !== "string") return null;
	const t = value.trim();
	if (!t || t.length > max || CONTROL.test(t)) return null;
	return t;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function requireId(id: unknown, message: string): string {
	if (typeof id !== "string" || !ID.test(id)) throw new ChargebackError(message, 404);
	return id;
}

// ------------------------------------------------------------------ reads

export async function chargebackMode(organisationId: string): Promise<ChargebackMode> {
	const row = await prisma.chargebackSettings.findUnique({ where: { organisationId }, select: { mode: true } });
	return isChargebackMode(row?.mode) ? row!.mode as ChargebackMode : "showback";
}

export async function loadChargeback(caller: ChargebackCaller): Promise<ChargebackConfig> {
	const org = caller.organisationId;
	const [centres, rules, projects, members, mode] = await Promise.all([
		prisma.costCentre.findMany({ where: { organisationId: org }, include: { mappings: true }, orderBy: [{ code: "asc" }] }),
		prisma.costAllocationRule.findMany({ where: { organisationId: org }, orderBy: [{ createdAt: "asc" }] }),
		prisma.project.findMany({ where: { organisationId: org }, select: { id: true, name: true }, orderBy: [{ name: "asc" }] }),
		prisma.organisationUser.findMany({ where: { organisationId: org }, select: { user: { select: { id: true, email: true } } } }),
		chargebackMode(org),
	]);
	const projectName = new Map(projects.map((p) => [p.id, p.name]));
	const people = members.map((x) => x.user).filter((u): u is { id: string; email: string } => !!u);
	const emailOf = new Map(people.map((u) => [u.id, u.email]));
	const costCentres: CostCentreView[] = centres.map((c) => ({
		id: c.id,
		name: c.name,
		code: c.code,
		ownerUserId: c.ownerUserId,
		ownerEmail: c.ownerUserId ? (emailOf.get(c.ownerUserId) ?? null) : null,
		mappings: c.mappings
			.map((x) => ({ id: x.id, kind: x.kind as CostCentreKind, value: x.value, label: x.kind === "project" ? (projectName.get(x.value) ?? x.value) : x.value }))
			.sort((a, b) => a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label)),
	}));
	return {
		canManage: caller.canManage,
		mode,
		costCentres,
		rules: rules.map((r) => ruleView(r, projectName)),
		projects,
		members: people.sort((a, b) => a.email.localeCompare(b.email)),
	};
}

type RuleRow = { id: string; name: string; projectId: string | null; method: string; targets: unknown; enabled: boolean };

export function targetsOf(raw: unknown): AllocationTarget[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter(isRecord)
		.filter((t) => typeof t.costCentreId === "string" && ID.test(t.costCentreId))
		.map((t) => ({ costCentreId: t.costCentreId as string, percent: typeof t.percent === "number" && Number.isFinite(t.percent) ? t.percent : null }));
}

function ruleView(r: RuleRow, projectName: Map<string, string>): AllocationRuleView {
	return {
		id: r.id,
		name: r.name,
		projectId: r.projectId,
		projectName: r.projectId ? (projectName.get(r.projectId) ?? null) : null,
		method: isAllocationMethod(r.method) ? r.method : "even",
		targets: targetsOf(r.targets),
		enabled: r.enabled,
	};
}

// ------------------------------------------------------------------ settings

export async function setChargebackMode(caller: ChargebackCaller, body: unknown): Promise<{ mode: ChargebackMode }> {
	const m = getMessage();
	if (!isRecord(body) || !isChargebackMode(body.mode)) throw new ChargebackError(m.CHARGEBACK_INVALID_MODE, 400);
	await prisma.chargebackSettings.upsert({
		where: { organisationId: caller.organisationId },
		create: { organisationId: caller.organisationId, mode: body.mode, updatedByUserId: caller.userId },
		update: { mode: body.mode, updatedByUserId: caller.userId },
	});
	return { mode: body.mode };
}

// ------------------------------------------------------------- cost centres

async function checkOwner(caller: ChargebackCaller, ownerUserId: string | null) {
	if (!ownerUserId) return;
	const member = await prisma.organisationUser.findFirst({ where: { organisationId: caller.organisationId, userId: ownerUserId }, select: { id: true } });
	if (!member) throw new ChargebackError(getMessage().CHARGEBACK_INVALID_OWNER, 400);
}

function centreInput(body: unknown, base?: { name: string; code: string; ownerUserId: string | null }) {
	const m = getMessage();
	if (!isRecord(body)) throw new ChargebackError(m.CHARGEBACK_INVALID_BODY, 400);
	const name = body.name === undefined && base ? base.name : text(body.name, MAX_NAME);
	if (!name) throw new ChargebackError(m.CHARGEBACK_INVALID_NAME, 400);
	const code = body.code === undefined && base ? base.code : text(body.code, 40);
	if (!code || !CODE.test(code)) throw new ChargebackError(m.CHARGEBACK_INVALID_CODE, 400);
	let ownerUserId = base?.ownerUserId ?? null;
	if (body.ownerUserId !== undefined) {
		if (body.ownerUserId === null || body.ownerUserId === "") ownerUserId = null;
		else if (typeof body.ownerUserId === "string" && ID.test(body.ownerUserId)) ownerUserId = body.ownerUserId;
		else throw new ChargebackError(m.CHARGEBACK_INVALID_OWNER, 400);
	}
	return { name, code, ownerUserId };
}

function duplicateCode(err: unknown): boolean {
	return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

export async function createCostCentre(caller: ChargebackCaller, body: unknown): Promise<{ id: string }> {
	const input = centreInput(body);
	await checkOwner(caller, input.ownerUserId);
	try {
		const row = await prisma.costCentre.create({ data: { organisationId: caller.organisationId, ...input } });
		return { id: row.id };
	} catch (err) {
		if (duplicateCode(err)) throw new ChargebackError(getMessage().CHARGEBACK_DUPLICATE_CODE, 409);
		throw err;
	}
}

export async function updateCostCentre(caller: ChargebackCaller, rawId: unknown, body: unknown): Promise<{ id: string }> {
	const m = getMessage();
	const id = requireId(rawId, m.CHARGEBACK_NOT_FOUND);
	const existing = await prisma.costCentre.findFirst({ where: { id, organisationId: caller.organisationId } });
	if (!existing) throw new ChargebackError(m.CHARGEBACK_NOT_FOUND, 404);
	const input = centreInput(body, existing);
	await checkOwner(caller, input.ownerUserId);
	try {
		const { count } = await prisma.costCentre.updateMany({ where: { id, organisationId: caller.organisationId }, data: input });
		if (!count) throw new ChargebackError(m.CHARGEBACK_NOT_FOUND, 404);
	} catch (err) {
		if (duplicateCode(err)) throw new ChargebackError(m.CHARGEBACK_DUPLICATE_CODE, 409);
		throw err;
	}
	return { id };
}

/** Removes a cost centre and its mappings; rules lose it as a target, and a rule left with none is removed. */
export async function deleteCostCentre(caller: ChargebackCaller, rawId: unknown): Promise<{ id: string }> {
	const m = getMessage();
	const id = requireId(rawId, m.CHARGEBACK_NOT_FOUND);
	const { count } = await prisma.costCentre.deleteMany({ where: { id, organisationId: caller.organisationId } });
	if (!count) throw new ChargebackError(m.CHARGEBACK_NOT_FOUND, 404);
	const rules = await prisma.costAllocationRule.findMany({ where: { organisationId: caller.organisationId } });
	for (const rule of rules) {
		const targets = targetsOf(rule.targets);
		if (!targets.some((t) => t.costCentreId === id)) continue;
		const left = targets.filter((t) => t.costCentreId !== id);
		if (left.length) await prisma.costAllocationRule.updateMany({ where: { id: rule.id, organisationId: caller.organisationId }, data: { targets: left as unknown as Prisma.InputJsonValue } });
		else await prisma.costAllocationRule.deleteMany({ where: { id: rule.id, organisationId: caller.organisationId } });
	}
	return { id };
}

// ----------------------------------------------------------------- mappings

async function normaliseMapping(caller: ChargebackCaller, kind: unknown, rawValue: unknown, projects?: { id: string; name: string }[]): Promise<{ kind: CostCentreKind; value: string }> {
	const m = getMessage();
	if (!isCostCentreKind(kind)) throw new ChargebackError(m.CHARGEBACK_INVALID_KIND, 400);
	const value = text(rawValue, MAX_VALUE);
	if (!value) throw new ChargebackError(m.CHARGEBACK_INVALID_VALUE, 400);
	if (kind === "project") {
		const list = projects ?? (await prisma.project.findMany({ where: { organisationId: caller.organisationId }, select: { id: true, name: true } }));
		const found = list.find((p) => p.id === value) ?? list.find((p) => p.name.trim().toLowerCase() === value.toLowerCase());
		if (!found) throw new ChargebackError(m.CHARGEBACK_UNKNOWN_PROJECT(value), 400);
		return { kind, value: found.id };
	}
	if (kind === "api_key" && !ID.test(value)) throw new ChargebackError(m.CHARGEBACK_INVALID_VALUE, 400);
	return { kind, value };
}

/** Maps one thing to a cost centre, moving it from another if it was mapped. */
export async function addMapping(caller: ChargebackCaller, body: unknown): Promise<{ id: string; moved: boolean }> {
	const m = getMessage();
	if (!isRecord(body)) throw new ChargebackError(m.CHARGEBACK_INVALID_BODY, 400);
	const centreId = requireId(body.costCentreId, m.CHARGEBACK_NOT_FOUND);
	const centre = await prisma.costCentre.findFirst({ where: { id: centreId, organisationId: caller.organisationId }, select: { id: true } });
	if (!centre) throw new ChargebackError(m.CHARGEBACK_NOT_FOUND, 404);
	const { kind, value } = await normaliseMapping(caller, body.kind, body.value);
	const key = { organisationId_kind_value: { organisationId: caller.organisationId, kind, value } };
	const before = await prisma.costCentreMapping.findUnique({ where: key, select: { costCentreId: true } });
	const row = await prisma.costCentreMapping.upsert({
		where: key,
		create: { organisationId: caller.organisationId, costCentreId: centre.id, kind, value },
		update: { costCentreId: centre.id },
	});
	return { id: row.id, moved: !!before && before.costCentreId !== centre.id };
}

export async function deleteMapping(caller: ChargebackCaller, rawId: unknown): Promise<{ id: string }> {
	const m = getMessage();
	const id = requireId(rawId, m.CHARGEBACK_MAPPING_NOT_FOUND);
	const { count } = await prisma.costCentreMapping.deleteMany({ where: { id, organisationId: caller.organisationId } });
	if (!count) throw new ChargebackError(m.CHARGEBACK_MAPPING_NOT_FOUND, 404);
	return { id };
}

/**
 * Imports mappings from CSV: `kind,value,cost_centre_code[,cost_centre_name]`
 * with that header. A code not yet known is created when a name is given.
 * All or nothing: any bad line and nothing is written. `dryRun` checks only.
 */
export async function importMappings(caller: ChargebackCaller, body: unknown): Promise<MappingImportResult> {
	const m = getMessage();
	if (!isRecord(body) || typeof body.csv !== "string") throw new ChargebackError(m.CHARGEBACK_INVALID_BODY, 400);
	if (body.csv.length > MAX_IMPORT_BYTES) throw new ChargebackError(m.CHARGEBACK_IMPORT_TOO_LARGE, 413);
	const dryRun = body.dryRun === true;
	const rows = parseCsv(body.csv);
	const result: MappingImportResult = { dryRun, applied: 0, createdCostCentres: 0, moved: 0, errors: [] };
	if (!rows.length) {
		result.errors.push({ line: 1, message: m.CHARGEBACK_IMPORT_EMPTY });
		return result;
	}
	const header = rows[0].map((h) => h.trim().toLowerCase());
	const col = (name: string) => header.indexOf(name);
	const [kindAt, valueAt, codeAt, nameAt] = [col("kind"), col("value"), col("cost_centre_code"), col("cost_centre_name")];
	if (kindAt < 0 || valueAt < 0 || codeAt < 0) {
		result.errors.push({ line: 1, message: m.CHARGEBACK_IMPORT_HEADER });
		return result;
	}
	const body_ = rows.slice(1).filter((r) => r.some((c) => c.trim() !== ""));
	if (body_.length > MAX_IMPORT_ROWS) throw new ChargebackError(m.CHARGEBACK_IMPORT_TOO_LARGE, 413);

	const [centres, projects, existing] = await Promise.all([
		prisma.costCentre.findMany({ where: { organisationId: caller.organisationId }, select: { id: true, code: true } }),
		prisma.project.findMany({ where: { organisationId: caller.organisationId }, select: { id: true, name: true } }),
		prisma.costCentreMapping.findMany({ where: { organisationId: caller.organisationId }, select: { kind: true, value: true, costCentreId: true } }),
	]);
	const byCode = new Map(centres.map((c) => [c.code.toLowerCase(), c.id]));
	const toCreate = new Map<string, { code: string; name: string }>();
	const planned = new Map<string, { kind: CostCentreKind; value: string; code: string }>();

	for (let i = 0; i < body_.length; i++) {
		const line = i + 2;
		const r = body_[i];
		try {
			const { kind, value } = await normaliseMapping(caller, r[kindAt]?.trim().toLowerCase(), r[valueAt], projects);
			const code = text(r[codeAt], 40);
			if (!code || !CODE.test(code)) throw new ChargebackError(m.CHARGEBACK_INVALID_CODE, 400);
			if (!byCode.has(code.toLowerCase()) && !toCreate.has(code.toLowerCase())) {
				const name = nameAt >= 0 ? text(r[nameAt], MAX_NAME) : null;
				if (!name) throw new ChargebackError(m.CHARGEBACK_IMPORT_UNKNOWN_CODE(code), 400);
				toCreate.set(code.toLowerCase(), { code, name });
			}
			const key = `${kind}\u0000${value}`;
			if (planned.has(key)) throw new ChargebackError(m.CHARGEBACK_IMPORT_DUPLICATE, 400);
			planned.set(key, { kind, value, code });
		} catch (err) {
			result.errors.push({ line, message: err instanceof ChargebackError ? err.message : m.CHARGEBACK_INVALID_BODY });
		}
		if (result.errors.length >= 50) break;
	}
	if (result.errors.length) return result;

	const current = new Map(existing.map((e) => [`${e.kind}\u0000${e.value}`, e.costCentreId]));
	result.createdCostCentres = toCreate.size;
	if (dryRun) {
		for (const [key, p] of Array.from(planned.entries())) {
			const target = byCode.get(p.code.toLowerCase());
			if (current.has(key) && current.get(key) !== target) result.moved++;
		}
		result.applied = planned.size;
		return result;
	}
	await prisma.$transaction(async (tx) => {
		for (const c of Array.from(toCreate.values())) {
			const row = await tx.costCentre.create({ data: { organisationId: caller.organisationId, code: c.code, name: c.name } });
			byCode.set(c.code.toLowerCase(), row.id);
		}
		for (const [key, p] of Array.from(planned.entries())) {
			const centreId = byCode.get(p.code.toLowerCase())!;
			if (current.has(key) && current.get(key) !== centreId) result.moved++;
			await tx.costCentreMapping.upsert({
				where: { organisationId_kind_value: { organisationId: caller.organisationId, kind: p.kind, value: p.value } },
				create: { organisationId: caller.organisationId, costCentreId: centreId, kind: p.kind, value: p.value },
				update: { costCentreId: centreId },
			});
			result.applied++;
		}
	});
	return result;
}

// -------------------------------------------------------------------- rules

async function ruleInput(caller: ChargebackCaller, body: unknown, base?: RuleRow) {
	const m = getMessage();
	if (!isRecord(body)) throw new ChargebackError(m.CHARGEBACK_INVALID_BODY, 400);
	const name = body.name === undefined && base ? base.name : text(body.name, MAX_NAME);
	if (!name) throw new ChargebackError(m.CHARGEBACK_INVALID_NAME, 400);
	const method = body.method === undefined && base ? base.method : body.method;
	if (!isAllocationMethod(method)) throw new ChargebackError(m.CHARGEBACK_INVALID_METHOD, 400);
	let projectId = base?.projectId ?? null;
	if (body.projectId !== undefined) {
		if (body.projectId === null || body.projectId === "") projectId = null;
		else {
			const id = requireId(body.projectId, m.CHARGEBACK_UNKNOWN_PROJECT(String(body.projectId).slice(0, 64)));
			const project = await prisma.project.findFirst({ where: { id, organisationId: caller.organisationId }, select: { id: true } });
			if (!project) throw new ChargebackError(m.CHARGEBACK_UNKNOWN_PROJECT(id), 400);
			projectId = id;
		}
	}
	let enabled = base?.enabled ?? true;
	if (body.enabled !== undefined) {
		if (typeof body.enabled !== "boolean") throw new ChargebackError(m.CHARGEBACK_INVALID_BODY, 400);
		enabled = body.enabled;
	}
	let targets = base ? targetsOf(base.targets) : [];
	if (body.targets !== undefined || !base) {
		if (!Array.isArray(body.targets) || !body.targets.length || body.targets.length > MAX_TARGETS) throw new ChargebackError(m.CHARGEBACK_INVALID_TARGETS, 400);
		const parsed: AllocationTarget[] = [];
		for (const t of body.targets) {
			if (!isRecord(t) || typeof t.costCentreId !== "string" || !ID.test(t.costCentreId)) throw new ChargebackError(m.CHARGEBACK_INVALID_TARGETS, 400);
			if (parsed.some((p) => p.costCentreId === t.costCentreId)) throw new ChargebackError(m.CHARGEBACK_INVALID_TARGETS, 400);
			let percent: number | null = null;
			if (method === "fixed") {
				if (typeof t.percent !== "number" || !Number.isFinite(t.percent) || t.percent <= 0 || t.percent > 100) throw new ChargebackError(m.CHARGEBACK_INVALID_PERCENT, 400);
				percent = Math.round(t.percent * 100) / 100;
			}
			parsed.push({ costCentreId: t.costCentreId, percent });
		}
		targets = parsed;
	}
	if (method === "fixed") {
		const sum = targets.reduce((a, t) => a + (t.percent ?? 0), 0);
		if (targets.some((t) => t.percent === null) || sum > 100.0001) throw new ChargebackError(m.CHARGEBACK_INVALID_PERCENT, 400);
	} else {
		targets = targets.map((t) => ({ costCentreId: t.costCentreId, percent: null }));
	}
	const known = await prisma.costCentre.findMany({ where: { organisationId: caller.organisationId, id: { in: targets.map((t) => t.costCentreId) } }, select: { id: true } });
	if (known.length !== targets.length) throw new ChargebackError(m.CHARGEBACK_INVALID_TARGETS, 400);
	return { name, method, projectId, enabled, targets: targets as unknown as Prisma.InputJsonValue };
}

export async function createRule(caller: ChargebackCaller, body: unknown): Promise<{ id: string }> {
	const data = await ruleInput(caller, body);
	const row = await prisma.costAllocationRule.create({ data: { organisationId: caller.organisationId, ...data } });
	return { id: row.id };
}

export async function updateRule(caller: ChargebackCaller, rawId: unknown, body: unknown): Promise<{ id: string }> {
	const m = getMessage();
	const id = requireId(rawId, m.CHARGEBACK_RULE_NOT_FOUND);
	const existing = await prisma.costAllocationRule.findFirst({ where: { id, organisationId: caller.organisationId } });
	if (!existing) throw new ChargebackError(m.CHARGEBACK_RULE_NOT_FOUND, 404);
	const data = await ruleInput(caller, body, existing);
	const { count } = await prisma.costAllocationRule.updateMany({ where: { id, organisationId: caller.organisationId }, data });
	if (!count) throw new ChargebackError(m.CHARGEBACK_RULE_NOT_FOUND, 404);
	return { id };
}

export async function deleteRule(caller: ChargebackCaller, rawId: unknown): Promise<{ id: string }> {
	const m = getMessage();
	const id = requireId(rawId, m.CHARGEBACK_RULE_NOT_FOUND);
	const { count } = await prisma.costAllocationRule.deleteMany({ where: { id, organisationId: caller.organisationId } });
	if (!count) throw new ChargebackError(m.CHARGEBACK_RULE_NOT_FOUND, 404);
	return { id };
}
