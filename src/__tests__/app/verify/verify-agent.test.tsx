/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import VerifyAgent from "@/app/verify/agent/verify-agent";
import getMessage from "@/constants/messages";

const m = getMessage();
const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
const PASSPORT = `${b64url({ alg: "EdDSA", typ: "shield360-agent+jwt" })}.${b64url({
	iss: "https://app.shield360.ai",
	aud: "api.example.com",
	iat: 1_800_000_000,
	exp: 1_800_000_300,
	agent: { name: "Invoice bot", status: "enrolled" },
	operator: { name: "Acme", domain: "acme.com" },
})}.c2ln`;

const fetchMock = jest.fn();

beforeEach(() => {
	fetchMock.mockReset();
	global.fetch = fetchMock as unknown as typeof fetch;
});

const answer = (status: number, body: unknown) => fetchMock.mockResolvedValueOnce({ ok: status < 400, status, json: async () => body });

function paste(value: string) {
	fireEvent.change(screen.getByLabelText(m.AGENT_VERIFY_PASSPORT), { target: { value } });
}

describe("agent passport check page", () => {
	it("shows the claims, fills the claimed site and reports a valid passport", async () => {
		render(<VerifyAgent />);
		const check = screen.getByRole("button", { name: m.AGENT_VERIFY_CHECK });
		expect(check).toBeDisabled();
		paste(PASSPORT);
		expect(screen.getByText("Invoice bot (enrolled)")).toBeTruthy();
		expect(screen.getByText("Acme · acme.com")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.AGENT_VERIFY_USE_CLAIMED_AUDIENCE("api.example.com") }));
		answer(200, { valid: true, assurance: "named", reason: "mandate_revoked" });
		fireEvent.click(check);
		await screen.findByText(m.AGENT_VERIFY_VALID);
		expect(screen.getByText(m.AGENT_VERIFY_PERSON("Named"))).toBeTruthy();
		expect(screen.getByText(m.AGENT_VERIFY_DOWNGRADES.mandate_revoked)).toBeTruthy();
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("/api/agent-passports/verify");
		expect(JSON.parse(init.body)).toEqual({ passport: PASSPORT, audience: "api.example.com" });
	});

	it("explains why a passport is not valid", async () => {
		render(<VerifyAgent />);
		paste(`Shield360-Agent: ${PASSPORT}`);
		fireEvent.change(screen.getByLabelText(m.AGENT_VERIFY_AUDIENCE), { target: { value: "shop.example.com" } });
		answer(200, { valid: false, reason: "wrong_audience" });
		fireEvent.click(screen.getByRole("button", { name: m.AGENT_VERIFY_CHECK }));
		await screen.findByText(m.AGENT_VERIFY_INVALID);
		expect(screen.getByText(m.AGENT_VERIFY_REASONS.wrong_audience)).toBeTruthy();
		expect(JSON.parse(fetchMock.mock.calls[0][1].body).passport).toBe(PASSPORT);
	});

	it("refuses text that is not a passport without asking the server", () => {
		render(<VerifyAgent />);
		paste("hello");
		expect(screen.getByText(m.AGENT_VERIFY_NOT_A_PASSPORT)).toBeTruthy();
		expect(screen.getByRole("button", { name: m.AGENT_VERIFY_CHECK })).toBeDisabled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("shows the server's error when the check fails", async () => {
		render(<VerifyAgent />);
		paste(PASSPORT);
		fireEvent.change(screen.getByLabelText(m.AGENT_VERIFY_AUDIENCE), { target: { value: "api.example.com" } });
		answer(429, { err: m.AGENT_PASSPORT_RATE_LIMITED });
		fireEvent.click(screen.getByRole("button", { name: m.AGENT_VERIFY_CHECK }));
		await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(m.AGENT_PASSPORT_RATE_LIMITED));
	});
});
