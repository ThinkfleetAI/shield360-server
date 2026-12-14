import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { StaleChangeError } from "./hash";
import type { PendingRow, Target } from "./store";

// SHIELD: change control — applying an approved feature-flag segment change.
// Its own module, loaded only when one is approved. The payload is validated
// again exactly as submitted, the environment must still be a project's of the
// organisation, and an update or delete applies only while the segment is
// still the version it was made against (and a delete only while no flag
// names it).

export const segmentTarget: Target = {
	async validate(row: PendingRow) {
		const { parseSegmentPayload } = await import("@/lib/platform/flags/segments");
		if (!row.databaseConfigId || !row.projectId) return getMessage().CHANGE_NO_LONGER_VALID;
		const config = await prisma.databaseConfig.findUnique({
			where: { id: row.databaseConfigId },
			select: { projectId: true, project: { select: { organisationId: true } } },
		});
		if (!config || config.projectId !== row.projectId || config.project?.organisationId !== row.organisationId) throw new StaleChangeError();
		return parseSegmentPayload(row.payload) ? null : getMessage().CHANGE_NO_LONGER_VALID;
	},
	async apply(tx, row, approverUserId) {
		const { FlagError } = await import("@/lib/platform/flags/errors");
		const segments = await import("@/lib/platform/flags/segments");
		const payload = segments.parseSegmentPayload(row.payload)!;
		const writer = { organisationId: row.organisationId, projectId: row.projectId!, databaseConfigId: row.databaseConfigId!, userId: row.authorUserId };
		try {
			if (payload.op === "create") {
				if (row.baseHash !== segments.NEW_SEGMENT_HASH) throw new StaleChangeError();
				const created = await segments.writeSegment(tx, writer, null, payload);
				await tx.pendingPolicyChange.update({ where: { id: row.id }, data: { targetId: created!.id } });
				row.targetId = created!.id;
				return { key: created!.key, version: created!.version, approvedBy: approverUserId };
			}
			const live = await segments.findSegmentRow(writer.databaseConfigId, row.targetId, tx);
			if (segments.segmentHash(live) !== row.baseHash) throw new StaleChangeError();
			const written = await segments.writeSegment(tx, writer, live, payload);
			return { key: live.key, version: written?.version ?? null, approvedBy: approverUserId };
		} catch (err) {
			if (err instanceof FlagError && (err.status === 404 || err.status === 409)) throw new StaleChangeError();
			throw err;
		}
	},
	async after(row, applied) {
		const segments = await import("@/lib/platform/flags/segments");
		if (!applied) return;
		const result = applied as { key: string; version: number | null };
		await segments.auditSegment(`feature-flag-segment.${row.operation}`, { databaseConfigId: row.databaseConfigId!, projectId: row.projectId! }, row.targetId, {
			key: result.key,
			...(result.version ? { version: result.version } : {}),
			approvedChange: row.id,
		});
	},
};
