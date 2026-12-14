import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";
import type { EdiscoveryActor, OpenedCase } from "@/lib/platform/compliance/ediscovery/access";
import { caseHoldIds } from "@/lib/platform/compliance/ediscovery/access";
import { recordsFor, REVIEW_SET_MAX_ITEMS, type OpenedReviewSet } from "@/lib/platform/compliance/ediscovery/review";
import getMessage from "@/constants/messages";
import { sourceLabel as providerLabel } from "@/lib/platform/compliance/ediscovery/sources";

const sourceLabel = (id: string) => getMessage().EDISCOVERY_SOURCE_LABEL(id, providerLabel(id));
import { sha256Hex } from "@/lib/platform/governance/evidence-package/manifest";
import { zipBuffer } from "@/lib/platform/governance/evidence-package/zip";

// SHIELD: eDiscovery — exporting a review set.
//
// One ZIP with three files:
//
//   items.ndjson    one line per item: the reference, the reviewer's tags and
//                   note, the SHA-256 of the record, and the record as held
//   items.csv       the same without the record, for a spreadsheet
//   manifest.json   the case, the review set, its holds, the searches that
//                   built it, who exported it and when, the SHA-256 and size
//                   of both files, and the chain of custody: every earlier
//                   export of the set with its manifest's SHA-256
//
// The export is recorded (EdiscoveryExport) with the manifest's SHA-256 and
// that of the export before it, so the exports of a set form a chain anyone
// holding them can check. Nothing of the export is stored: it is built when
// asked for and handed over.

export const EXPORT_TYPE = "shield360.ediscovery-export";
export const EXPORT_SCHEMA_VERSION = 1;
const CHUNK = 500;

export type ExportFilter = { tags: string[] };

export function parseExportFilter(body: unknown, allowedTags: readonly string[]): ExportFilter | null {
	const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
	const tags = Array.isArray(raw.tags) ? Array.from(new Set(raw.tags.filter((t): t is string => typeof t === "string").map((t) => t.toLowerCase()))) : [];
	if (tags.some((t) => !allowedTags.includes(t))) return null;
	return { tags };
}

