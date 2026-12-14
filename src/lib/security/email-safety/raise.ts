import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import type { AlertEventInput } from "@/lib/alerts/emit";
import { caseHref, type CaseSeverity, type EvidenceFacts } from "@/lib/platform/cases/types";
import { consoleLog } from "@/utils/log";
import { emailThreatHref, type EmailVerdict, type ThreatSource } from "./types";

// SHIELD: email safety — a suspicious or malicious email becomes an alert,
// and a case when it matters, through the paths that already exist (the
// alerts inbox and routing: lib/alerts/emit.ts; security cases:
// lib/platform/cases/records.ts). Nothing here holds the email: titles and
// bodies carry the verdict, the headline (built from hosts, brands and
// numbers) and counts; never the subject, the sender or a recipient.
//
//   grouped   by campaign (the same sender domain and worst link domain, a
//             keyed hash: service.ts campaignKeyFor). A campaign's emails are
//             counted on one open alert and one open case, not one each.
//   ranked    by severity: likely social engineering, a malicious link or a
//             large campaign is critical; anything else kept is a warning.
//             A campaign that grows worse raises a new, more severe alert
//             (the severity is part of the dedupe key) and raises its case.
//   cases     a critical email, a person's report, or a campaign of
//             CAMPAIGN_CASE_AT emails or more opens a case, or adds to the
//             campaign's open case.

export const EMAIL_THREAT_ALERT = "email_safety.threat";
export const CAMPAIGN_CASE_AT = 3;
export const CAMPAIGN_CRITICAL_AT = 10;
const CAMPAIGN_WINDOW_MS = 24 * 3_600_000;

export type RaisedThreat = { id: string; source: ThreatSource; verdict: EmailVerdict; score: number; headline: string; campaignKey: string | null; maliciousLink: boolean };
export type RaiseScope = { organisationId: string; databaseConfigId: string };
export type RaiseSeverity = "warning" | "critical";

export type RaiseDeps = {
	campaignSize: (databaseConfigId: string, campaignKey: string, since: Date) => Promise<number>;
	projectOf: (databaseConfigId: string) => Promise<string | null>;
	emit: (input: AlertEventInput) => Promise<unknown>;
	openCase: (databaseConfigId: string, input: { campaignKey: string; title: string; severity: CaseSeverity; threatId: string; facts: EvidenceFacts; occurredAt: Date }) => Promise<string | null>;
	linkCase: (databaseConfigId: string, threatId: string, caseId: string) => Promise<void>;
};

export const liveRaiseDeps: RaiseDeps = {
	campaignSize: async (databaseConfigId, campaignKey, since) => prisma.emailThreat.count({ where: { databaseConfigId, campaignKey, createdAt: { gte: since } } }),
	projectOf: async (databaseConfigId) => (await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { projectId: true } }))?.projectId ?? null,
	emit: async (input) => (await import("@/lib/alerts/emit")).emitAlertEvent(input),
	openCase: async (databaseConfigId, input) => (await import("@/lib/platform/cases/records")).openCaseForEmailCampaign(databaseConfigId, input),
	linkCase: async (databaseConfigId, threatId, caseId) => {
		await prisma.emailThreat.updateMany({ where: { id: threatId, databaseConfigId }, data: { caseId } });
	},
};

/** How bad one kept email is, with its campaign's size. Pure. */
export function severityOf(t: Pick<RaisedThreat, "verdict" | "maliciousLink">, campaignEmails: number): RaiseSeverity {
	if (t.verdict === "likely_social_engineering" || t.maliciousLink || campaignEmails >= CAMPAIGN_CRITICAL_AT) return "critical";
	return "warning";
}

/** Whether it opens (or adds to) a case. Pure. */
export const opensCase = (t: Pick<RaisedThreat, "source">, severity: RaiseSeverity, campaignEmails: number) => severity === "critical" || t.source === "addin_report" || campaignEmails >= CAMPAIGN_CASE_AT;

const CASE_SEVERITY: Record<RaiseSeverity, CaseSeverity> = { critical: "critical", warning: "medium" };

/** Raises one kept email through alerts and cases. Never throws. */
export async function raiseEmailThreat(scope: RaiseScope, t: RaisedThreat, now = new Date(), deps: RaiseDeps = liveRaiseDeps): Promise<{ severity: RaiseSeverity; caseId: string | null; campaignEmails: number } | null> {
	if (t.verdict === "safe" && t.source !== "addin_report") return null;
	const m = getMessage();
	try {
		const campaign = t.campaignKey || `threat:${t.id}`;
		const emails = t.campaignKey ? Math.max(1, await deps.campaignSize(scope.databaseConfigId, t.campaignKey, new Date(now.getTime() - CAMPAIGN_WINDOW_MS)).catch(() => 1)) : 1;
		const severity = severityOf(t, emails);
		let caseId: string | null = null;
		if (opensCase(t, severity, emails)) {
			caseId = await deps
				.openCase(scope.databaseConfigId, {
					campaignKey: campaign,
					title: m.ESR_CASE_TITLE(emails, severity === "critical"),
					severity: CASE_SEVERITY[severity],
					threatId: t.id,
					facts: { category: t.verdict, outcome: t.source, count: emails, severity },
					occurredAt: now,
				})
				.catch((err: unknown) => {
					consoleLog(`Email threat could not open a case: ${err instanceof Error ? err.name : "error"}`);
					return null;
				});
			if (caseId) await deps.linkCase(scope.databaseConfigId, t.id, caseId).catch(() => undefined);
		}
		const projectId = await deps.projectOf(scope.databaseConfigId).catch(() => null);
		await deps
			.emit({
				organisationId: scope.organisationId,
				...(projectId ? { projectId } : {}),
				databaseConfigId: scope.databaseConfigId,
				kind: EMAIL_THREAT_ALERT,
				severity,
				title: m.ESR_ALERT_TITLE(t.verdict, emails, t.source === "addin_report"),
				body: m.ESR_ALERT_BODY(t.headline.slice(0, 300), emails),
				link: caseId ? caseHref(caseId) : emailThreatHref(t.id),
				dedupeKey: `email-campaign:${scope.databaseConfigId}:${campaign}:${severity}`,
				occurredAt: now,
				attributes: { verdict: t.verdict, source: t.source, score: t.score, emails, maliciousLink: t.maliciousLink },
			})
			.catch(() => undefined);
		return { severity, caseId, campaignEmails: emails };
	} catch (err) {
		consoleLog(`Email threat could not be raised: ${err instanceof Error ? err.name : "error"}`);
		return null;
	}
}
