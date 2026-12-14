import prisma from "@/lib/prisma";
import { userNames } from "@/lib/platform/governance/user-names";
import { isEditableField, type EditInput, type InvestigationSource, type TemplateEdits } from "../template";

// SHIELD: investigation template — analysts' edits, per record and section.
// Every read and write names the organization (and the project or
// environment the record belongs to, when it has one); the caller has
// already found the record in that scope, so a record id from elsewhere
// reads nothing and writes nothing.

export type EditScope = { organisationId: string; projectId?: string | null; databaseConfigId?: string | null };

const where = (scope: EditScope, source: InvestigationSource, recordId: string) => ({
	organisationId: scope.organisationId,
	sourceType: source,
	recordId,
	...(scope.projectId ? { projectId: scope.projectId } : {}),
	...(scope.databaseConfigId ? { databaseConfigId: scope.databaseConfigId } : {}),
});

/** The record's edits, with who made each (a display name when the viewer may see one). */
export async function readEdits(scope: EditScope, source: InvestigationSource, recordId: string, options: { names: boolean } = { names: true }): Promise<TemplateEdits> {
	const rows = await prisma.investigationEdit.findMany({
		where: where(scope, source, recordId),
		select: { field: true, value: true, editedByUserId: true, updatedAt: true },
		take: 20,
	});
	const names = options.names ? await userNames(rows.map((r) => r.editedByUserId), { auditor: false }) : {};
	const out: TemplateEdits = {};
	for (const row of rows) {
		if (!isEditableField(row.field) || !row.value) continue;
		out[row.field] = {
			field: row.field,
			value: row.value,
			editedByUserId: row.editedByUserId,
			editedByName: row.editedByUserId ? (names[row.editedByUserId] ?? null) : null,
			editedAt: row.updatedAt.toISOString(),
		};
	}
	return out;
}

/** Saves one section's edit, or clears it when the value is empty. Whether anything changed. */
export async function saveEdit(scope: EditScope, source: InvestigationSource, recordId: string, input: EditInput, userId: string): Promise<{ changed: boolean; cleared: boolean }> {
	const key = { organisationId: scope.organisationId, sourceType: source, recordId, field: input.field };
	if (!input.value) {
		const removed = await prisma.investigationEdit.deleteMany({ where: { ...where(scope, source, recordId), field: input.field } });
		return { changed: removed.count > 0, cleared: true };
	}
	const existing = await prisma.investigationEdit.findUnique({ where: { organisationId_sourceType_recordId_field: key }, select: { value: true, projectId: true, databaseConfigId: true } });
	// A row from another scope under the same record id is never overwritten.
	if (existing && ((scope.projectId && existing.projectId !== scope.projectId) || (scope.databaseConfigId && existing.databaseConfigId !== scope.databaseConfigId))) return { changed: false, cleared: false };
	if (existing?.value === input.value) return { changed: false, cleared: false };
	await prisma.investigationEdit.upsert({
		where: { organisationId_sourceType_recordId_field: key },
		create: { ...key, projectId: scope.projectId ?? null, databaseConfigId: scope.databaseConfigId ?? null, value: input.value, editedByUserId: userId },
		update: { value: input.value, editedByUserId: userId },
	});
	return { changed: true, cleared: false };
}
