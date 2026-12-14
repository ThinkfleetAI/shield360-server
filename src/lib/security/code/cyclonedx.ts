import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";

// SHIELD: code security — one scan's SBOM as CycloneDX 1.5 JSON.
//
// The components a target's latest scan listed, each with its package URL
// where the scanner gave one, and the vulnerabilities found in them, linked
// by bom-ref. AI components carry the property `shield360:ai_component`.
// Misconfigurations and secrets are not part of a bill of materials and are
// left out. Only the scan's own environment is read.

export const CYCLONEDX_SPEC = "1.5";

type Component = { name: string; version: string; ecosystem: string; purl: string | null; direct: boolean; file: string | null; aiComponent: boolean };
type Vulnerability = { ruleId: string; aliases: string[]; packageName: string | null; packageVersion: string | null; fixedVersion: string | null; severity: string; cvss: number | null; cwe: string[]; title: string; purl: string | null };
type Scan = { id: string; app: string; targetType: string; targetName: string; commit: string | null; branch: string | null; scanner: string; scannerVersion: string; createdAt: Date };

const CDX_SEVERITY: Record<string, string> = { CRITICAL: "critical", HIGH: "high", MEDIUM: "medium", LOW: "low", UNKNOWN: "unknown" };

const refFor = (c: { ecosystem: string; name: string; version: string; purl: string | null }) => c.purl || `${c.ecosystem}:${c.name}@${c.version}`;

/** The BOM, built without reading, so its shape is tested on its own. */
export function buildCycloneDx(scan: Scan, components: Component[], vulnerabilities: Vulnerability[], serial = randomUUID()) {
	const refs = new Map<string, number>();
	const unique = (ref: string) => {
		const seen = refs.get(ref) ?? 0;
		refs.set(ref, seen + 1);
		return seen ? `${ref}#${seen + 1}` : ref;
	};
	const byPackage = new Map<string, string>();
	const bomComponents = components.map((c) => {
		const ref = unique(refFor(c));
		byPackage.set(`${c.name}\u0000${c.version}`, byPackage.get(`${c.name}\u0000${c.version}`) ?? ref);
		const properties = [{ name: "shield360:ecosystem", value: c.ecosystem }];
		if (c.direct) properties.push({ name: "shield360:direct", value: "true" });
		if (c.aiComponent) properties.push({ name: "shield360:ai_component", value: "true" });
		if (c.file) properties.push({ name: "shield360:file", value: c.file });
		return { type: "library", "bom-ref": ref, name: c.name, version: c.version, ...(c.purl ? { purl: c.purl } : {}), properties };
	});
	const bomVulnerabilities = vulnerabilities.map((v) => {
		const ref = byPackage.get(`${v.packageName ?? ""}\u0000${v.packageVersion ?? ""}`) ?? v.purl ?? `${v.packageName ?? ""}@${v.packageVersion ?? ""}`;
		const cwes = v.cwe.map((c) => Number(/^CWE-(\d+)$/i.exec(c)?.[1])).filter((n) => Number.isInteger(n) && n > 0);
		return {
			id: v.ruleId,
			...(v.aliases.length ? { references: v.aliases.map((id) => ({ id, source: { name: id.split("-")[0] } })) } : {}),
			ratings: [{ severity: CDX_SEVERITY[v.severity] ?? "unknown", ...(v.cvss !== null ? { score: v.cvss, method: "CVSSv31" } : {}) }],
			...(cwes.length ? { cwes } : {}),
			description: v.title,
			...(v.fixedVersion ? { recommendation: `Upgrade ${v.packageName ?? ""} to ${v.fixedVersion}` } : {}),
			affects: [{ ref }],
		};
	});
	const subjectProperties = [
		{ name: "shield360:app", value: scan.app },
		{ name: "shield360:target_type", value: scan.targetType },
		{ name: "shield360:scan_id", value: scan.id },
	];
	if (scan.commit) subjectProperties.push({ name: "shield360:commit", value: scan.commit });
	if (scan.branch) subjectProperties.push({ name: "shield360:branch", value: scan.branch });
	return {
		bomFormat: "CycloneDX",
		specVersion: CYCLONEDX_SPEC,
		serialNumber: `urn:uuid:${serial}`,
		version: 1,
		metadata: {
			timestamp: scan.createdAt.toISOString(),
			tools: { components: [{ type: "application", name: scan.scanner, version: scan.scannerVersion }, { type: "application", name: "Shield360" }] },
			component: { type: scan.targetType === "image" ? "container" : "application", "bom-ref": `shield360:${scan.id}`, name: scan.targetName, properties: subjectProperties },
		},
		components: bomComponents,
		vulnerabilities: bomVulnerabilities,
	};
}

/** The BOM of one of this environment's scans; null when the scan is not this environment's, or its components were replaced by a newer scan. */
export async function cycloneDxForScan(tenantId: string, scanId: string) {
	const scan = await prisma.codeScan.findFirst({
		where: { id: scanId, databaseConfigId: tenantId },
		select: { id: true, app: true, targetType: true, targetName: true, commit: true, branch: true, scanner: true, scannerVersion: true, createdAt: true, components: true },
	});
	if (!scan) return null;
	const [components, vulnerabilities] = await Promise.all([
		prisma.codeScanComponent.findMany({
			where: { databaseConfigId: tenantId, scanId },
			select: { name: true, version: true, ecosystem: true, purl: true, direct: true, file: true, aiComponent: true },
			orderBy: [{ name: "asc" }, { version: "asc" }, { id: "asc" }],
		}),
		prisma.codeScanFinding.findMany({
			where: { databaseConfigId: tenantId, scanId, kind: "vulnerability" },
			select: { ruleId: true, aliases: true, packageName: true, packageVersion: true, fixedVersion: true, severity: true, cvss: true, cwe: true, title: true, purl: true },
			orderBy: [{ ruleId: "asc" }, { id: "asc" }],
		}),
	]);
	// A scan that listed components but holds none now was superseded: its rows were replaced.
	if (scan.components > 0 && components.length === 0) return null;
	return { scan, bom: buildCycloneDx(scan, components, vulnerabilities) };
}
