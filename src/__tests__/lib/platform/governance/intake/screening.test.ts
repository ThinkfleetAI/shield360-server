/**
 * @jest-environment node
 *
 * SHIELD: EU AI Act Art. 5 — the screening wherever an AI request is filed:
 * the questions channels draw, what a channel tells the requester, who may
 * answer a held screening, and the reminder a held request raises (an alert
 * once a day, an email to the requester once a day, never text they typed).
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfig: { findUnique: jest.fn(async () => ({ projectId: "proj_a", project: { organisationId: "org_a" } })) } },
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockSend = jest.fn(async () => undefined);
jest.mock("@/lib/alerts/email/transport", () => ({
	...jest.requireActual("@/lib/alerts/email/transport"),
	getEmailTransport: jest.fn(async () => ({ name: "smtp", send: mockSend })),
}));

import getMessage from "@/constants/messages";
import { alertKinds } from "@/lib/alerts/kinds";
import { sendScreeningRequest } from "@/lib/mail/intake-screening";
import { PROHIBITED_PRACTICES } from "@/lib/platform/governance/eu-ai-act/types";
import { channelReply, mayAnswerScreening, notifyScreeningNeeded, screeningForm, screeningStateOf, type NotifyDeps } from "@/lib/platform/governance/intake/screening";
import type { IntakeView } from "@/lib/platform/governance/intake/types";

const m = getMessage();
const CLEAR = Object.fromEntries(PROHIBITED_PRACTICES.map((p) => [p, false])) as Record<(typeof PROHIBITED_PRACTICES)[number], boolean>;
const request = (patch: Partial<IntakeView> = {}) =>
	({
		id: "creq0000000000000000001",
		requesterUserId: "user_req",
		assetType: "tool",
		assetKey: null,
		name: "Secret Project Tool",
		purpose: "For Ana Lima",
		status: "submitted",
		dataCategories: [],
		requestedDays: 90,
		updatedAt: "2026-10-14T00:00:00.000Z",
		...patch,
	}) as IntakeView;

describe("the questions", () => {
	it("come from the message catalog, every practice in Art. 5(1) order", () => {
		const form = screeningForm();
		expect(form.questions.map((q) => q.key)).toEqual([...PROHIBITED_PRACTICES]);
		for (const q of form.questions) expect(q.question).toBe(m.EU_PROHIBITED_QUESTIONS[q.key]);
		expect([form.title, form.hint, form.yes, form.no, form.required]).toEqual([m.EU_SCREENING_TITLE, m.EU_SCREENING_HINT, m.EU_SCREENING_YES, m.EU_SCREENING_NO, m.EU_SCREENING_REQUIRED]);
	});
});

describe("what a channel says once a request is filed", () => {
	it("says filed when clear, blocked and why when flagged, held with a link to the questions when missing", () => {
		const clear = channelReply(request({ prohibitedScreening: { answers: CLEAR, flagged: [] } }), "https://app.example");
		expect(clear).toMatchObject({ screening: "clear", screeningLink: null, link: "https://app.example/compliance/ai-requests?request=creq0000000000000000001", summary: m.INTAKE_CHANNEL_FILED("Secret Project Tool") });

		const flagged = channelReply(request({ prohibitedScreening: { answers: { ...CLEAR, social_scoring: true }, flagged: ["social_scoring"] } }), "https://app.example");
		expect(flagged).toMatchObject({ screening: "flagged", flagged: [m.EU_PROHIBITED_SHORT.social_scoring], screeningLink: null });
		expect(flagged.summary).toContain(m.EU_PROHIBITED_SHORT.social_scoring);

		const held = channelReply(request(), "https://app.example");
		expect(held).toMatchObject({
			screening: "missing",
			screeningLink: "https://app.example/compliance/ai-requests?request=creq0000000000000000001&screening=1",
			link: "https://app.example/compliance/ai-requests?request=creq0000000000000000001&screening=1",
			linkTitle: m.INTAKE_CHANNEL_ANSWER_SCREENING,
		});
		expect(channelReply(request(), "").screeningLink).toBe("/compliance/ai-requests?request=creq0000000000000000001&screening=1");
		expect(channelReply(request(), null)).toMatchObject({ link: null, screeningLink: null });
	});

	it("names a state for each outcome", () => {
		expect(screeningStateOf(undefined)).toBe("missing");
		expect(screeningStateOf({ answers: CLEAR, flagged: [] })).toBe("clear");
		expect(screeningStateOf({ answers: CLEAR, flagged: ["manipulation"] })).toBe("flagged");
	});
});

describe("who may answer a held screening", () => {
	it("is the requester alone, while the request is open and unscreened", () => {
		expect(mayAnswerScreening(request(), "user_req")).toBe(true);
		expect(mayAnswerScreening(request({ status: "in_review" }), "user_req")).toBe(true);
		expect(mayAnswerScreening(request({ status: "more_info" }), "user_req")).toBe(true);
		expect(mayAnswerScreening(request(), "user_other")).toBe(false);
		expect(mayAnswerScreening(request(), null)).toBe(false);
		expect(mayAnswerScreening(request({ status: "rejected" }), "user_req")).toBe(false);
		expect(mayAnswerScreening(request({ prohibitedScreening: { answers: CLEAR, flagged: [] } }), "user_req")).toBe(false);
	});
});

describe("the reminder for a held request", () => {
	const deps = (patch: Partial<NotifyDeps> = {}) => ({
		emit: jest.fn(async () => undefined),
		emailOf: jest.fn(async () => "req@acme.test"),
		send: jest.fn(async () => true),
		mayEmail: jest.fn(async () => true),
		...patch,
	});

	it("is a registered alert kind", () => {
		expect(alertKinds().map((k) => k.kind)).toContain("intake.screening_needed");
	});

	it("alerts the organization and emails the requester a link to the questions, without text they typed", async () => {
		const d = deps();
		await notifyScreeningNeeded("cfg_a", request(), d);
		expect(d.emit).toHaveBeenCalledWith(expect.objectContaining({ kind: "intake.screening_needed", organisationId: "org_a", link: "/compliance/ai-requests?request=creq0000000000000000001" }));
		expect(d.send).toHaveBeenCalledWith({ to: "req@acme.test", assetType: "tool", path: "/compliance/ai-requests?request=creq0000000000000000001&screening=1" });
		expect(JSON.stringify([(d.emit as jest.Mock).mock.calls, (d.send as jest.Mock).mock.calls])).not.toMatch(/Secret Project|Ana Lima/);
	});

	it("emails at most once a day per request, and not without an address", async () => {
		const d = deps({ mayEmail: jest.fn(async () => false) });
		await notifyScreeningNeeded("cfg_a", request(), d);
		expect(d.emit).toHaveBeenCalled();
		expect(d.send).not.toHaveBeenCalled();
		const none = deps({ emailOf: jest.fn(async () => null) });
		await notifyScreeningNeeded("cfg_a", request(), none);
		expect(none.send).not.toHaveBeenCalled();
	});

	it("does nothing for a screened or closed request, and never throws", async () => {
		const d = deps();
		await notifyScreeningNeeded("cfg_a", request({ prohibitedScreening: { answers: CLEAR, flagged: [] } }), d);
		await notifyScreeningNeeded("cfg_a", request({ status: "withdrawn" }), d);
		expect(d.emit).not.toHaveBeenCalled();
		const failing = deps({ emailOf: jest.fn(async () => Promise.reject(new Error("db down"))) });
		await expect(notifyScreeningNeeded("cfg_a", request(), failing)).resolves.toBeUndefined();
	});
});

describe("the reminder email", () => {
	it("goes only where email is set up, with the link and no free text", async () => {
		const env = { ALERTS_EMAIL_TRANSPORT: "smtp", ALERTS_SMTP_HOST: "smtp.example", ALERTS_EMAIL_FROM: "alerts@example.com", NEXTAUTH_URL: "https://app.example/" };
		expect(await sendScreeningRequest({ to: "req@acme.test", assetType: "tool", path: "/compliance/ai-requests?request=r1&screening=1" }, {})).toBe(false);
		expect(await sendScreeningRequest({ to: "req@acme.test", assetType: "tool", path: "/compliance/ai-requests?request=r1&screening=1" }, env)).toBe(true);
		const [message] = mockSend.mock.calls[0] as unknown as [{ to: string[]; subject: string; text: string; html: string }];
		expect(message.to).toEqual(["req@acme.test"]);
		expect(message.subject).toBe(m.INTAKE_SCREENING_EMAIL_SUBJECT);
		expect(message.text).toContain("https://app.example/compliance/ai-requests?request=r1&screening=1");
		expect(message.html).toContain("https://app.example/compliance/ai-requests?request=r1&amp;screening=1");
	});
});
