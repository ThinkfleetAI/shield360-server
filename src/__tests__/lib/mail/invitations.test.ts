/**
 * @jest-environment node
 */
const mockSend = jest.fn();
jest.mock("@/lib/alerts/email/transport", () => ({
	...jest.requireActual("@/lib/alerts/email/transport"),
	getEmailTransport: jest.fn(async () => ({ name: "ses", send: mockSend })),
}));

import { invitationEmailsEnabled, renderInvitationEmail, sendInvitationEmail } from "@/lib/mail/invitations";

const ON = { SHIELD360_INVITATION_EMAILS: "true", ALERTS_EMAIL_FROM: "team@shield360.ai", ALERTS_SES_REGION: "us-east-1" };

beforeEach(() => jest.clearAllMocks());

describe("invitation emails", () => {
	it("are off unless switched on and a transport is configured", () => {
		expect(invitationEmailsEnabled({})).toBe(false);
		expect(invitationEmailsEnabled({ SHIELD360_INVITATION_EMAILS: "true" })).toBe(false);
		expect(invitationEmailsEnabled({ ...ON, SHIELD360_INVITATION_EMAILS: "false" })).toBe(false);
		expect(invitationEmailsEnabled(ON)).toBe(true);
	});

	it("escape names in HTML and keep the subject on one line", () => {
		const { subject, html } = renderInvitationEmail({
			to: "a@b.co",
			organisationName: "Acme\r\nBcc: x@y.z <script>",
			inviterName: "<b>Eve</b>",
			link: "https://app.shield360.ai/invitation?invitation=abc",
		});
		expect(subject).not.toMatch(/[\r\n]/);
		expect(html).not.toContain("<script>");
		expect(html).toContain("&lt;b&gt;Eve&lt;/b&gt;");
		expect(html).toContain('href="https://app.shield360.ai/invitation?invitation=abc"');
	});

	it("send nothing when off", async () => {
		expect(await sendInvitationEmail({ to: "a@b.co", organisationName: "Acme", link: "x" }, {})).toBe(false);
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("send through the configured transport, and never throw", async () => {
		expect(await sendInvitationEmail({ to: "a@b.co", organisationName: "Acme", link: "https://x" }, ON)).toBe(true);
		expect(mockSend.mock.calls[0][0].to).toEqual(["a@b.co"]);
		const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
		mockSend.mockRejectedValueOnce(new Error("ses down for a@b.co"));
		expect(await sendInvitationEmail({ to: "a@b.co", organisationName: "Acme", link: "https://x?invitation=secret" }, ON)).toBe(false);
		expect(String(log.mock.calls[0][0])).not.toContain("a@b.co");
		expect(String(log.mock.calls[0][0])).not.toContain("secret");
		log.mockRestore();
	});

	it("come from their own sender when one is set, and the alerts sender otherwise", async () => {
		await sendInvitationEmail({ to: "a@b.co", organisationName: "Acme", link: "https://x" }, ON);
		expect(mockSend.mock.calls[0][0]).not.toHaveProperty("from");
		await sendInvitationEmail({ to: "a@b.co", organisationName: "Acme", link: "https://x" }, { ...ON, SHIELD360_INVITATION_EMAIL_FROM: "Shield360 <invitations@shield360.ai>" });
		expect(mockSend.mock.calls[1][0].from).toBe("Shield360 <invitations@shield360.ai>");
		// A malformed sender is ignored rather than sent.
		await sendInvitationEmail({ to: "a@b.co", organisationName: "Acme", link: "https://x" }, { ...ON, SHIELD360_INVITATION_EMAIL_FROM: "x\r\nBcc: y@z.co" });
		expect(mockSend.mock.calls[2][0]).not.toHaveProperty("from");
	});
});
