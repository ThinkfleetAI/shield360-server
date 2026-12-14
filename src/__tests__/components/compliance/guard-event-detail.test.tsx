/**
 * @jest-environment jsdom
 *
 * SHIELD: credential fingerprints — a Data protection event shows each value
 * as its type and token, the vault secret it matches, and how often the same
 * value has turned up; never any character of the value.
 */

const mockFetch = { data: undefined as unknown, error: undefined, isLoading: false, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => mockFetch }));
jest.mock("@/components/(playground)/collector/entity-link", () => ({
	__esModule: true,
	default: ({ name }: { name: string }) => <span>{name}</span>,
}));

import { fireEvent, render, screen } from "@testing-library/react";
import GuardEventDetailSheet from "@/components/(playground)/compliance/guard-event-detail";
import getMessage from "@/constants/messages";

const m = getMessage();

const event = {
	eventId: "e1",
	occurredAt: "2026-09-30 10:00:00.000",
	outcome: "blocked",
	source: "coding_agent",
	client: "claude-code",
	target: "command",
	kinds: ["api_key", "payment_card"],
	tool: "Bash",
	userName: "ana",
	hostName: "mac",
	environment: "",
	sessionId: "",
	model: "",
	guardName: "agent-guard",
	subject: "curl -H 'x: [api_key:fp_3f9c2a1b]'",
	findings: [
		{ kind: "api_key", masked: "[api_key:fp_3f9c2a1b]", fingerprint: "3f9c2a1b44556677", vaultRef: { id: "s-1", name: "OPENAI_API_KEY" } },
		{ kind: "payment_card", masked: "[payment_card]" },
	],
	policyVersion: "",
	overrideReason: "",
};

describe("GuardEventDetailSheet", () => {
	it("shows tokens, the vault secret and the correlation, and no partial value", () => {
		mockFetch.data = {
			event,
			fingerprints: [
				{ fingerprint: "3f9c2a1b44556677", kind: "api_key", masked: "[api_key:fp_3f9c2a1b]", events: 5, blocked: 4, people: ["ana", "bo"], computers: ["mac", "pc", "vm"], firstSeen: "2026-09-01", lastSeen: "2026-09-30" },
			],
			session: [],
			person: [],
		};
		const onFingerprint = jest.fn();
		render(<GuardEventDetailSheet eventId="e1" onClose={() => {}} onOpen={() => {}} onFingerprint={onFingerprint} />);

		expect(screen.getAllByText("[api_key:fp_3f9c2a1b]").length).toBeGreaterThan(0);
		expect(screen.getByText("[payment_card]")).toBeTruthy();
		// SHIELD: workspace isolation — the vault is Engineering's page: the secret is named, not linked.
		expect(screen.getByText("OPENAI_API_KEY")).toBeTruthy();
		expect(screen.queryByRole("link", { name: "OPENAI_API_KEY" })).toBeNull();
		expect(screen.getByText(new RegExp(m.CREDENTIAL_SEEN_SUMMARY(5, 4, 2, 3).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeTruthy();
		expect(screen.getByText(m.CREDENTIAL_NO_FINGERPRINT)).toBeTruthy();
		expect(screen.getByText(m.CREDENTIAL_NOTHING_KEPT_NOTE)).toBeTruthy();

		fireEvent.click(screen.getByText(m.CREDENTIAL_SHOW_EVERY_EVENT));
		expect(onFingerprint).toHaveBeenCalledWith("3f9c2a1b44556677");
		expect(document.body.textContent).not.toMatch(/sk-|…|••••/);
	});
});
