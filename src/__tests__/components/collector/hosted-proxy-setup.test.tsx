/**
 * @jest-environment jsdom
 */
// SHIELD: the "Hosted by Shield360" tab: offered first only where the
// deployment runs the hosted proxy; keys listed in every state; a new key is
// shown once and filled into the base URLs; revoking clears it.
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ProxySetup from "@/components/(playground)/collector/proxy-setup";
import * as m from "@/constants/messages/en";
import { hostedAppSnippets, hostedKeyStatus } from "@/lib/platform/collector/proxy-setup";

type Reply = { data?: unknown; err?: string } | "pending";
const mockReplies: Record<string, Reply> = {};
const mockCalls: { url: string; requestType: string; body?: string }[] = [];

jest.mock("@/utils/hooks/useFetchWrapper", () => {
	const React = jest.requireActual("react");
	function useMockFetchWrapper() {
		const [data, setData] = React.useState(null);
		const [error, setError] = React.useState(null);
		const [isLoading, setLoading] = React.useState(false);
		const fireRequest = React.useCallback(
			async ({ url, requestType, body, successCb, failureCb }: { url: string; requestType: string; body?: string; successCb?: (d: unknown) => void; failureCb?: (e: string) => void }) => {
				mockCalls.push({ url, requestType, body });
				const reply = mockReplies[`${requestType} ${url}`];
				if (reply === "pending") {
					setLoading(true);
					return;
				}
				if (!reply || reply.err) {
					setError(reply?.err || "failed");
					failureCb?.(reply?.err || "failed");
					return;
				}
				setData(reply.data);
				setLoading(false);
				successCb?.(reply.data);
			},
			[]
		);
		return { data, error, isLoading, fireRequest, isFetched: true };
	}
	return { __esModule: true, default: useMockFetchWrapper };
});
jest.mock("sonner", () => ({ toast: { loading: jest.fn(), success: jest.fn(), error: jest.fn() } }));
jest.mock("copy-to-clipboard", () => jest.fn());

const HOSTED = { url: "https://proxy.shield360.ai", region: "AWS us-east-2 (Ohio)" };
const NEW_KEY = "s360p_" + "N".repeat(43);
const ROW = {
	id: "pk_1",
	name: "Production apps",
	prefix: "s360p_… #k3x9q2ab",
	createdBy: "u1",
	createdAt: "2026-09-01T00:00:00.000Z",
	lastUsedAt: null,
	expiresAt: null,
	revokedAt: null,
};

function reply(key: string, value: Reply) {
	mockReplies[key] = value;
}

beforeEach(() => {
	for (const k of Object.keys(mockReplies)) delete mockReplies[k];
	mockCalls.length = 0;
	reply("GET /api/collector/policy", { data: { aiGuard: "warn", aiGuardKinds: {}, aiTools: {}, guardFailClosed: false } });
	reply("GET /api/collector/proxies", { data: { baseUrl: null, proxies: [], heartbeatsUnavailable: false, hostedProxy: HOSTED } });
	reply("GET /api/collector/proxy-keys", { data: { keys: [ROW] } });
	reply("POST /api/collector/proxy-keys", { data: { proxyKey: NEW_KEY, key: { ...ROW, id: "pk_2" } } });
	reply("DELETE /api/collector/proxy-keys/pk_1", { data: { revoked: true } });
});