/** A CSV cell: quoted when it must be, and never read as a formula. */
export function csvCell(value: unknown): string {
	let text = value === null || value === undefined ? "" : String(value);
	if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const CSV_COLUMNS = [
	"item_id",
	"source",
	"source_label",
	"record_key",
	"hold_id",
	"occurred_at",
	"user_name",
	"host_name",
	"tags",
	"note",
	"reviewed_by",
	"reviewed_at",
	"record_sha256",
	"record_missing",
] as const;

export type BuiltExport = { exportId: string; zip: Buffer; manifestSha256: string; itemCount: number; missing: number };

export async function exportReviewSet(actor: EdiscoveryActor, c: OpenedCase, set: OpenedReviewSet, filter: ExportFilter): Promise<BuiltExport> {
	const exportId = randomUUID().replace(/-/g, "");
	const exportedAt = new Date();
	const where = { reviewSetId: set.id, ...(filter.tags.length ? { tags: { hasSome: filter.tags } } : {}) };
	const items = await prisma.ediscoveryReviewItem.findMany({ where, orderBy: [{ occurredAt: "asc" }, { id: "asc" }], take: REVIEW_SET_MAX_ITEMS });

	const reviewerIds = Array.from(new Set(items.map((i) => i.reviewedByUserId).filter((u): u is string => !!u)));
	const searchIds = Array.from(new Set(items.map((i) => i.searchId).filter((s): s is string => !!s)));
	const [reviewers, searches, previous, holdIds] = await Promise.all([
		prisma.user.findMany({ where: { id: { in: [...reviewerIds, actor.userId] } }, select: { id: true, email: true } }),
		prisma.ediscoverySearch.findMany({ where: { id: { in: searchIds }, caseId: c.id } }),
		prisma.ediscoveryExport.findMany({ where: { reviewSetId: set.id }, orderBy: { exportedAt: "asc" } }),
		caseHoldIds(c),
	]);
	const holds = await prisma.legalHold.findMany({
		where: { id: { in: holdIds } },
		select: { id: true, name: true, reference: true, status: true, dataFrom: true, dataTo: true, createdAt: true, createdByEmail: true },
	});
	const email = new Map(reviewers.map((u) => [u.id, u.email]));

	const ndjson: string[] = [];
	const csv: string[] = [CSV_COLUMNS.join(",")];
	const byTag: Record<string, number> = {};
	let missing = 0;
	for (let i = 0; i < items.length; i += CHUNK) {
		const chunk = items.slice(i, i + CHUNK);
		const records = await recordsFor(c, chunk);
		for (const item of chunk) {
			const held = records.get(item.id);
			const recordText = held ? JSON.stringify(held.record) : null;
			const recordSha = recordText ? sha256Hex(recordText) : null;
			if (!held) missing += 1;
			for (const t of item.tags) byTag[t] = (byTag[t] || 0) + 1;
			const reviewedBy = item.reviewedByUserId ? email.get(item.reviewedByUserId) ?? item.reviewedByUserId : null;
			ndjson.push(
				JSON.stringify({
					itemId: item.id,
					source: item.source,
					sourceLabel: sourceLabel(item.source),
					recordKey: item.recordKey,
					holdId: item.holdId,
					occurredAt: item.occurredAt.toISOString(),
					userName: held?.userName ?? null,
					hostName: held?.hostName ?? null,
					tags: item.tags,
					note: item.note,
					reviewedBy,
					reviewedAt: item.reviewedAt?.toISOString() ?? null,
					recordSha256: recordSha,
					recordMissing: !held,
					record: held ? held.record : null,
				})
			);
			csv.push(
				[
					item.id,
					item.source,
					sourceLabel(item.source),
					item.recordKey,
					item.holdId,
					item.occurredAt.toISOString(),
					held?.userName ?? "",
					held?.hostName ?? "",
					item.tags.join(";"),
					item.note ?? "",
					reviewedBy ?? "",
					item.reviewedAt?.toISOString() ?? "",
					recordSha ?? "",
					held ? "false" : "true",
				]
					.map(csvCell)
					.join(",")
			);
		}
	}

	const files = [
		{ path: "items.ndjson", data: Buffer.from(ndjson.join("\n") + (ndjson.length ? "\n" : ""), "utf8") },
		{ path: "items.csv", data: Buffer.from(csv.join("\r\n") + "\r\n", "utf8") },
	];
	const fileEntries = files.map((f) => ({ path: f.path, sha256: sha256Hex(f.data), bytes: f.data.length }));
	const last = previous[previous.length - 1];
	const manifest = {
		type: EXPORT_TYPE,
		schemaVersion: EXPORT_SCHEMA_VERSION,
		exportId,
		exportedAt: exportedAt.toISOString(),
		exportedBy: { userId: actor.userId, email: actor.email ?? null },
		case: { id: c.id, name: c.name, matter: c.matter, status: c.status, createdAt: c.createdAt.toISOString() },
		reviewSet: { id: set.id, name: set.name, createdAt: set.createdAt.toISOString() },
		holds: holds.map((h) => ({ ...h, dataFrom: h.dataFrom?.toISOString() ?? null, dataTo: h.dataTo?.toISOString() ?? null, createdAt: h.createdAt.toISOString() })),
		filter,
		items: { total: items.length, missing, byTag },
		searches: searches.map((s) => ({ id: s.id, criteria: s.criteria, hitCount: s.hitCount, runByUserId: s.runByUserId, runAt: s.createdAt.toISOString() })),
		files: fileEntries,
		hashAlgorithm: "SHA-256",
		chainOfCustody: previous.map((p) => ({
			exportId: p.id,
			exportedAt: p.exportedAt.toISOString(),
			exportedByUserId: p.exportedByUserId,
			itemCount: p.itemCount,
			manifestSha256: p.manifestSha256,
		})),
		previousManifestSha256: last?.manifestSha256 ?? null,
	};
	const manifestText = JSON.stringify(manifest, null, 2) + "\n";
	const manifestSha256 = sha256Hex(manifestText);

	await prisma.ediscoveryExport.create({
		data: {
			id: exportId,
			reviewSetId: set.id,
			organisationId: c.organisationId,
			caseId: c.id,
			exportedByUserId: actor.userId,
			exportedAt,
			itemCount: items.length,
			files: fileEntries,
			manifestSha256,
			previousManifestSha256: last?.manifestSha256 ?? null,
		},
	});

	const zip = zipBuffer([...files, { path: "manifest.json", data: Buffer.from(manifestText, "utf8") }], exportedAt);
	return { exportId, zip, manifestSha256, itemCount: items.length, missing };
}
