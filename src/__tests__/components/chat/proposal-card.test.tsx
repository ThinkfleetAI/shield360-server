/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ProposalCard from "@/components/(playground)/chat/proposal-card";
import getMessage from "@/constants/messages";

jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

// SHIELD: security — the card shows what the server verified and changes nothing until Confirm.
describe("ProposalCard", () => {
	const m = getMessage();
	const calls: Array<{ action: string; token: string }> = [];
	beforeEach(() => {
		calls.length = 0;
		(global as unknown as { fetch: unknown }).fetch = jest.fn(async (_url: string, init: { body: string }) => {
			const body = JSON.parse(init.body);
			calls.push(body);
			if (body.action === "check") {
				return { ok: true, json: async () => ({ data: { tool: "create_alert_destination", params: [{ name: "url", value: "https://hooks.example/x" }], expiresAt: new Date().toISOString() } }) };
			}
			return { ok: true, json: async () => ({ data: { message: null } }) };
		});
	});

	it("shows the verified change and acts only on Confirm", async () => {
		render(<ProposalCard token="rp1.a.b" />);
		expect(await screen.findByText("https://hooks.example/x")).toBeTruthy();
		expect(calls.map((c) => c.action)).toEqual(["check"]);
		fireEvent.click(screen.getByRole("button", { name: m.REX_PROPOSAL_CONFIRM }));
		await waitFor(() => expect(screen.getByText(m.REX_PROPOSAL_DONE)).toBeTruthy());
		expect(calls.map((c) => c.action)).toEqual(["check", "confirm"]);
	});

	it("Cancel changes nothing", async () => {
		render(<ProposalCard token="rp1.a.b" />);
		await screen.findByText("https://hooks.example/x");
		fireEvent.click(screen.getByRole("button", { name: m.REX_PROPOSAL_CANCEL }));
		expect(screen.getByText(m.REX_PROPOSAL_CANCELLED)).toBeTruthy();
		expect(calls.map((c) => c.action)).toEqual(["check"]);
	});

	it("a proposal the server refuses offers no Confirm", async () => {
		(global as unknown as { fetch: unknown }).fetch = jest.fn(async () => ({ ok: false, json: async () => ({ err: m.REX_PROPOSAL_INVALID }) }));
		render(<ProposalCard token="rp1.fake.sig" />);
		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.REX_PROPOSAL_CONFIRM })).toBeNull();
	});
});
