import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import type { ReportModel, ReportSection, ReportTone } from "@/lib/platform/governance/evidence-package/report-model";
import { environmentName } from "@/lib/platform/governance/report-format";
import { componentsUnavailable, readExposuresWithLayers, type ExposurePart } from "@/lib/security/patch-feed/exposure-read";
import type { ReportTarget } from "@/lib/reports/ai-spend-risk/gather";
import { itemOf } from "@/lib/reports/cve-impact/gather";

// SHIELD: the report center — a security posture summary of one environment:
// its open known CVEs and what protects them, the CVE impacts found over the
// window, the alerts firing and raised, and what the monitoring provider
// reported and is still open. Cheap by design: one Known CVEs read (one
// bounded ClickHouse read) and a handful of indexed Postgres counts.

export type PostureData = {
	organisationName: string;
	environmentName: string;
	generatedAt: Date;
	windowDays: number;
	cves: { open: number; kev: number; critical: number; high: number; unprotected: number; monitor: number; block: number; upgradeOnly: number } | null;
	impacts: { found: number; notified: number };
	alerts: { critical: number; warning: number; info: number; raised: number } | null;
	findings: { open: number; acknowledged: number } | null;
	unavailable: ExposurePart[];
};

export async function gatherPostureData(target: ReportTarget, windowDays: number, now = new Date()): Promise<PostureData> {
	const since = new Date(now.getTime() - windowDays * 86_400_000);
	const [organisation, config] = await Promise.all([
		prisma.organisation.findUnique({ where: { id: target.organisationId }, select: { name: true } }),
		prisma.databaseConfig.findUnique({ where: { id: target.databaseConfigId }, select: { environment: true, project: { select: { name: true } } } }),
	]);
	let cves: PostureData["cves"] = null;
	let unavailable: ExposurePart[] = [];
	try {
		const { list, layers } = await readExposuresWithLayers(target.databaseConfigId, now);
		unavailable = list.unavailable;
		if (!componentsUnavailable(list.unavailable)) {
			const open = list.exposures.filter((e) => !e.resolved).map((e) => itemOf(e, layers.appRoutes, null, null));
			cves = {
				open: open.length,
				kev: open.filter((i) => i.kev).length,
				critical: open.filter((i) => i.severity === "critical").length,
				high: open.filter((i) => i.severity === "high").length,
				unprotected: open.filter((i) => i.protection === "off" || i.protection === "partial").length,
				monitor: open.filter((i) => i.protection === "monitor").length,
				block: open.filter((i) => i.protection === "block").length,
				upgradeOnly: open.filter((i) => i.protection === "none").length,
			};
		}
	} catch {
		unavailable = ["components"];
	}
	const scope = { organisationId: target.organisationId, databaseConfigId: target.databaseConfigId };
	const [found, notified] = await Promise.all([
		prisma.cveImpactEvent.count({ where: { ...scope, firstDetectedAt: { gte: since } } }),
		prisma.cveImpactEvent.count({ where: { ...scope, notifiedAt: { gte: since } } }),
	]);
	const alertScope = { organisationId: target.organisationId, projectId: target.projectId };
	const alerts = await Promise.all([
		prisma.alertEvent.count({ where: { ...alertScope, status: "firing", severity: "critical" } }),
		prisma.alertEvent.count({ where: { ...alertScope, status: "firing", severity: "warning" } }),
		prisma.alertEvent.count({ where: { ...alertScope, status: "firing", severity: "info" } }),
		prisma.alertEvent.count({ where: { ...alertScope, firedAt: { gte: since } } }),
	])
		.then(([critical, warning, info, raised]) => ({ critical, warning, info, raised }))
		.catch(() => null);
	const findings = await Promise.all([
		prisma.managedFinding.count({ where: { organisationId: target.organisationId, status: "open" } }),
		prisma.managedFinding.count({ where: { organisationId: target.organisationId, status: "acknowledged" } }),
	])
		.then(([open, acknowledged]) => ({ open, acknowledged }))
		.catch(() => null);
	return {
		organisationName: organisation?.name || "",
		environmentName: environmentName(config?.project?.name, config?.environment) || target.databaseConfigId,
		generatedAt: now,
		windowDays,
		cves,
		impacts: { found, notified },
		alerts,
		findings,
		unavailable,
	};
}

const n = (v: number) => (Number(v) || 0).toLocaleString("en-US");

