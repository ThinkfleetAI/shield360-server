import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { newSeriousFindings, notifyNewCodeFindings } from "./alerts";
import type { CodeScanInput } from "./scan-input";

// SHIELD: code security — storing an uploaded scan.
//
// Each target (an app's directory or image) keeps the findings and components
// of its latest scan only; older scans of the same target keep their summary
// row, so the history of counts survives, and the rows under it are deleted
// in the same transaction that stores the new one. At most
// CODE_SCAN_HISTORY summaries are kept per target.
//
// SHIELD: a finding's first sighting is carried forward: a fingerprint this
// environment's stored findings already hold keeps the earliest time any of
// them was first seen; a new one is first seen by this scan.

export const CODE_SCAN_HISTORY = 100;
const CHUNK = 5000;

export type SavedCodeScan = {
	id: string;
	counts: { critical: number; high: number; medium: number; low: number; unknown: number; misconfigurations: number; secrets: number; codeFindings: number; components: number; aiComponents: number };
};

function countsOf(scan: CodeScanInput): SavedCodeScan["counts"] {
	const counts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0, misconfigurations: 0, secrets: 0, codeFindings: 0, components: scan.components.length, aiComponents: 0 };
	for (const f of scan.findings) {
		if (f.kind === "misconfiguration") counts.misconfigurations++;
		else if (f.kind === "secret") counts.secrets++;
		else if (f.kind === "code") counts.codeFindings++;
		// SHIELD: code cost — cost findings are not security findings; Costs → Cost of code counts them.
		else if (f.kind === "cost") continue;
		else counts[f.severity.toLowerCase() as "critical" | "high" | "medium" | "low" | "unknown"]++;
	}
	counts.aiComponents = scan.components.filter((c) => c.aiComponent).length;
	return counts;
}

export async function saveCodeScan(databaseConfigId: string, scan: CodeScanInput, uploadedBy: string): Promise<SavedCodeScan> {
	const counts = countsOf(scan);
	const target = { databaseConfigId, app: scan.app, targetType: scan.targetType, targetName: scan.targetName };
	// Critical and high findings no stored finding of this environment held before this scan.
	let fresh: CodeScanInput["findings"] = [];
	const id = await prisma.$transaction(
		async (tx) => {
			const previous = await tx.codeScan.findMany({ where: target, select: { id: true }, orderBy: { createdAt: "desc" } });
			const created = await tx.codeScan.create({
				data: {
					...target,
					commit: scan.commit,
					branch: scan.branch,
					scanner: scan.scanner,
					scannerVersion: scan.scannerVersion,
					truncated: scan.truncated,
					...(scan.runtime ? { runtime: scan.runtime as unknown as Prisma.InputJsonValue } : {}),
					uploadedBy,
					...counts,
				},
				select: { id: true, createdAt: true },
			});
			const firstSeen = new Map<string, Date>();
			const fingerprints = Array.from(new Set(scan.findings.map((f) => f.fingerprint)));
			for (let i = 0; i < fingerprints.length; i += CHUNK) {
				const known = await tx.codeScanFinding.findMany({
					where: { databaseConfigId, fingerprint: { in: fingerprints.slice(i, i + CHUNK) }, scanId: { not: created.id } },
					select: { fingerprint: true, firstSeenAt: true, scan: { select: { createdAt: true } } },
				});
				for (const k of known) {
					const at = k.firstSeenAt ?? k.scan.createdAt;
					const held = firstSeen.get(k.fingerprint);
					if (!held || at < held) firstSeen.set(k.fingerprint, at);
				}
			}
			fresh = newSeriousFindings(scan.findings, firstSeen);
			for (let i = 0; i < scan.findings.length; i += CHUNK) {
				await tx.codeScanFinding.createMany({
					data: scan.findings
						.slice(i, i + CHUNK)
						.map((f) => ({ ...f, scanId: created.id, databaseConfigId, app: scan.app, firstSeenAt: firstSeen.get(f.fingerprint) ?? created.createdAt })),
				});
			}
			for (let i = 0; i < scan.components.length; i += CHUNK) {
				await tx.codeScanComponent.createMany({
					data: scan.components.slice(i, i + CHUNK).map((c) => ({ ...c, scanId: created.id, databaseConfigId, app: scan.app })),
				});
			}
			const older = previous.map((p) => p.id);
			if (older.length) {
				await tx.codeScanFinding.deleteMany({ where: { databaseConfigId, scanId: { in: older } } });
				await tx.codeScanComponent.deleteMany({ where: { databaseConfigId, scanId: { in: older } } });
			}
			// The new scan plus the newest CODE_SCAN_HISTORY - 1 before it.
			const expired = older.slice(CODE_SCAN_HISTORY - 1);
			if (expired.length) await tx.codeScan.deleteMany({ where: { databaseConfigId, id: { in: expired } } });
			return created.id;
		},
		{ timeout: 120_000, maxWait: 10_000 }
	);
	await notifyNewCodeFindings(databaseConfigId, scan, id, fresh);
	return { id, counts };
}

export type CodeTargetRef = { app: string; targetType: string; targetName: string };

/**
 * SHIELD: code security — removes a target: every scan stored for it in this
 * environment, with their findings and components (they cascade), so a
 * repository or image no longer used stops showing on Findings and Known CVEs
 * (code-scan sightings never go stale on their own). Another environment's
 * scans of the same name are untouched. A target that is still scanned comes
 * back with its next scan. Returns how many scans were removed.
 */
export async function removeCodeTarget(databaseConfigId: string, target: CodeTargetRef): Promise<number> {
	const removed = await prisma.codeScan.deleteMany({ where: { databaseConfigId, app: target.app, targetType: target.targetType, targetName: target.targetName } });
	return removed.count;
}
