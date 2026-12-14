/**
 * @jest-environment jsdom
 *
 * SHIELD: plans — signed in as the wrong account, the invitation page offers
 * to sign out and come back to the same invitation.
 */
const mockSignOut = jest.fn(async () => undefined);
const mockBase316SignOut = jest.fn(async () => undefined);
let mockSession: unknown = { user: { email: "ryan.rader@outlook.com" } };
jest.mock("next-auth/react", () => ({ signOut: (...a: unknown[]) => mockSignOut(...(a as [])), useSession: () => ({ data: mockSession }) }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@base316/react", () => ({ AcceptInvitation: () => null, useBase316: () => ({ signOut: mockBase316SignOut }) }));
jest.mock("@/components/base316/provider", () => ({ Base316Session: ({ children }: { children: unknown }) => children }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { InvitationAcceptance } from "@/components/base316/invitation-acceptance";
import * as m from "@/constants/messages/en";

beforeEach(() => {
	jest.clearAllMocks();
	window.history.replaceState(null, "", "/invitation?invitation=tok_1");
});

describe("InvitationAcceptance", () => {
	it("offers to switch accounts and returns to the same invitation", async () => {
		render(<InvitationAcceptance publishableKey="pk" apiUrl="https://b316" />);
		expect(screen.getByText(m.INVITATION_SIGNED_IN_AS("ryan.rader@outlook.com"), { exact: false })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.INVITATION_SWITCH_ACCOUNT }));
		await waitFor(() => expect(mockSignOut).toHaveBeenCalled());
		expect(mockBase316SignOut).toHaveBeenCalled();
		expect(mockSignOut).toHaveBeenCalledWith({ callbackUrl: `/login?callbackUrl=${encodeURIComponent("/invitation?invitation=tok_1")}` });
	});

	it("shows nothing extra to somebody not signed in", () => {
		mockSession = null;
		render(<InvitationAcceptance publishableKey="pk" apiUrl="https://b316" />);
		expect(screen.queryByRole("button", { name: m.INVITATION_SWITCH_ACCOUNT })).toBeNull();
		mockSession = { user: { email: "ryan.rader@outlook.com" } };
	});
});
