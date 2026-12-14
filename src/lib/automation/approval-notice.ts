import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { allows } from "@/lib/rbac/permissions";
import { appBaseUrl, type AlertMessage } from "@/lib/alerts/channels/format";
import type { SendableChannel } from "@/lib/alerts/channels/send";
import { APPROVE_ACCESS, AUTOMATION_LIMITS, isRemediation, REMEDIATION_ACCESS, type AutomationStepType, type RunSubject, type StepRecord } from "@/lib/automation/shared";

// SHIELD: automation workflows — telling the people who may approve a waiting
// remediation that it waits, and reminding them shortly before it expires.
//
//   who      members of the workflow's organisation who, in the workflow's
//            environment, hold automation.approve and the permission to take
//            the action by hand (the same two checks decideRun makes). Never an
//            auditor or a monitoring provider. Under four-eyes the workflow's
//            last editor is left out: they could not approve it.
//   how      one email each through the alert email transport (so no
//            recipient sees another's address), and, when the run has a
//            notify step on a Slack, Teams or email channel, that channel too.
//   once     each notice is claimed on the run before anything is sent
//            (approvalNoticeAt, approvalReminderAt), so the immediate send and
//            the delivery job's minute tick never both send one. The columns
//            are cleared whenever the run starts waiting on a new step.
//   what     the workflow's name, the step, what triggered it, the project and
//            environment, when the approval expires and a link to the run.
//            Never a secret, a channel address, or another person's id or
//            address. Nothing about who was told is logged or audited beyond
//            a count.

export type ApprovalNoticeKind = "request" | "reminder";

export type ApprovalCandidate = {
	userId: string;
	email: string;
	/** Their grants in the workflow's environment; null when they have no access there. */
	permissions: Set<string> | null;
	auditor: boolean;
};

export type ApprovalRecipient = { userId: string; email: string };

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/**
 * Who may approve a remediation of `stepType`: the approve permission and the
 * action's own, never an auditor, and under four-eyes never the workflow's
 * last editor. One per address, at most `max`.
 */
export function selectApprovers(
	candidates: ApprovalCandidate[],
	options: { stepType: AutomationStepType; editorUserId: string | null; fourEyes: boolean; max?: number }
): ApprovalRecipient[] {
	const needed = REMEDIATION_ACCESS[options.stepType];
	if (!needed) return [];
	const max = options.max ?? AUTOMATION_LIMITS.maxApprovalRecipients;
	const seen = new Set<string>();
	const out: ApprovalRecipient[] = [];
	for (const c of candidates) {
		if (out.length >= max) break;
		if (!c.permissions || c.auditor) continue;
		if (!allows(c.permissions, APPROVE_ACCESS) || !allows(c.permissions, needed)) continue;
		if (options.fourEyes && options.editorUserId && c.userId === options.editorUserId) continue;
		const email = (c.email || "").trim();
		if (!EMAIL.test(email)) continue;
		const key = email.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ userId: c.userId, email });
	}
	return out;
}

export type ApprovalNotice = {
	kind: ApprovalNoticeKind;
	runId: string;
	workflowName: string;
	stepNumber: number;
	stepType: AutomationStepType;
	event: string;
	subject: Pick<RunSubject, "type" | "title" | "severity">;
	projectName: string | null;
	environmentName: string | null;
	expiresAt: Date;
	/** An absolute link to the run; null when the deployment's address is unknown. */
	link: string | null;
};

const oneLine = (value: string, max = 200) => value.replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const utc = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** The lines a notice says, in order: the same in an email and a channel. */
export function noticeLines(n: ApprovalNotice): { subject: string; lines: string[]; action: string } {
	const m = getMessage();
	const workflow = oneLine(n.workflowName, 120);
	const step = m.AUTOMATION_STEP_LABELS[n.stepType] || n.stepType;
	const trigger = `${m.AUTOMATION_TRIGGER_LABELS[n.subject.type === "problem" ? "problem" : "alert"]} ${m.AUTOMATION_EVENT_LABELS[n.event] || n.event}`;
	const where = [n.projectName, n.environmentName].filter((s): s is string => !!s).map((s) => oneLine(s, 120));
	const lines = [
		m.AUTOMATION_NOTICE_WAITING(workflow, n.stepNumber, step),
		m.AUTOMATION_NOTICE_TRIGGER(trigger, oneLine(n.subject.title || "")),
		...(where.length ? [m.AUTOMATION_NOTICE_WHERE(where.join(" / "))] : []),
		m.AUTOMATION_NOTICE_EXPIRES(utc(n.expiresAt)),
		m.AUTOMATION_NOTICE_WHY,
	];
	const subject = n.kind === "reminder" ? m.AUTOMATION_NOTICE_REMINDER_SUBJECT(workflow, utc(n.expiresAt)) : m.AUTOMATION_NOTICE_SUBJECT(workflow, step);
	return { subject: oneLine(subject, 250), lines, action: m.AUTOMATION_NOTICE_ACTION };
}

