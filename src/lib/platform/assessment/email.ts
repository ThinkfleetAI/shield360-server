import { createHmac, timingSafeEqual } from "crypto";
import getMessage from "@/constants/messages";
import type { EmailMessage } from "@/lib/alerts/email/transport";
import { appUrl, escapeHtml, plain } from "@/lib/mail/invitations";
import type { AssessmentResult } from "@/lib/platform/assessment/result";

// SHIELD: the assessment emails — the report a visitor asked for, the one
// reminder 90 days later, and the note to the Shield360 inbox that a lead
// arrived. Every line is built here from the validated result; the only
// visitor-supplied text is the company name, flattened to one bounded line.

type Env = Record<string, string | undefined>;

export const ASSESSMENT_PAGE = "https://shield360.ai/assessment.html";
const BRIEFING_URL = "https://cal.com/shield360";

/** The page that opens this result, from the validated code alone. */
export function reportLink(code: string): string {
	return `${ASSESSMENT_PAGE}#r=${code}`;
}

function unsubscribeSecret(env: Env): string | null {
	return (env.SHIELD360_ASSESSMENT_SECRET || env.NEXTAUTH_SECRET || "").trim() || null;
}

/** A signature over the lead id, so an unsubscribe link cannot be made for someone else's row. */
export function unsubscribeToken(id: string, env: Env = process.env): string | null {
	const secret = unsubscribeSecret(env);
	if (!secret) return null;
	return createHmac("sha256", secret).update(`assessment-unsubscribe:${id}`).digest("base64url");
}

export function verifyUnsubscribeToken(id: string, token: unknown, env: Env = process.env): boolean {
	const expected = unsubscribeToken(id, env);
	if (!expected || typeof token !== "string") return false;
	const a = Buffer.from(expected);
	const b = Buffer.from(token);
	return a.length === b.length && timingSafeEqual(a, b);
}

export function unsubscribeLink(id: string, env: Env = process.env): string | null {
	const token = unsubscribeToken(id, env);
	const base = appUrl(env);
	if (!token || !base) return null;
	return `${base}/api/assessment/unsubscribe?id=${encodeURIComponent(id)}&t=${encodeURIComponent(token)}`;
}

function paragraphs(lines: string[]): string {
	return lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("");
}

