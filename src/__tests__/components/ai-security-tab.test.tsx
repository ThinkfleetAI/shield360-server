/**
 * @jest-environment jsdom
 */
// SHIELD: AI app security — the app's Security tab: loading, the error state
// with retry, the checks table defaulting to monitor, saving the policy, the
// MCP approval queue and the empty findings state.

jest.mock("@/utils/api", () => ({ getRequestHeaders: (h: Record<string, string>) => h }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import AiSecurityTab from "@/components/(playground)/agents/ai-security-tab";
import * as m from "@/constants/messages/en";
import { defaultAiSecurityPolicy } from "@/lib/platform/ai-security/policy";

type Call = { url: string; init?: RequestInit };
let calls: Call[] = [];
let fail = false;

function respond(url: string, init?: RequestInit) {
	calls.push({ url, init });
	if (fail) return { ok: false, json: async () => ({ err: "boom" }) };
	if (url.endsWith("/events?days=7")) return { ok: true, json: async () => ({ data: { days: 7, byCheck: [{ check: "jailbreak", kind: "jailbreak", action: "reported", events: 4 }], recent: [] } }) };
	if (url.endsWith("/tools")) {
		return {
			ok: true,
			json: async () => ({ data: [{ id: "pin1", server: "kb", serverVersion: "1.0", tool: "fact", descriptionHash: "a".repeat(64), description: "Gets a fact.", poisoningScore: 0.7, poisoningRules: ["tool.coercive_ordering"], status: "pending", lastSeenAt: "" }] }),
		};
	}
	if (url.includes("/tools/")) return { ok: true, json: async () => ({ data: { id: "pin1", status: "approved" } }) };
	if (init?.method === "PUT") {
		const body = JSON.parse(String(init.body));
		return { ok: true, json: async () => ({ data: { policy: body.policy, version: 2, changed: ["jailbreak"] } }) };
	}
	return { ok: true, json: async () => ({ data: { policy: defaultAiSecurityPolicy(), version: 0, signingKeys: { keys: [{ kty: "OKP", crv: "Ed25519", x: "abc", kid: "k1" }] } } }) };
}

beforeEach(() => {
	calls = [];
	fail = false;
	global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => respond(String(url), init)) as unknown as typeof fetch;
});

it("shows the error state and retries", async () => {
	fail = true;
	render(<AiSecurityTab app="support bot" />);
	expect(screen.getByText(m.AI_SECURITY_LOADING)).toBeTruthy();
	await screen.findByText(/boom/);
	fail = false;
	fireEvent.click(screen.getByText(m.AI_SECURITY_RETRY));
	await screen.findByText(m.AI_SECURITY_CHECKS_TITLE);
	expect(calls[0].url).toBe("/api/ai-security/apps/support%20bot");
});

it("defaults to monitor, saves a change and approves a tool", async () => {
	render(<AiSecurityTab app="bot" />);
	await screen.findByText(m.AI_SECURITY_CHECKS_TITLE);
	expect(screen.getByText(m.AI_SECURITY_ALL_MONITORING)).toBeTruthy();
	expect(screen.getByText(m.AI_SECURITY_RECENT_EMPTY)).toBeTruthy();
	const select = screen.getByLabelText(`${m.AI_SECURITY_COL_MODE}: ${m.AI_SECURITY_CHECK_LABELS.jailbreak}`) as HTMLSelectElement;
	expect(select.value).toBe("monitor");
	fireEvent.change(select, { target: { value: "enforce" } });
	fireEvent.click(screen.getByText(m.AI_SECURITY_SAVE));
	await screen.findByText(m.AI_SECURITY_SAVED);
	const put = calls.find((c) => c.init?.method === "PUT");
	expect(JSON.parse(String(put?.init?.body)).policy.jailbreak.mode).toBe("enforce");

	expect(screen.getByText("fact")).toBeTruthy();
	fireEvent.click(screen.getByText(m.AI_SECURITY_APPROVE));
	await waitFor(() => expect(screen.getByText(m.AI_SECURITY_PIN_STATUS.approved)).toBeTruthy());
	expect(calls.some((c) => c.url === "/api/ai-security/apps/bot/tools/pin1" && JSON.parse(String(c.init?.body)).decision === "approve")).toBe(true);
});

it("refuses to save tool rules that are not JSON", async () => {
	render(<AiSecurityTab app="bot" />);
	await screen.findByText(m.AI_SECURITY_CHECKS_TITLE);
	fireEvent.change(screen.getByLabelText(m.AI_SECURITY_TOOL_RULES), { target: { value: "{not json" } });
	fireEvent.click(screen.getByText(m.AI_SECURITY_SAVE));
	await screen.findByText(m.AI_SECURITY_TOOL_RULES_INVALID);
	expect(calls.some((c) => c.init?.method === "PUT")).toBe(false);
});

it("shows the environment's signing keys and copies them", async () => {
	const writeText = jest.fn(async () => undefined);
	Object.assign(navigator, { clipboard: { writeText } });
	render(<AiSecurityTab app="bot" />);
	await screen.findByText(m.AI_SECURITY_SIGNING_TITLE);
	expect(screen.getByTestId("ai-security-jwks").textContent).toContain('"kid":"k1"');
	fireEvent.click(screen.getByText(m.AI_SECURITY_COPY));
	await screen.findByText(m.AI_SECURITY_COPIED);
	expect(writeText).toHaveBeenCalledWith(JSON.stringify({ keys: [{ kty: "OKP", crv: "Ed25519", x: "abc", kid: "k1" }] }));
});