export function buildPostureModel(data: PostureData): ReportModel {
	const m = getMessage();
	const section = (s: Partial<ReportSection> & Pick<ReportSection, "id" | "title">): ReportSection => ({ summary: null, table: null, list: null, footnote: null, ...s });
	const tone = (bad: boolean, warn = false): ReportTone => (bad ? "bad" : warn ? "warn" : "good");
	const sections: ReportSection[] = [];
	const { cves, alerts, findings, impacts } = data;
	const actions: string[] = [];
	if (cves?.kev) actions.push(m.POSTURE_ACTION_KEV(cves.kev));
	if (cves?.unprotected) actions.push(m.POSTURE_ACTION_UNPROTECTED(cves.unprotected));
	if (cves?.upgradeOnly) actions.push(m.POSTURE_ACTION_UPGRADE(cves.upgradeOnly));
	if (alerts?.critical) actions.push(m.POSTURE_ACTION_ALERTS(alerts.critical));
	if (findings?.open) actions.push(m.POSTURE_ACTION_FINDINGS(findings.open));

	sections.push(section({ id: "summary", title: m.POSTURE_SECTION_SUMMARY, summary: actions.length ? m.POSTURE_SUMMARY_ACTIONS(actions.length) : m.POSTURE_SUMMARY_CLEAR }));
	sections.push(
		section({
			id: "cves",
			title: m.POSTURE_SECTION_CVES,
			summary: cves ? m.POSTURE_CVES_SUMMARY(cves.open, cves.kev) : m.POSTURE_UNAVAILABLE,
			table: cves
				? {
						headers: m.POSTURE_HEADERS,
						widths: [3, 1],
						rows: [
							[m.POSTURE_ROW_OPEN, { text: n(cves.open), tone: tone(cves.open > 0 && cves.critical + cves.high > 0, cves.open > 0) }],
							[m.POSTURE_ROW_KEV, { text: n(cves.kev), tone: tone(cves.kev > 0) }],
							[m.POSTURE_ROW_CRITICAL_HIGH, n(cves.critical + cves.high)],
							[m.POSTURE_ROW_BLOCK, n(cves.block)],
							[m.POSTURE_ROW_MONITOR, n(cves.monitor)],
							[m.POSTURE_ROW_UNPROTECTED, { text: n(cves.unprotected), tone: tone(cves.unprotected > 0) }],
							[m.POSTURE_ROW_UPGRADE_ONLY, { text: n(cves.upgradeOnly), tone: tone(false, cves.upgradeOnly > 0) }],
							[m.POSTURE_ROW_IMPACTS(data.windowDays), n(impacts.found)],
							[m.POSTURE_ROW_NOTIFIED(data.windowDays), n(impacts.notified)],
						],
						truncated: null,
					}
				: null,
		})
	);
	sections.push(
		section({
			id: "alerts",
			title: m.POSTURE_SECTION_ALERTS,
			summary: alerts ? m.POSTURE_ALERTS_SUMMARY(alerts.critical + alerts.warning + alerts.info, alerts.raised, data.windowDays) : m.POSTURE_UNAVAILABLE,
			table: alerts
				? {
						headers: m.POSTURE_HEADERS,
						widths: [3, 1],
						rows: [
							[m.POSTURE_ROW_ALERTS_CRITICAL, { text: n(alerts.critical), tone: tone(alerts.critical > 0) }],
							[m.POSTURE_ROW_ALERTS_WARNING, { text: n(alerts.warning), tone: tone(false, alerts.warning > 0) }],
							[m.POSTURE_ROW_ALERTS_INFO, n(alerts.info)],
							[m.POSTURE_ROW_ALERTS_RAISED(data.windowDays), n(alerts.raised)],
						],
						truncated: null,
					}
				: null,
		})
	);
	sections.push(
		section({
			id: "findings",
			title: m.POSTURE_SECTION_FINDINGS,
			summary: findings ? m.POSTURE_FINDINGS_SUMMARY(findings.open, findings.acknowledged) : m.POSTURE_UNAVAILABLE,
		})
	);
	sections.push(
		section({
			id: "actions",
			title: m.POSTURE_SECTION_ACTIONS,
			table: actions.length ? { headers: [m.POSTURE_ACTION_HEADER], widths: [1], rows: actions.map((a) => [a]), truncated: null } : null,
			summary: actions.length ? null : m.POSTURE_SUMMARY_CLEAR,
		})
	);
	if (data.unavailable.length) sections.push(section({ id: "unavailable", title: m.CVEI_SECTION_UNAVAILABLE, summary: m.KCVE_UNAVAILABLE(data.unavailable.map((p) => m.KCVE_PART_LABEL[p]).join(", ")) }));

	return {
		kicker: m.POSTURE_KICKER,
		title: m.POSTURE_TITLE,
		subtitle: m.CVEI_SUBTITLE(data.organisationName, data.environmentName),
		notice: { title: m.POSTURE_NOTICE_TITLE, text: m.POSTURE_NOTICE },
		details: [
			{ label: m.AI_SPEND_RISK_DETAIL_ORGANISATION, value: data.organisationName },
			{ label: m.AI_SPEND_RISK_DETAIL_ENVIRONMENT, value: data.environmentName },
			{ label: m.CVEI_DETAIL_WINDOW, value: m.CVEI_WINDOW(data.windowDays) },
			{ label: m.AI_SPEND_RISK_DETAIL_GENERATED, value: `${data.generatedAt.toISOString().slice(0, 16).replace("T", " ")} UTC` },
		],
		packageId: `security-posture-${data.generatedAt.toISOString().slice(0, 10)}`,
		signature: { signed: false, keyId: null, text: "" },
		footer: m.POSTURE_FOOTER(data.organisationName),
		sections,
	};
}
