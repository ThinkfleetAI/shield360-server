import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { FUNNEL_LIMITS, FunnelInputError, parseFunnelDefinition, type FunnelDefinition } from "@/lib/platform/traces/funnel";
import { SavedViewError, type SavedViewScope } from "@/lib/platform/saved-views/scope";

// SHIELD: trace funnels — saved funnels of one environment (database config),
// like saved views: a person's own and the shared ones. Only the person who
// saved a funnel changes or deletes it.

export type SavedFunnel = { id: string; name: string; shared: boolean; mine: boolean; definition: FunnelDefinition; updatedAt: string };

type Row = { id: string; name: string; shared: boolean; createdByUserId: string; definition: unknown; updatedAt: Date };

const ID = /^[a-z0-9]{1,40}$/i;

const toView = (row: Row, userId: string): SavedFunnel => ({
	id: row.id,
	name: row.name,
	shared: row.shared,
	mine: row.createdByUserId === userId,
	definition: row.definition as FunnelDefinition,
	updatedAt: row.updatedAt.toISOString(),
});

/** A funnel problem in words. */
export function funnelProblem(err: unknown): string | null {
	if (!(err instanceof FunnelInputError)) return null;
	const m = getMessage();
	const reason = m.TRACE_FUNNEL_ERRORS[err.code] || m.TRACE_FUNNEL_ERRORS.step;
	return err.step === undefined ? reason : m.TRACE_FUNNEL_STEP_PROBLEM(err.step + 1, reason);
}

function nameOf(v: unknown): string | null {
	if (typeof v !== "string") return null;
	const name = v.trim();
	return name && name.length <= 120 && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
}

function definitionOf(v: unknown): FunnelDefinition {
	try {
		return parseFunnelDefinition(v);
	} catch (err) {
		throw new SavedViewError(funnelProblem(err) || getMessage().TRACE_FUNNEL_INVALID, 400);
	}
}

export async function listFunnels(scope: SavedViewScope): Promise<SavedFunnel[]> {
	const rows = await prisma.traceFunnel.findMany({
		where: { databaseConfigId: scope.databaseConfigId, OR: [{ createdByUserId: scope.userId }, { shared: true }] },
		orderBy: { name: "asc" },
		take: 200,
	});
	return rows.map((r) => toView(r, scope.userId));
}

export async function createFunnel(scope: SavedViewScope, body: Record<string, unknown>): Promise<SavedFunnel> {
	const m = getMessage();
	const name = nameOf(body.name);
	if (!name || (body.shared !== undefined && typeof body.shared !== "boolean")) throw new SavedViewError(m.TRACE_FUNNEL_INVALID, 400);
	const definition = definitionOf(body.definition);
	const count = await prisma.traceFunnel.count({ where: { databaseConfigId: scope.databaseConfigId, createdByUserId: scope.userId } });
	if (count >= FUNNEL_LIMITS.maxSaved) throw new SavedViewError(m.TRACE_FUNNEL_LIMIT(FUNNEL_LIMITS.maxSaved), 409);
	const row = await prisma.traceFunnel.create({
		data: {
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			databaseConfigId: scope.databaseConfigId,
			name,
			definition: definition as unknown as Prisma.InputJsonObject,
			shared: body.shared === true,
			createdByUserId: scope.userId,
		},
	});
	return toView(row, scope.userId);
}

/** A funnel the caller can see; `own` also requires they saved it. */
async function findFunnel(scope: SavedViewScope, id: unknown, own: boolean) {
	const m = getMessage();
	if (typeof id !== "string" || !ID.test(id)) throw new SavedViewError(m.TRACE_FUNNEL_NOT_FOUND, 404);
	const row = await prisma.traceFunnel.findFirst({ where: { id, databaseConfigId: scope.databaseConfigId } });
	if (!row || (!row.shared && row.createdByUserId !== scope.userId)) throw new SavedViewError(m.TRACE_FUNNEL_NOT_FOUND, 404);
	if (own && row.createdByUserId !== scope.userId) throw new SavedViewError(m.TRACE_FUNNEL_NOT_OWNER, 403);
	return row;
}

export async function getFunnel(scope: SavedViewScope, id: unknown): Promise<SavedFunnel> {
	return toView(await findFunnel(scope, id, false), scope.userId);
}

export async function updateFunnel(scope: SavedViewScope, id: unknown, body: Record<string, unknown>): Promise<SavedFunnel> {
	const m = getMessage();
	const data: { name?: string; shared?: boolean; definition?: Prisma.InputJsonObject } = {};
	if (body.name !== undefined) {
		const name = nameOf(body.name);
		if (!name) throw new SavedViewError(m.TRACE_FUNNEL_INVALID, 400);
		data.name = name;
	}
	if (body.shared !== undefined) {
		if (typeof body.shared !== "boolean") throw new SavedViewError(m.TRACE_FUNNEL_INVALID, 400);
		data.shared = body.shared;
	}
	if (body.definition !== undefined) data.definition = definitionOf(body.definition) as unknown as Prisma.InputJsonObject;
	if (!Object.keys(data).length) throw new SavedViewError(m.TRACE_FUNNEL_INVALID, 400);
	const row = await findFunnel(scope, id, true);
	await prisma.traceFunnel.updateMany({ where: { id: row.id, databaseConfigId: scope.databaseConfigId, createdByUserId: scope.userId }, data });
	return getFunnel(scope, row.id);
}

export async function deleteFunnel(scope: SavedViewScope, id: unknown): Promise<{ id: string }> {
	const row = await findFunnel(scope, id, true);
	await prisma.traceFunnel.deleteMany({ where: { id: row.id, databaseConfigId: scope.databaseConfigId, createdByUserId: scope.userId } });
	return { id: row.id };
}