describe("hosted proxy tab", () => {
	it("is hidden where the deployment runs no hosted proxy", async () => {
		reply("GET /api/collector/proxies", { data: { baseUrl: null, proxies: [], heartbeatsUnavailable: false, hostedProxy: null } });
		render(<ProxySetup server="https://x.example" installKey={null} targets={[]} />);
		expect(await screen.findByRole("tab", { name: m.PROXY_SETUP_TAB_MACHINE })).toBeTruthy();
		expect(screen.queryByRole("tab", { name: m.HOSTED_PROXY_TAB })).toBeNull();
		expect(mockCalls.some((c) => c.url === "/api/collector/proxy-keys")).toBe(false);
	});

	it("comes first, with the data-flow note and the keys, and keeps the self-run tabs", async () => {
		render(<ProxySetup server="https://x.example" installKey={null} targets={[]} />);
		const tabs = await screen.findAllByRole("tab");
		expect(tabs[0].textContent).toBe(m.HOSTED_PROXY_TAB);
		expect(tabs[1].textContent).toBe(m.HOSTED_PROXY_SELF_TAB);
		expect(screen.getByText(m.HOSTED_PROXY_DATA_FLOW(HOSTED.region))).toBeTruthy();
		const row = (await screen.findByText("Production apps")).closest("tr") as HTMLElement;
		expect(within(row).getByText("s360p_… #k3x9q2ab")).toBeTruthy();
		expect(within(row).getByText(m.HOSTED_PROXY_STATUS_ACTIVE)).toBeTruthy();
		// Until a key is made, the base URLs carry a placeholder.
		expect(screen.getByText("https://proxy.shield360.ai/t/<proxy-key>/openai/v1")).toBeTruthy();
		fireEvent.mouseDown(screen.getByRole("tab", { name: m.HOSTED_PROXY_SELF_TAB }));
		expect(await screen.findByRole("tab", { name: m.PROXY_SETUP_TAB_MACHINE })).toBeTruthy();
	});

	it("shows a new key once, fills it into the base URLs, and clears it on revoke", async () => {
		render(<ProxySetup server="https://x.example" installKey={null} targets={[]} />);
		await screen.findByText("Production apps");
		const create = screen.getByRole("button", { name: m.HOSTED_PROXY_CREATE });
		expect((create as HTMLButtonElement).disabled).toBe(true);
		fireEvent.change(screen.getByPlaceholderText(m.HOSTED_PROXY_NAME_PLACEHOLDER), { target: { value: "  CI  " } });
		fireEvent.change(screen.getByDisplayValue(m.HOSTED_PROXY_EXPIRY_OPTIONS[0].label), { target: { value: "90" } });
		fireEvent.click(create);
		expect((await screen.findByTestId("hosted-proxy-key")).textContent).toBe(NEW_KEY);
		expect(screen.getByText(m.HOSTED_PROXY_KEY_ONCE)).toBeTruthy();
		const posted = mockCalls.find((c) => c.requestType === "POST");
		expect(JSON.parse(posted!.body!)).toEqual({ name: "CI", expiresInDays: 90 });
		expect(screen.getByText(`https://proxy.shield360.ai/t/${NEW_KEY}/openai/v1`)).toBeTruthy();
		expect(screen.getByText(`OPENAI_BASE_URL=https://proxy.shield360.ai/t/${NEW_KEY}/openai/v1`)).toBeTruthy();
		// SHIELD: proxy MDM — the Push with MDM files carry the same key.
		expect(screen.getByTestId("proxy-mdm").textContent).toContain(`https://proxy.shield360.ai/t/${NEW_KEY}/anthropic`);
		// Revoking clears the key from the page.
		fireEvent.click(screen.getByRole("button", { name: `${m.HOSTED_PROXY_REVOKE} Production apps` }));
		await waitFor(() => expect(screen.queryByTestId("hosted-proxy-key")).toBeNull());
		expect(mockCalls).toContainEqual({ url: "/api/collector/proxy-keys/pk_1", requestType: "DELETE", body: undefined });
		expect(screen.getByText("https://proxy.shield360.ai/t/<proxy-key>/openai/v1")).toBeTruthy();
	});

	it("covers the loading, empty and error states", async () => {
		reply("GET /api/collector/proxy-keys", "pending");
		const first = render(<ProxySetup server="https://x.example" installKey={null} targets={[]} />);
		expect(await screen.findByText(m.HOSTED_PROXY_KEYS_LOADING)).toBeTruthy();
		first.unmount();

		reply("GET /api/collector/proxy-keys", { data: { keys: [] } });
		const second = render(<ProxySetup server="https://x.example" installKey={null} targets={[]} />);
		expect(await screen.findByText(m.HOSTED_PROXY_KEYS_EMPTY)).toBeTruthy();
		second.unmount();

		reply("GET /api/collector/proxy-keys", { err: "boom" });
		render(<ProxySetup server="https://x.example" installKey={null} targets={[]} />);
		expect(await screen.findByText(m.HOSTED_PROXY_KEYS_ERROR)).toBeTruthy();
	});

	it("labels revoked and expired keys and offers no revoke for them", async () => {
		reply("GET /api/collector/proxy-keys", {
			data: {
				keys: [
					{ ...ROW, id: "pk_r", name: "old", revokedAt: "2026-09-02T00:00:00.000Z" },
					{ ...ROW, id: "pk_e", name: "lapsed", expiresAt: "2026-01-01T00:00:00.000Z" },
				],
			},
		});
		render(<ProxySetup server="https://x.example" installKey={null} targets={[]} />);
		expect(await screen.findByText(m.HOSTED_PROXY_STATUS_REVOKED)).toBeTruthy();
		expect(screen.getByText(m.HOSTED_PROXY_STATUS_EXPIRED)).toBeTruthy();
		expect(screen.queryByRole("button", { name: /Revoke/ })).toBeNull();
	});
});

describe("hosted snippets", () => {
	it("put the key in the path and nothing else", () => {
		const s = hostedAppSnippets("https://proxy.shield360.ai/", "s360p_k");
		expect(s.map((x) => x.baseUrl)).toEqual([
			"https://proxy.shield360.ai/t/s360p_k/openai/v1",
			"https://proxy.shield360.ai/t/s360p_k/anthropic",
			"https://proxy.shield360.ai/t/s360p_k/gemini",
			"https://proxy.shield360.ai/t/s360p_k/openai/v1",
		]);
		expect(s.find((x) => x.id === "litellm")!.code).toContain("api_base: https://proxy.shield360.ai/t/s360p_k/openai/v1");
		expect(JSON.stringify(s)).not.toContain("X-Shield360");
		expect(hostedKeyStatus({ revokedAt: null, expiresAt: null })).toBe("active");
	});
});
