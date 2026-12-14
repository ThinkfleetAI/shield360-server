// SHIELD: transports as ISO/IEC 42001 evidence (A.6.2.5 deployment and
// change control): the counts the transports.controlled check reads, and the
// rows an evidence package carries. Both name one environment (a database
// config) and count the transports into or out of it. Ids, statuses, types,
// environments and dates — never a title, description, reason or snapshot.

import prisma from "@/lib/prisma";
import { controlsCsvField } from "@/lib/platform/governance/controls/csv";
import { transportReference, type TransportStatus } from "./types";

const DAY_MS = 86_400_000;
/** A transport waiting longer than this for a decision is a gap. */
export const TRANSPORT_REVIEW_TARGET_DAYS = 14;

const touching = (tenantId: string) => ({ OR: [{ sourceDatabaseConfigId: tenantId }, { targetDatabaseConfigId: tenantId }] });

type Row = {
	id: string;
	number: number;
	status: string;
	sourceEnvironment: string;
	targetEnvironment: string;
	targetDatabaseConfigId: string;
	items: unknown;
	requesterUserId: string;
	approverUserId: string | null;
	submittedAt: Date | null;
	decidedAt: Date | null;
	releasedAt: Date | null;
	rolledBackAt: Date | null;
	createdAt: Date;
};

const SELECT = {
	id: true,
	number: true,
	status: true,
	sourceEnvironment: true,
	targetEnvironment: true,
	targetDatabaseConfigId: true,
	items: true,
	requesterUserId: true,
	approverUserId: true,
	submittedAt: true,
	decidedAt: true,
	releasedAt: true,
	rolledBackAt: true,
	createdAt: true,
} as const;

/** Released (or later rolled back) without a decision by somebody other than the requester. */
export const releasedWithoutSecondPerson = (r: Pick<Row, "releasedAt" | "approverUserId" | "requesterUserId">) =>
	!!r.releasedAt && (!r.approverUserId || r.approverUserId === r.requesterUserId);

export type TransportCounts = { total: number; released: number; rolledBack: number; waiting: number; overdue: number; unapprovedReleases: number; reviewTargetDays: number };

/** Pure: the check's counts from the rows, as of `end`. */
export function countTransports(rows: Row[], end: Date): TransportCounts {
	const overdueBefore = end.getTime() - TRANSPORT_REVIEW_TARGET_DAYS * DAY_MS;
	const upTo = rows.filter((r) => r.createdAt.getTime() <= end.getTime());
	return {
		total: upTo.length,
		released: upTo.filter((r) => r.releasedAt && r.releasedAt.getTime() <= end.getTime()).length,
		rolledBack: upTo.filter((r) => r.rolledBackAt && r.rolledBackAt.getTime() <= end.getTime()).length,
		waiting: upTo.filter((r) => r.status === "submitted").length,
		overdue: upTo.filter((r) => r.status === "submitted" && (r.submittedAt ?? r.createdAt).getTime() < overdueBefore).length,
		unapprovedReleases: upTo.filter(releasedWithoutSecondPerson).length,
		reviewTargetDays: TRANSPORT_REVIEW_TARGET_DAYS,
	};
}

async function rowsFor(tenantId: string, end: Date, limit: number): Promise<Row[]> {
	return (await prisma.transport.findMany({
		where: { ...touching(tenantId), createdAt: { lte: end } },
		select: SELECT,
		orderBy: { createdAt: "asc" },
		take: limit,
	})) as unknown as Row[];
}

export async function readTransportEvidence(tenantId: string, end: Date): Promise<TransportCounts> {
	return countTransports(await rowsFor(tenantId, end, 10_000), end);
}

export type PeriodTransport = {
	id: string;
	reference: string;
	status: TransportStatus | string;
	source: string;
	target: string;
	direction: "in" | "out";
	itemTypes: string;
	items: number;
	requesterUserId: string;
	approverUserId: string;
	independentApproval: boolean;
	submittedAt: string;
	decidedAt: string;
	releasedAt: string;
	rolledBackAt: string;
};

export type TransportPeriod = {
	from: string;
	to: string;
	summary: { transports: number; released: number; rolledBack: number; rejected: number; waitingAtEnd: number; unapprovedReleases: number };
	transports: PeriodTransport[];
};

const iso = (d: Date | null) => (d ? d.toISOString() : "");

/** Pure: the transports with any step inside the period, as package rows. */
export function transportsForPeriod(rows: Row[], tenantId: string, from: string, to: string): TransportPeriod {
	const start = Date.parse(from);
	const end = Date.parse(to);
	const inside = (d: Date | null) => !!d && d.getTime() >= start && d.getTime() <= end;
	const picked = rows.filter((r) => [r.createdAt, r.submittedAt, r.decidedAt, r.releasedAt, r.rolledBackAt].some(inside));
	const transports = picked.map((r) => {
		const items = Array.isArray(r.items) ? (r.items as { artifactType?: unknown }[]) : [];
		return {
			id: r.id,
			reference: transportReference(r.number),
			status: r.status,
			source: r.sourceEnvironment,
			target: r.targetEnvironment,
			direction: (r.targetDatabaseConfigId === tenantId ? "in" : "out") as "in" | "out",
			itemTypes: Array.from(new Set(items.map((i) => String(i.artifactType ?? "")))).filter(Boolean).join(";"),
			items: items.length,
			requesterUserId: r.requesterUserId,
			approverUserId: r.approverUserId ?? "",
			independentApproval: !!r.approverUserId && r.approverUserId !== r.requesterUserId,
			submittedAt: iso(r.submittedAt),
			decidedAt: iso(r.decidedAt),
			releasedAt: iso(r.releasedAt),
			rolledBackAt: iso(r.rolledBackAt),
		};
	});
	return {
		from,
		to,
		summary: {
			transports: transports.length,
			released: picked.filter((r) => inside(r.releasedAt)).length,
			rolledBack: picked.filter((r) => inside(r.rolledBackAt)).length,
			rejected: picked.filter((r) => r.status === "rejected" && inside(r.decidedAt)).length,
			waitingAtEnd: rows.filter((r) => r.createdAt.getTime() <= end && r.status === "submitted").length,
			unapprovedReleases: picked.filter((r) => inside(r.releasedAt) && releasedWithoutSecondPerson(r)).length,
		},
		transports,
	};
}

export async function readTransportPeriod(tenantId: string, from: string, to: string, limit: number): Promise<{ period: TransportPeriod; count: number }> {
	const rows = await rowsFor(tenantId, new Date(Date.parse(to)), limit + 1);
	return { period: transportsForPeriod(rows.slice(0, limit), tenantId, from, to), count: rows.length };
}

const csvCell = (v: unknown) => controlsCsvField(String(v ?? ""));

export function transportsCsv(period: TransportPeriod): string {
	const header = ["reference", "id", "status", "source", "target", "direction", "item_types", "items", "requester_user_id", "approver_user_id", "independent_approval", "submitted_at", "decided_at", "released_at", "rolled_back_at"];
	const lines = period.transports.map((t) =>
		[t.reference, t.id, t.status, t.source, t.target, t.direction, t.itemTypes, t.items, t.requesterUserId, t.approverUserId, t.independentApproval ? "yes" : "no", t.submittedAt, t.decidedAt, t.releasedAt, t.rolledBackAt]
			.map(csvCell)
			.join(",")
	);
	return [header.join(","), ...lines].join("\n") + "\n";
}
