import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { alertPlaceOfTenant, dedupePart } from "@/lib/alerts/place";
import { consoleLog } from "@/utils/log";
import type { CodeScanFindingInput, CodeScanInput } from "./scan-input";
import { vulnerabilitiesHref } from "@/lib/security/vulnerabilities/links";

// SHIELD: code security — code_security.finding, raised once a scan is stored
// (saveCodeScan) when it holds critical or high findings this environment has
// never seen. Every scan path ends there: `shield360 scan` uploads, the
// nightly runtime match and repository dependency scans.
//
// One alert per scanned target and scan: critical when any new finding is
// critical, a warning when they are all high. A finding already stored for
// the app (an earlier scan saw it) never alerts again, so the nightly scans
// do not repeat what Alerts already holds. The alert names rule ids,
// packages, versions and files: never a secret's value, which a scan never
// carries.

export const CODE_FINDING_ALERT_KIND = "code_security.finding";
/** Findings listed in an alert's body; the count covers the rest. */
const LISTED = 5;

type Finding = Pick<CodeScanFindingInput, "kind" | "fingerprint" | "ruleId" | "severity" | "packageName" | "packageVersion" | "fixedVersion" | "file" | "line">;

/** The critical and high findings of a scan whose fingerprint is not in `known`, one per fingerprint, critical first. */
export function newSeriousFindings<F extends Finding>(findings: F[], known: { has(fingerprint: string): boolean }): F[] {
	const seen = new Set<string>();
	const out: F[] = [];
	for (const f of findings) {
		if (f.severity !== "CRITICAL" && f.severity !== "HIGH") continue;
		// SHIELD: code cost — a cost finding never raises a security alert.
		if (f.kind === "cost") continue;
		if (known.has(f.fingerprint) || seen.has(f.fingerprint)) continue;
		seen.add(f.fingerprint);
		out.push(f);
	}
	return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "CRITICAL" ? -1 : 1));
}

export function codeFindingDedupeKey(place: string, scan: Pick<CodeScanInput, "app" | "targetType" | "targetName">, scanId: string): string {
	return [CODE_FINDING_ALERT_KIND, dedupePart(place), dedupePart(scan.app, 128), dedupePart(scan.targetType), dedupePart(scan.targetName, 128), dedupePart(scanId)].join(":");
}

function line(f: Finding): string {
	const m = getMessage();
	if (f.kind === "vulnerability") {
		const pkg = `${f.packageName ?? ""}@${f.packageVersion ?? ""}`;
		return f.fixedVersion ? m.CODE_FINDING_ALERT_LINE_FIX(f.ruleId, pkg, f.fixedVersion) : m.CODE_FINDING_ALERT_LINE(f.ruleId, pkg);
	}
	return m.CODE_FINDING_ALERT_LINE(f.ruleId, f.line ? `${f.file}:${f.line}` : f.file);
}

/** Raises code_security.finding for a stored scan's new critical and high findings. Never throws: the scan is already stored. */
export async function notifyNewCodeFindings(tenantId: string, scan: Pick<CodeScanInput, "app" | "targetType" | "targetName">, scanId: string, fresh: Finding[]): Promise<void> {
	if (!fresh.length) return;
	try {
		const place = await alertPlaceOfTenant(tenantId);
		if (!place) return;
		const m = getMessage();
		const critical = fresh.filter((f) => f.severity === "CRITICAL").length;
		const high = fresh.length - critical;
		const listed = fresh.slice(0, LISTED).map(line);
		const more = fresh.length - listed.length;
		await emitAlertEvent({
			...place,
			kind: CODE_FINDING_ALERT_KIND,
			severity: critical > 0 ? "critical" : "warning",
			title: m.CODE_FINDING_ALERT_TITLE(scan.app, critical, high),
			body: [m.CODE_FINDING_ALERT_TARGET(scan.targetType, scan.targetName), ...listed, ...(more > 0 ? [m.CODE_FINDING_ALERT_MORE(more)] : [])].join("\n"),
			link: vulnerabilitiesHref("code", { scan: scanId }),
			dedupeKey: codeFindingDedupeKey(place.projectId || place.databaseConfigId, scan, scanId),
			occurredAt: new Date(),
			attributes: { app: scan.app, targetType: scan.targetType, targetName: scan.targetName, scanId, critical, high },
		});
	} catch (err) {
		consoleLog(`Code security alert not emitted: ${err instanceof Error ? err.name : "error"}`);
	}
}
