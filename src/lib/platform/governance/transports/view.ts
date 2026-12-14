// SHIELD: transports — stored rows to the shapes the routes send. Pure.
// Anything malformed in the stored JSON is dropped rather than trusted.

import {
	isArtifactType,
	isTransportStatus,
	transportReference,
	type ArtifactSnapshot,
	type ReleaseLogEntry,
	type TransportEvent,
	type TransportItem,
	type TransportStatus,
	type TransportView,
} from "./types";

export type TransportRow = {
	id: string;
	number: number;
	title: string;
	description: string;
	status: string;
	sourceDatabaseConfigId: string;
	targetDatabaseConfigId: string;
	sourceEnvironment: string;
	targetEnvironment: string;
	items: unknown;
	requesterUserId: string;
	approverUserId: string | null;
	releasedByUserId: string | null;
	rolledBackByUserId: string | null;
	decisionReason: string;
	rollbackReason: string;
	submittedAt: Date | null;
	decidedAt: Date | null;
	releasedAt: Date | null;
	rolledBackAt: Date | null;
	releaseLog: unknown;
	createdAt: Date;
	updatedAt: Date;
};

export type TransportEventRow = { id: string; action: string; fromStatus: string | null; toStatus: string; actorUserId: string | null; createdAt: Date };

export const TRANSPORT_SELECT = {
	id: true,
	number: true,
	title: true,
	description: true,
	status: true,
	sourceDatabaseConfigId: true,
	targetDatabaseConfigId: true,
	sourceEnvironment: true,
	targetEnvironment: true,
	items: true,
	requesterUserId: true,
	approverUserId: true,
	releasedByUserId: true,
	rolledBackByUserId: true,
	decisionReason: true,
	rollbackReason: true,
	submittedAt: true,
	decidedAt: true,
	releasedAt: true,
	rolledBackAt: true,
	releaseLog: true,
	createdAt: true,
	updatedAt: true,
} as const;

export const TRANSPORT_EVENT_SELECT = { id: true, action: true, fromStatus: true, toStatus: true, actorUserId: true, createdAt: true } as const;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function storedItems(raw: unknown): TransportItem[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter(isRecord).flatMap((r) => {
		if (!isArtifactType(r.artifactType) || typeof r.id !== "string" || typeof r.artifactKey !== "string") return [];
		return [
			{
				id: r.id,
				artifactType: r.artifactType,
				artifactKey: r.artifactKey,
				artifactName: typeof r.artifactName === "string" ? r.artifactName : r.artifactKey,
				fromVersion: typeof r.fromVersion === "string" ? r.fromVersion : "",
				toVersion: typeof r.toVersion === "string" ? r.toVersion : "",
				before: (isRecord(r.before) ? r.before : {}) as ArtifactSnapshot,
				after: (isRecord(r.after) ? r.after : {}) as ArtifactSnapshot,
			},
		];
	});
}

export function storedReleaseLog(raw: unknown): ReleaseLogEntry[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter(isRecord).flatMap((r) =>
		(r.action === "release" || r.action === "rollback") && typeof r.itemId === "string" && isArtifactType(r.artifactType)
			? [
					{
						at: String(r.at ?? ""),
						action: r.action,
						itemId: r.itemId,
						artifactType: r.artifactType,
						outcome: (["applied", "already", "conflict", "failed"].includes(String(r.outcome)) ? r.outcome : "failed") as ReleaseLogEntry["outcome"],
						code: String(r.code ?? "").slice(0, 64),
					},
				]
			: []
	);
}

export function toTransportView(row: TransportRow): TransportView {
	return {
		id: row.id,
		reference: transportReference(row.number),
		title: row.title,
		description: row.description,
		status: (isTransportStatus(row.status) ? row.status : "draft") as TransportStatus,
		sourceDatabaseConfigId: row.sourceDatabaseConfigId,
		targetDatabaseConfigId: row.targetDatabaseConfigId,
		sourceEnvironment: row.sourceEnvironment,
		targetEnvironment: row.targetEnvironment,
		requesterUserId: row.requesterUserId,
		approverUserId: row.approverUserId,
		releasedByUserId: row.releasedByUserId,
		rolledBackByUserId: row.rolledBackByUserId,
		decisionReason: row.decisionReason,
		rollbackReason: row.rollbackReason,
		submittedAt: iso(row.submittedAt),
		decidedAt: iso(row.decidedAt),
		releasedAt: iso(row.releasedAt),
		rolledBackAt: iso(row.rolledBackAt),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		items: storedItems(row.items),
		releaseLog: storedReleaseLog(row.releaseLog),
	};
}

export function toTransportEvent(row: TransportEventRow): TransportEvent {
	return {
		id: row.id,
		action: row.action as TransportEvent["action"],
		fromStatus: isTransportStatus(row.fromStatus) ? row.fromStatus : null,
		toStatus: (isTransportStatus(row.toStatus) ? row.toStatus : "draft") as TransportStatus,
		actorUserId: row.actorUserId,
		createdAt: row.createdAt.toISOString(),
	};
}

/** The list without the snapshots: they can be long, and the list shows none of them. */
export function withoutSnapshots(view: TransportView): TransportView {
	return { ...view, items: view.items.map((i) => ({ ...i, before: {} as ArtifactSnapshot, after: {} as ArtifactSnapshot })) };
}

export type TransportSummary = Record<TransportStatus, number> & { total: number };

export function summarise(views: TransportView[]): TransportSummary {
	const out = { total: views.length, draft: 0, submitted: 0, approved: 0, rejected: 0, released: 0, rolled_back: 0 } as TransportSummary;
	for (const v of views) out[v.status] += 1;
	return out;
}
