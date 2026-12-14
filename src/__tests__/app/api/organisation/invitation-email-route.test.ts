/**
 * @jest-environment node
 */
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (permission: string, handler: unknown) => {
		(globalThis as { __permission?: string }).__permission = permission;
		return handler;
	},
}));
const mockUses = jest.fn(() => true);
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => mockUses() }));
const mockPrincipal = jest.fn();
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: (...a: unknown[]) => mockPrincipal(...a) }));
const mockConsume = jest.fn();
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));
const mockPreview = jest.fn();
jest.mock("@/lib/base316/api", () => ({ previewInvitation: (...a: unknown[]) => mockPreview(...a) }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisation: { findUnique: jest.fn(async () => ({ name: "Acme" })) },
		user: { findUnique: jest.fn(async () => ({ name: "Ada" })) },
	},
}));
const mockSend = jest.fn();
const mockEnabled = jest.fn(() => true);
jest.mock("@/lib/mail/invitations", () => ({
	appUrl: () => "https://app.shield360.ai",
	invitationEmailsEnabled: () => mockEnabled(),
	sendInvitationEmail: (...a: unknown[]) => mockSend(...a),
}));

import { POST } from "@/app/api/organisation/invitation-email/route";

const TOKEN = "tok_abcdefghijklmnopqrstuvwxyz";
const req = (body: unknown, raw?: string) =>
	new Request("http://x/api/organisation/invitation-email", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: raw ?? JSON.stringify(body),
	});

beforeEach(() => {
	jest.clearAllMocks();
	mockUses.mockReturnValue(true);
	mockEnabled.mockReturnValue(true);
	mockPrincipal.mockResolvedValue({ userId: "u1", organisationId: "org-1" });
	mockConsume.mockResolvedValue({ allowed: true });
	mockPreview.mockResolvedValue({ email: "bob@acme.com", organizationName: "Acme", roleName: "Member" });
	mockSend.mockResolvedValue(true);
});

describe("POST /api/organisation/invitation-email", () => {
	it("requires the member-management permission", () => {
		expect((globalThis as { __permission?: string }).__permission).toBe("organisation.members");
	});

	it("does not exist outside the hosted SaaS", async () => {
		mockUses.mockReturnValue(false);
		expect((await POST(req({ email: "bob@acme.com", token: TOKEN }))).status).toBe(404);
	});

	it("answers 400 to malformed JSON or input", async () => {
		expect((await POST(req(null, "{bad"))).status).toBe(400);
		expect((await POST(req({ email: "nope", token: TOKEN }))).status).toBe(400);
		expect((await POST(req({ email: "bob@acme.com", token: "short" }))).status).toBe(400);
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("refuses a token that is not a live invitation for that address", async () => {
		mockPreview.mockResolvedValue({ email: "someone@else.com", organizationName: "Acme" });
		expect((await POST(req({ email: "bob@acme.com", token: TOKEN }))).status).toBe(400);
		mockPreview.mockRejectedValue(new Error("404"));
		expect((await POST(req({ email: "bob@acme.com", token: TOKEN }))).status).toBe(400);
		expect(mockSend).not.toHaveBeenCalled();
	});

	it("sends with a link the server builds, not one from the request", async () => {
		const res = await POST(req({ email: "Bob@Acme.com", token: TOKEN, link: "https://evil.example" }));
		expect(res.status).toBe(200);
		expect(mockSend).toHaveBeenCalledWith({
			to: "bob@acme.com",
			organisationName: "Acme",
			inviterName: "Ada",
			link: `https://app.shield360.ai/invitation?invitation=${TOKEN}`,
		});
	});

	it("is rate limited per person", async () => {
		mockConsume.mockResolvedValue({ allowed: false });
		expect((await POST(req({ email: "bob@acme.com", token: TOKEN }))).status).toBe(429);
	});

	it("says when emails are switched off, sending nothing", async () => {
		mockEnabled.mockReturnValue(false);
		const res = await POST(req({ email: "bob@acme.com", token: TOKEN }));
		expect(await res.json()).toEqual({ sent: false, reason: "disabled" });
		expect(mockSend).not.toHaveBeenCalled();
	});
});
