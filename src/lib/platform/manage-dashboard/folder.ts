import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import { Folder } from "@/types/manage-dashboard";
import { dataCollector } from "../common";
import {
	SHIELD360_BOARD_TABLE_NAME,
	SHIELD360_FOLDER_TABLE_NAME,
} from "./table-details";
import Sanitizer from "@/utils/sanitizer";
import getMessage from "@/constants/messages";
import { jsonStringify } from "@/utils/json";

export function getFolderById(id: string) {
	const query = `
		SELECT id, title, description, parent_id AS parentId, created_at AS createdAt, updated_at AS updatedAt, tags
		FROM ${SHIELD360_FOLDER_TABLE_NAME} 
		WHERE id = '${Sanitizer.sanitizeValue(id)}'
	`;

	return dataCollector({ query });
}

export function getFolders() {
	const query = `
		SELECT id, title, description, parent_id AS parentId, created_at AS createdAt, updated_at AS updatedAt, tags
		FROM ${SHIELD360_FOLDER_TABLE_NAME} 
	`;

	return dataCollector({ query });
}

export function createFolder(folder: Folder) {
	const sanitizedFolder = Sanitizer.sanitizeObject(folder);

	return dataCollector(
		{
			table: SHIELD360_FOLDER_TABLE_NAME,
			values: [
				{
					title: sanitizedFolder.title,
					description: sanitizedFolder.description,
					parent_id: sanitizedFolder.parentId,
					tags: jsonStringify(sanitizedFolder.tags),
				},
			],
		},
		"insert"
	);
}

export async function updateFolder(folder: Folder) {
	const sanitizedFolder = Sanitizer.sanitizeObject(folder);

	const updateValues = [
		sanitizedFolder.title && `title = '${sanitizedFolder.title}'`,
		sanitizedFolder.description &&
			`description = '${sanitizedFolder.description}'`,
		`parent_id = '${sanitizedFolder.parentId}'`,
		// SHIELD: stringify the raw value, then escape (not the other way round).
		folder.tags && `tags = '${escapeClickHouseString(jsonStringify(folder.tags))}'`,
		`updated_at = NOW()`,
	];

	const query = `
		ALTER TABLE ${SHIELD360_FOLDER_TABLE_NAME}
		UPDATE 
			${updateValues.filter((e) => e).join(" , ")}
		WHERE id = '${sanitizedFolder.id}'
	`;

	const { err, data } = await dataCollector({ query }, "exec");

	if (err || !(data as { query_id: string }).query_id)
		return { err: getMessage().FOLDER_UPDATE_FAILED };

	return { data: getMessage().FOLDER_UPDATED_SUCCESSFULLY };
}

export async function deleteFolder(id: string) {
	const doesFolderHasBoardsQuery = `SELECT CAST(COUNT(*) AS INTEGER) as count FROM ${SHIELD360_BOARD_TABLE_NAME} WHERE parent_id = '${Sanitizer.sanitizeValue(
		id
	)}'`;
	const doesFolderHasFoldersQuery = `SELECT CAST(COUNT(*) AS INTEGER) as count FROM ${SHIELD360_FOLDER_TABLE_NAME} WHERE parent_id = '${Sanitizer.sanitizeValue(
		id
	)}'`;

	const [{ data: doesFolderHasBoards }, { data: doesFolderHasFolders }] =
		await Promise.all([
			dataCollector({ query: doesFolderHasBoardsQuery }),
			dataCollector({ query: doesFolderHasFoldersQuery }),
		]);

	if (
		(doesFolderHasBoards as any)[0].count ||
		(doesFolderHasFolders as any)[0].count
	) {
		return { err: getMessage().FOLDER_DELETE_FAILED };
	}

	const query = `
		DELETE FROM ${SHIELD360_FOLDER_TABLE_NAME} 
		WHERE id = '${Sanitizer.sanitizeValue(id)}'
	`;

	const { err, data } = await dataCollector({ query }, "exec");

	if (err || !(data as { query_id: string }).query_id)
		return { err: getMessage().FOLDER_DELETE_FAILED };

	return { data: getMessage().FOLDER_DELETED_SUCCESSFULLY };
}
