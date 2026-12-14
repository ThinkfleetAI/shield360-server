import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { MAX_SAVED_VIEWS_PER_PERSON, sanitizeSavedViewFilters, savedViewName, type SavedView, type SavedViewFilters, type SavedViewSignal } from "./filters";
import { SavedViewError, type SavedViewScope } from "./scope";

// SHIELD: saved views — a person's own views and the views shared in this
// environment. Only the person who saved a view renames, shares or deletes it.

type Row = { id: string; name: string; shared: boolean; createdByUserId: string; filters: unknown; updatedAt: Date };

const toView = (row: Row, userId: string): SavedView => ({
	id: row.id,
	name: row.name,
	shared: row.shared,
	mine: row.createdByUserId === userId,
	filters: row.filters as SavedViewFilters,
	updatedAt: row.updatedAt.toISOString(),
});

export async function listSavedViews(scope: SavedViewScope, signal: SavedViewSignal): Promise<SavedView[]> {
	const rows = await prisma.telemetrySavedView.findMany({
		where: { databaseConfigId: scope.databaseConfigId, signal, OR: [{ createdByUserId: scope.userId }, { shared: true }] },
		orderBy: { name: "asc" },
		take: 200,
	});
	return rows.map((r) => toView(r, scope.userId));
}

export async function createSavedView(scope: SavedViewScope, signal: SavedViewSignal, body: Record<string, unknown>): Promise<SavedView> {
	const m = getMessage();
	const name = savedViewName(body.name);
	const filters = sanitizeSavedViewFilters(body.filters);
	if (!name || !filters || (body.shared !== undefined && typeof body.shared !== "boolean")) throw new SavedViewError(m.SAVED_VIEWS_INVALID, 400);
	const count = await prisma.telemetrySavedView.count({ where: { databaseConfigId: scope.databaseConfigId, createdByUserId: scope.userId } });
	if (count >= MAX_SAVED_VIEWS_PER_PERSON) throw new SavedViewError(m.SAVED_VIEWS_LIMIT, 409);
	const row = await prisma.telemetrySavedView.create({
		data: {
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			databaseConfigId: scope.databaseConfigId,
			signal,
			name,
			filters: filters as unknown as Prisma.InputJsonObject,
			shared: body.shared === true,
			createdByUserId: scope.userId,
		},
	});
	return toView(row, scope.userId);
}

async function ownView(scope: SavedViewScope, signal: SavedViewSignal, id: string) {
	const m = getMessage();
	if (!/^[a-z0-9]{1,40}$/i.test(id)) throw new SavedViewError(m.SAVED_VIEWS_INVALID, 400);
	const row = await prisma.telemetrySavedView.findFirst({ where: { id, databaseConfigId: scope.databaseConfigId, signal } });
	if (!row || (!row.shared && row.createdByUserId !== scope.userId)) throw new SavedViewError(m.SAVED_VIEWS_NOT_FOUND, 404);
	if (row.createdByUserId !== scope.userId) throw new SavedViewError(m.SAVED_VIEWS_NOT_OWNER, 403);
	return row;
}

export async function updateSavedView(scope: SavedViewScope, signal: SavedViewSignal, id: string, body: Record<string, unknown>): Promise<SavedView> {
	const m = getMessage();
	const data: { name?: string; shared?: boolean; filters?: Prisma.InputJsonObject } = {};
	if (body.name !== undefined) {
		const name = savedViewName(body.name);
		if (!name) throw new SavedViewError(m.SAVED_VIEWS_INVALID, 400);
		data.name = name;
	}
	if (body.shared !== undefined) {
		if (typeof body.shared !== "boolean") throw new SavedViewError(m.SAVED_VIEWS_INVALID, 400);
		data.shared = body.shared;
	}
	if (body.filters !== undefined) {
		const filters = sanitizeSavedViewFilters(body.filters);
		if (!filters) throw new SavedViewError(m.SAVED_VIEWS_INVALID, 400);
		data.filters = filters as unknown as Prisma.InputJsonObject;
	}
	if (!Object.keys(data).length) throw new SavedViewError(m.SAVED_VIEWS_INVALID, 400);
	await ownView(scope, signal, id);
	return toView(await prisma.telemetrySavedView.update({ where: { id }, data }), scope.userId);
}

export async function deleteSavedView(scope: SavedViewScope, signal: SavedViewSignal, id: string): Promise<{ id: string }> {
	await ownView(scope, signal, id);
	await prisma.telemetrySavedView.delete({ where: { id } });
	return { id };
}
