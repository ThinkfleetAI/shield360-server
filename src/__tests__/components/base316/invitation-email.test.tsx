/**
 * @jest-environment jsdom
 *
 * SHIELD: plans — after inviting someone, the inviter is told whether the
 * invitation was emailed, and gets the link when it was not.
 */
const mockToast = { success: jest.fn(), warning: jest.fn() };
jest.mock("sonner", () => ({ get toast() { return mockToast; } }));
jest.mock("@base316/react", () => ({ Invoices: () => null, PricingTable: () => null, SubscriptionManager: () => null, TeamMembers: () => null }));
jest.mock("@/components/base316/provider", () => ({ Base316Session: ({ children }: { children: unknown }) => children }));

import { emailInvitation } from "@/components/base316/panel";
import * as m from "@/constants/messages/en";

const reply = (body: unknown, status = 200) => {
	global.fetch = jest.fn(async () => ({ ok: status < 400, status, json: async () => body })) as unknown as typeof fetch;
};

beforeEach(() => jest.clearAllMocks());

describe("emailInvitation", () => {
	it("says the invitation was emailed", async () => {
		reply({ sent: true });
		await emailInvitation("a@b.co", "tok", "/invitation");
		expect(mockToast.success).toHaveBeenCalledWith(m.INVITATION_EMAIL_SENT("a@b.co"));
		expect(mockToast.warning).not.toHaveBeenCalled();
	});

	it("says no email went out when the deployment does not send them, and offers the link", async () => {
		reply({ sent: false, reason: "disabled" });
		const write = jest.fn(async () => undefined);
		Object.assign(navigator, { clipboard: { writeText: write } });
		await emailInvitation("a@b.co", "tok 1", "/invitation");
		const [message, options] = mockToast.warning.mock.calls[0];
		expect(message).toBe(m.INVITATION_EMAIL_DISABLED);
		expect(options.action.label).toBe(m.INVITATION_EMAIL_COPY_LINK);
		options.action.onClick();
		expect(write).toHaveBeenCalledWith(`${window.location.origin}/invitation?invitation=tok+1`);
	});

	it("passes on the server's reason when sending failed, or a fallback when the request did", async () => {
		reply({ sent: false, err: m.INVITATION_EMAIL_NOT_SENT }, 502);
		await emailInvitation("a@b.co", "tok");
		expect(mockToast.warning.mock.calls[0][0]).toBe(m.INVITATION_EMAIL_NOT_SENT);
		global.fetch = jest.fn(async () => {
			throw new Error("offline");
		}) as unknown as typeof fetch;
		await emailInvitation("a@b.co", "tok");
		expect(mockToast.warning.mock.calls[1][0]).toBe(m.INVITATION_EMAIL_NOT_SENT);
	});
});