export function renderApprovalEmail(n: ApprovalNotice): { subject: string; text: string; html: string } {
	const { subject, lines, action } = noticeLines(n);
	const text = [...lines, ...(n.link ? ["", `${action}: ${n.link}`] : [])].join("\n");
	const html = [
		...lines.map((l) => `<p>${escapeHtml(l)}</p>`),
		...(n.link ? [`<p><a href="${escapeHtml(n.link)}">${escapeHtml(action)}</a></p>`] : []),
	].join("");
	return { subject, text, html };
}

/** The same notice for a Slack, Teams or email alert channel. */
export function approvalChannelMessage(n: ApprovalNotice, now: Date, projectId: string): AlertMessage {
	const { subject, lines } = noticeLines(n);
	return {
		deliveryId: `wfa_${n.runId}_${n.stepNumber}_${n.kind}`,
		alertId: n.runId,
		kind: "automation.approval_requested",
		severity: n.subject.severity === "critical" || n.subject.severity === "warning" ? n.subject.severity : "info",
		status: "firing",
		action: "fire",
		title: subject,
		body: lines.join("\n"),
		url: n.link,
		firedAt: now.toISOString(),
		resolvedAt: null,
		occurrences: 1,
		value: null,
		projectId,
		projectName: n.projectName,
		attributes: {},
	};
}

/** Channel kinds an approval notice may go to: people read them. Never a pager or a machine. */
const NOTICE_CHANNEL_TYPES = ["slack", "teams", "email"];

export type ApprovalNoticeDeps = {
	/** Members of the organisation, with their grants in the environment. */
	candidates(organisationId: string, databaseConfigId: string): Promise<ApprovalCandidate[]>;
	fourEyes(organisationId: string): Promise<boolean>;
	/** Sends one email to one person; false when it could not. */
	sendEmail(to: string, mail: { subject: string; text: string; html: string }): Promise<boolean>;
	sendChannel(channel: SendableChannel, message: AlertMessage): Promise<boolean>;
	appBaseUrl(): string | null;
	now(): Date;
};

export type ApprovalNoticeResult = { sent: boolean; emailed: number; channel: boolean };

const NONE: ApprovalNoticeResult = { sent: false, emailed: 0, channel: false };

/**
 * Tells (or reminds) the people who may approve the step `runId` waits on.
 * Claims the notice first, so it is sent at most once per approval however
 * often it is called. Never throws.
 */
