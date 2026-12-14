// SHIELD: EU AI Act Art. 5 — the prohibited-practice screening on AI requests,
// wherever a request is filed.
//
// The web form, Microsoft Copilot (the agent's "Request access" action) and the
// Office add-in ("Request approval") all send the same eight answers, read by
// the same parser (eu-ai-act/input.ts parseScreening). A channel that sends
// none still files the request: it is held — it cannot be approved — until the
// requester answers the screening in Shield360. They are told so in the
// channel's reply (with a link straight to the questions), by email, and the
// organisation's alert channels get an `intake.screening_needed` alert.
//
// The questions themselves come from the message catalog, in Art. 5(1) order,
// so every channel shows the same wording.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { sendScreeningRequest } from "@/lib/mail/intake-screening";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { PROHIBITED_PRACTICES, type ProhibitedPractice } from "@/lib/platform/governance/eu-ai-act/types";
import { consoleLog } from "@/utils/log";
import { alertScreeningNeeded, type AlertDeps } from "./alerts";
import { intakeHref, intakeScreeningHref, OPEN_STATUSES, screeningStateOf, type IntakeView, type ScreeningState } from "./types";

export { intakeScreeningHref, mayAnswerScreening, screeningStateOf, type ScreeningState } from "./types";

/** The screening as a channel draws it: the catalog's wording, in Art. 5(1) order. */
export type ScreeningForm = {
	title: string;
	hint: string;
	yes: string;
	no: string;
	required: string;
	flagged: string;
	questions: { key: ProhibitedPractice; question: string }[];
};

export function screeningForm(): ScreeningForm {
	const m = getMessage();
	return {
		title: m.EU_SCREENING_TITLE,
		hint: m.EU_SCREENING_HINT,
		yes: m.EU_SCREENING_YES,
		no: m.EU_SCREENING_NO,
		required: m.EU_SCREENING_REQUIRED,
		flagged: m.EU_SCREENING_FLAGGED,
		questions: PROHIBITED_PRACTICES.map((key) => ({ key, question: m.EU_PROHIBITED_QUESTIONS[key] })),
	};
}

export type ChannelReply = {
	screening: ScreeningState;
	/** The flagged practices, named. */
	flagged: string[];
	summary: string;
	/** The request in Shield360; when held, opened at its screening questions. */
	link: string | null;
	linkTitle: string;
	/** Set only when the request is held for the screening. */
	screeningLink: string | null;
};

/** What a channel tells the requester once their request is filed. `base` is the app's address ("" for links relative to it), or null when unknown. */
export function channelReply(request: IntakeView, base: string | null): ChannelReply {
	const m = getMessage();
	const state = screeningStateOf(request.prohibitedScreening);
	const flagged = (request.prohibitedScreening?.flagged ?? []).map((p) => m.EU_PROHIBITED_SHORT[p] || p);
	const screeningLink = state === "missing" && base !== null ? `${base}${intakeScreeningHref(request.id)}` : null;
	const requestLink = base !== null ? `${base}${intakeHref(request.id)}` : null;
	return {
		screening: state,
		flagged,
		summary:
			state === "missing" ? m.INTAKE_CHANNEL_FILED_HELD(request.name) : state === "flagged" ? m.INTAKE_CHANNEL_FILED_FLAGGED(request.name, flagged.join(", ")) : m.INTAKE_CHANNEL_FILED(request.name),
		link: screeningLink ?? requestLink,
		linkTitle: state === "missing" ? m.INTAKE_CHANNEL_ANSWER_SCREENING : m.INTAKE_CHANNEL_OPEN_REQUEST,
		screeningLink,
	};
}

const DAY_MS = 86_400_000;

export type NotifyDeps = AlertDeps & {
	emailOf: (userId: string) => Promise<string | null>;
	send: typeof sendScreeningRequest;
	/** Whether this request's requester may be emailed again now (at most once a day). */
	mayEmail: (requestId: string) => Promise<boolean>;
};

const liveDeps = (): NotifyDeps => ({
	emit: emitAlertEvent,
	emailOf: async (userId) => (await prisma.user.findUnique({ where: { id: userId }, select: { email: true } }))?.email || null,
	send: sendScreeningRequest,
	mayEmail: async (requestId) => (await getLimiter().consume(`intake-screening:${requestId}`, 1, DAY_MS)).allowed,
});

/**
 * Tells the requester (by email, at most once a day per request) and the
 * organisation's alert channels that a request is held for its screening.
 * Does nothing for a screened request. Never throws.
 */
export async function notifyScreeningNeeded(tenantId: string, request: IntakeView, deps: NotifyDeps = liveDeps()): Promise<void> {
	if (request.prohibitedScreening || !OPEN_STATUSES.includes(request.status)) return;
	await alertScreeningNeeded(tenantId, request, deps);
	try {
		if (!(await deps.mayEmail(request.id))) return;
		const to = await deps.emailOf(request.requesterUserId);
		if (to) await deps.send({ to, assetType: request.assetType, path: intakeScreeningHref(request.id) });
	} catch (err) {
		consoleLog(`AI request screening notice failed: ${err instanceof Error ? err.name : "error"}`);
	}
}