function anchor(href: string, label: string): string {
	return `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
}

export function renderReportEmail(
	input: { to: string; result: AssessmentResult; remind: boolean; unsubscribe: string | null },
	env: Env = process.env
): EmailMessage {
	const m = getMessage();
	const { result } = input;
	const link = reportLink(result.code);
	const start = `${appUrl(env) || "https://app.shield360.ai"}/register`;
	const areaLines = result.areas.map((a) => m.ASSESSMENT_EMAIL_AREA_LINE(a.area, a.score, a.band));
	const plan = result.weakest.map((area) => ({ area, steps: m.ASSESSMENT_PLAN[area] }));

	const text = [
		m.ASSESSMENT_EMAIL_INTRO(result.overall, result.band),
		"",
		m.ASSESSMENT_EMAIL_AREAS_HEADING,
		...areaLines.map((l) => `- ${l}`),
		"",
		m.ASSESSMENT_EMAIL_PLAN_HEADING,
		m.ASSESSMENT_EMAIL_PLAN_NOTE,
		...plan.flatMap((p) => ["", p.area, ...p.steps.map((s) => `- ${s}`)]),
		"",
		`${m.ASSESSMENT_EMAIL_REPORT_LINK}: ${link}`,
		"",
		m.ASSESSMENT_EMAIL_VERIFY,
		`${m.ASSESSMENT_EMAIL_START_FREE}: ${start}`,
		`${m.ASSESSMENT_EMAIL_BRIEFING}: ${BRIEFING_URL}`,
		...(input.remind ? ["", m.ASSESSMENT_EMAIL_REMINDER_SET] : []),
		"",
		m.ASSESSMENT_EMAIL_FOOTER,
		...(input.unsubscribe ? [`${m.ASSESSMENT_EMAIL_UNSUBSCRIBE}: ${input.unsubscribe}`] : []),
	].join("\n");

	const html = [
		paragraphs([m.ASSESSMENT_EMAIL_INTRO(result.overall, result.band)]),
		`<h3>${escapeHtml(m.ASSESSMENT_EMAIL_AREAS_HEADING)}</h3>`,
		`<ul>${areaLines.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul>`,
		`<h3>${escapeHtml(m.ASSESSMENT_EMAIL_PLAN_HEADING)}</h3>`,
		paragraphs([m.ASSESSMENT_EMAIL_PLAN_NOTE]),
		...plan.map((p) => `<p><b>${escapeHtml(p.area)}</b></p><ul>${p.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`),
		`<p>${anchor(link, m.ASSESSMENT_EMAIL_REPORT_LINK)}</p>`,
		paragraphs([m.ASSESSMENT_EMAIL_VERIFY]),
		`<p>${anchor(start, m.ASSESSMENT_EMAIL_START_FREE)} &middot; ${anchor(BRIEFING_URL, m.ASSESSMENT_EMAIL_BRIEFING)}</p>`,
		input.remind ? paragraphs([m.ASSESSMENT_EMAIL_REMINDER_SET]) : "",
		`<p style="color:#666;font-size:12px">${escapeHtml(m.ASSESSMENT_EMAIL_FOOTER)}${
			input.unsubscribe ? ` ${anchor(input.unsubscribe, m.ASSESSMENT_EMAIL_UNSUBSCRIBE)}` : ""
		}</p>`,
	].join("");

	return { to: [input.to], subject: m.ASSESSMENT_EMAIL_SUBJECT(result.overall, result.band), text, html };
}

export function renderReminderEmail(input: { to: string; overall: number; band: string; unsubscribe: string }): EmailMessage {
	const m = getMessage();
	const body = m.ASSESSMENT_REMINDER_BODY(input.overall, input.band);
	return {
		to: [input.to],
		subject: m.ASSESSMENT_REMINDER_SUBJECT,
		text: [body, "", `${m.ASSESSMENT_REMINDER_RETAKE}: ${ASSESSMENT_PAGE}`, "", `${m.ASSESSMENT_EMAIL_UNSUBSCRIBE}: ${input.unsubscribe}`].join("\n"),
		html: `${paragraphs([body])}<p>${anchor(ASSESSMENT_PAGE, m.ASSESSMENT_REMINDER_RETAKE)}</p><p style="color:#666;font-size:12px">${anchor(input.unsubscribe, m.ASSESSMENT_EMAIL_UNSUBSCRIBE)}</p>`,
	};
}

/** The note to the Shield360 inbox. Says plainly whether the visitor agreed to be contacted. */
export function renderLeadNotification(input: { to: string[]; email: string; company: string | null; result: AssessmentResult; followUp: boolean; remind: boolean }): EmailMessage {
	const m = getMessage();
	const { result } = input;
	const lines = [
		m.ASSESSMENT_LEAD_LINE_EMAIL(input.email),
		m.ASSESSMENT_LEAD_LINE_COMPANY(input.company ? plain(input.company) : "—"),
		m.ASSESSMENT_LEAD_LINE_ROLE(result.role || "—"),
		m.ASSESSMENT_LEAD_LINE_SCORE(result.overall, result.band),
		m.ASSESSMENT_LEAD_LINE_WEAKEST(result.weakest.join(", ")),
		m.ASSESSMENT_LEAD_LINE_UNSURE(result.unsure),
		input.followUp ? m.ASSESSMENT_LEAD_FOLLOW_UP_YES : m.ASSESSMENT_LEAD_FOLLOW_UP_NO,
		input.remind ? m.ASSESSMENT_LEAD_REMIND_YES : m.ASSESSMENT_LEAD_REMIND_NO,
		`${m.ASSESSMENT_EMAIL_REPORT_LINK}: ${reportLink(result.code)}`,
	];
	return {
		to: input.to,
		subject: m.ASSESSMENT_LEAD_SUBJECT(input.company ? plain(input.company, 60) : input.email.split("@")[1], result.overall),
		text: lines.join("\n"),
		html: paragraphs(lines),
	};
}