export async function sendApprovalNotice(runId: string, kind: ApprovalNoticeKind, deps: ApprovalNoticeDeps): Promise<ApprovalNoticeResult> {
	try {
		const now = deps.now();
		const claim =
			kind === "request"
				? await prisma.automationRun.updateMany({ where: { id: runId, status: "waiting_approval", approvalNoticeAt: null }, data: { approvalNoticeAt: now } })
				: await prisma.automationRun.updateMany({
						where: { id: runId, status: "waiting_approval", approvalNoticeAt: { not: null }, approvalReminderAt: null },
						data: { approvalReminderAt: now },
					});
		if (!claim.count) return NONE;

		const run = await prisma.automationRun.findFirst({ where: { id: runId } });
		if (!run) return NONE;
		const workflow = await prisma.automationWorkflow.findFirst({
			where: { id: run.workflowId, organisationId: run.organisationId, projectId: run.projectId, databaseConfigId: run.databaseConfigId },
			select: { name: true, updatedByUserId: true, createdByUserId: true },
		});
		const steps = Array.isArray(run.steps) ? (run.steps as unknown as StepRecord[]) : [];
		const step = steps[run.stepIndex];
		if (!workflow || !step || step.status !== "waiting_approval" || !isRemediation(step.type)) return NONE;

		const [candidates, fourEyes, project, config] = await Promise.all([
			deps.candidates(run.organisationId, run.databaseConfigId),
			deps.fourEyes(run.organisationId).catch(() => true),
			prisma.project.findFirst({ where: { id: run.projectId, organisationId: run.organisationId }, select: { name: true } }).catch(() => null),
			prisma.databaseConfig.findFirst({ where: { id: run.databaseConfigId, projectId: run.projectId }, select: { name: true } }).catch(() => null),
		]);
		const recipients = selectApprovers(candidates, { stepType: step.type, editorUserId: workflow.updatedByUserId || workflow.createdByUserId, fourEyes });

		const base = deps.appBaseUrl();
		const subject = (run.subject && typeof run.subject === "object" ? run.subject : {}) as Partial<RunSubject>;
		const notice: ApprovalNotice = {
			kind,
			runId: run.id,
			workflowName: workflow.name,
			stepNumber: run.stepIndex + 1,
			stepType: step.type,
			event: run.event,
			subject: { type: subject.type === "problem" ? "problem" : "alert", title: typeof subject.title === "string" ? subject.title : "", severity: subject.severity === "critical" || subject.severity === "warning" ? subject.severity : "info" },
			projectName: project?.name ?? null,
			environmentName: config?.name ?? null,
			expiresAt: new Date((run.approvalRequestedAt ?? now).getTime() + AUTOMATION_LIMITS.approvalHours * 3_600_000),
			link: base ? `${base.replace(/\/$/, "")}/alerts/workflows?run=${encodeURIComponent(run.id)}` : null,
		};

		let emailed = 0;
		if (recipients.length) {
			const mail = renderApprovalEmail(notice);
			for (const r of recipients) if (await deps.sendEmail(r.email, mail).catch(() => false)) emailed++;
		}

		let channelSent = false;
		const channelId = steps.find((s) => s.type === "notify" && typeof s.channelId === "string")?.channelId;
		if (channelId) {
			const channel = await prisma.alertChannel.findFirst({
				where: { id: channelId, organisationId: run.organisationId, enabled: true, type: { in: NOTICE_CHANNEL_TYPES } },
				select: { id: true, organisationId: true, type: true, config: true, secret: true },
			});
			if (channel) channelSent = await deps.sendChannel(channel, approvalChannelMessage(notice, now, run.projectId)).catch(() => false);
		}

		const { writeAuditEvent } = await import("@/lib/audit/record");
		await writeAuditEvent(
			{
				category: "change",
				action: kind === "request" ? "automation.run.approval_notice" : "automation.run.approval_reminder",
				outcome: "success",
				targetType: "automation_run",
				targetId: run.id,
				metadata: { projectId: run.projectId, workflowId: run.workflowId, step: run.stepIndex + 1, approvers: recipients.length, emailed, channel: channelSent },
			},
			{ actorType: "system", organisationId: run.organisationId, databaseConfigId: run.databaseConfigId }
		).catch(() => undefined);
		return { sent: true, emailed, channel: channelSent };
	} catch (err) {
		consoleLog(`Automation approval notice for run ${runId} not sent: ${err instanceof Error ? err.name : "error"}`);
		return NONE;
	}
}

/** Most members looked at for one notice. */
const MAX_MEMBERS = 500;

export const liveApprovalNoticeDeps: ApprovalNoticeDeps = {
	async candidates(organisationId, databaseConfigId) {
		const members = await prisma.organisationUser.findMany({
			where: { organisationId },
			select: { userId: true, user: { select: { email: true } } },
			orderBy: { createdAt: "asc" },
			take: MAX_MEMBERS,
		});
		const { principalForBoundConfig } = await import("@/lib/rbac/permissions");
		const out: ApprovalCandidate[] = [];
		for (const member of members) {
			const principal = await principalForBoundConfig("user", member.userId, databaseConfigId).catch(() => null);
			out.push({ userId: member.userId, email: member.user?.email ?? "", permissions: principal?.permissions ?? null, auditor: !!principal?.auditor });
		}
		return out;
	},
	async fourEyes(organisationId) {
		const { getChangeControl } = await import("@/lib/platform/change-control/settings");
		return (await getChangeControl(organisationId)).requireApproval;
	},
	async sendEmail(to, mail) {
		const { emailSetup, getEmailTransport } = await import("@/lib/alerts/email/transport");
		if (!emailSetup().available) return false;
		const transport = await getEmailTransport();
		if (!transport) return false;
		await transport.send({ to: [to], ...mail });
		return true;
	},
	async sendChannel(channel, message) {
		const { sendToChannel } = await import("@/lib/alerts/channels/send");
		return (await sendToChannel(channel, message)).ok;
	},
	appBaseUrl: () => appBaseUrl(),
	now: () => new Date(),
};
