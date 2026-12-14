/**
 * @jest-environment jsdom
 */
// SHIELD: the AI proxy panel: key filled in, a token made in the browser and
// never sent, connected proxies in every state, revoke through the existing
// device route, and the settings the proxy enforces.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ProxySetup from "@/components/(playground)/collector/proxy-setup";
import * as m from "@/constants/messages/en";
import { COLLECTOR_POLICY_SAVED_EVENT } from "@/lib/platform/collector/proxy-setup";

type Reply = { data?: unknown; err?: string } | "pending";
const mockReplies: Record<string, Reply> = {};
const mockCalls: { url: string; requestType: string }[] = [];

jest.mock("@/utils/hooks/useFetchWrapper", () => {
	const React = jest.requireActual("react");
	function useMockFetchWrapper() {
			const [data, setData] = React.useState(null);
			const [error, setError] = React.useState(null);
			const [isLoading, setLoading] = React.useState(false);
			const fireRequest = React.useCallback(
				async ({ url, requestType, successCb, failureCb }: { url: string; requestType: string; successCb?: (d: unknown) => void; failureCb?: (e: string) => void }) => {
					mockCalls.push({ url, requestType });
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

const KEY = "s360i_fresh_key_value";
const SERVER = "https://opened.example.com";
const POLICY = {
	aiGuard: "block",
	aiGuardKinds: { email: "warn", ssn: "block" },
	aiTools: { default: "warn", openai: "block", anthropic: "allow" },
	guardFailClosed: true,
};
const PROXY = {
	id: "dev_p1",
	hostname: "gw-1",
	version: "1.4.0",
	sharedEnrolment: false,
	enrolledAt: "2026-09-01T00:00:00.000Z",
	lastSeenAt: new Date().toISOString(),
	revokedAt: null,
	status: "active",
	policyVersion: "abc123def456789",
	policyFetchedAt: new Date().toISOString(),
	listenMode: "remote",
	upstreams: ["openai", "anthropic"],
	inspected: 12,
	blocked: 3,
};

function reply(key: string, value: Reply) {
	mockReplies[key] = value;
}

beforeEach(() => {
	for (const k of Object.keys(mockReplies)) delete mockReplies[k];
	mockCalls.length = 0;
	reply("GET /api/collector/policy", { data: POLICY });
	reply("GET /api/collector/proxies", { data: { baseUrl: "https://public.example.com", proxies: [PROXY], heartbeatsUnavailable: false } });
	reply("DELETE /api/collector/devices/dev_p1", { data: { revoked: true } });
});

const targets = [{ os: "darwin" as const, file: "shield360-darwin-arm64", label: "macOS (Apple silicon)", url: "/api/cli/download/shield360-darwin-arm64" }];

describe("ProxySetup", () => {
	it("fills the install key and the configured base URL into the enroll command", async () => {
		render(<ProxySetup server={SERVER} installKey={KEY} targets={targets} />);
		await screen.findByText("gw-1");
		expect(screen.getByText(`SHIELD360_INSTALL_KEY=${KEY} shield360 proxy enroll --url https://public.example.com`)).toBeTruthy();
		expect(screen.getByText("shield360 proxy install")).toBeTruthy();
		expect(screen.getByText("shield360 proxy status")).toBeTruthy();
		expect(screen.getByText("macOS (Apple silicon)")).toBeTruthy();
		expect(screen.queryByText(m.PROXY_SETUP_KEY_HINT)).toBeNull();
	});

	it("says where the key comes from when none is shown", async () => {
		render(<ProxySetup server={SERVER} installKey={null} targets={[]} />);
		expect(await screen.findByText(m.PROXY_SETUP_KEY_HINT)).toBeTruthy();
		expect(screen.getByText(/SHIELD360_INSTALL_KEY=<install-key>/)).toBeTruthy();
	});

	it("generates the access token in the browser without any request", async () => {
		const fetchSpy = jest.fn();
		(global as any).fetch = fetchSpy;
		const getRandomValues = jest.spyOn(globalThis.crypto, "getRandomValues");
		render(<ProxySetup server={SERVER} installKey={KEY} targets={[]} />);
		await screen.findByText("gw-1");
		fireEvent.mouseDown(screen.getByRole("tab", { name: m.PROXY_SETUP_TAB_CONTAINER }));
		const callsBefore = mockCalls.length;
		fireEvent.click(await screen.findByRole("button", { name: m.PROXY_SETUP_TOKEN_GENERATE }));
		const token = (await screen.findByTestId("proxy-access-token")).textContent || "";
		expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(getRandomValues).toHaveBeenCalled();
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(mockCalls.length).toBe(callsBefore);
		expect(screen.getByText(m.PROXY_SETUP_TOKEN_ONCE)).toBeTruthy();
		// It fills the docker run snippet, with the key and URL.
		const snippet = screen.getByText(/docker run -d --name shield360-proxy/);
		expect(snippet.textContent).toContain(`SHIELD360_PROXY_ACCESS_TOKEN=${token}`);
		expect(snippet.textContent).toContain(`SHIELD360_INSTALL_KEY=${KEY}`);
		expect(snippet.textContent).toContain("SHIELD360_URL=https://public.example.com");
		getRandomValues.mockRestore();
	});

	it("shows each connected proxy's status, policy and activity", async () => {
		render(<ProxySetup server={SERVER} installKey={null} targets={[]} />);
		const row = (await screen.findByText("gw-1")).closest("tr") as HTMLElement;
		expect(within(row).getByText(m.PROXY_SETUP_STATUS_LABELS.active)).toBeTruthy();
		expect(within(row).getByText(m.PROXY_SETUP_MODE_LABELS.remote)).toBeTruthy();
		expect(within(row).getByText("abc123def456")).toBeTruthy();
		expect(within(row).getByText(m.PROXY_SETUP_ACTIVITY(12, 3))).toBeTruthy();
		expect(within(row).getByText(m.PROXY_SETUP_UPSTREAMS("openai, anthropic"))).toBeTruthy();
	});

	it("revokes through the existing device route and reloads", async () => {
		render(<ProxySetup server={SERVER} installKey={null} targets={[]} />);
		await screen.findByText("gw-1");
		reply("GET /api/collector/proxies", { data: { baseUrl: null, proxies: [{ ...PROXY, status: "revoked", revokedAt: new Date().toISOString() }], heartbeatsUnavailable: false } });
		fireEvent.click(screen.getByRole("button", { name: `${m.PROXY_SETUP_REVOKE} gw-1` }));
		await waitFor(() => expect(mockCalls).toContainEqual({ url: "/api/collector/devices/dev_p1", requestType: "DELETE" }));
		expect(await screen.findByText(m.PROXY_SETUP_STATUS_LABELS.revoked)).toBeTruthy();
		expect(screen.queryByRole("button", { name: `${m.PROXY_SETUP_REVOKE} gw-1` })).toBeNull();
	});

	it("does not offer to revoke a proxy that shares a collector's enrollment", async () => {
		reply("GET /api/collector/proxies", { data: { baseUrl: null, proxies: [{ ...PROXY, sharedEnrolment: true }], heartbeatsUnavailable: false } });
		render(<ProxySetup server={SERVER} installKey={null} targets={[]} />);
		await screen.findByText("gw-1");
		expect(screen.getByText(m.PROXY_SETUP_SHARED_ENROLMENT)).toBeTruthy();
		expect(screen.queryByRole("button", { name: `${m.PROXY_SETUP_REVOKE} gw-1` })).toBeNull();
	});

	it("covers the loading, empty and error states", async () => {
		reply("GET /api/collector/proxies", "pending");
		const { unmount } = render(<ProxySetup server={SERVER} installKey={null} targets={[]} />);
		expect(await screen.findByText(m.PROXY_SETUP_CONNECTED_LOADING)).toBeTruthy();
		unmount();

		reply("GET /api/collector/proxies", { data: { baseUrl: null, proxies: [], heartbeatsUnavailable: true } });
		const second = render(<ProxySetup server={SERVER} installKey={null} targets={[]} />);
		expect(await screen.findByText(m.PROXY_SETUP_CONNECTED_EMPTY)).toBeTruthy();
		expect(screen.getByText(m.PROXY_SETUP_HEARTBEATS_UNAVAILABLE)).toBeTruthy();
		// No proxies yet: the commands use the address the page was opened at.
		expect(screen.getByText(/shield360 proxy enroll --url https:\/\/opened\.example\.com/)).toBeTruthy();
		second.unmount();

		reply("GET /api/collector/proxies", { err: "boom" });
		render(<ProxySetup server={SERVER} installKey={null} targets={[]} />);
		expect(await screen.findByText(m.PROXY_SETUP_CONNECTED_ERROR)).toBeTruthy();
		reply("GET /api/collector/proxies", { data: { baseUrl: null, proxies: [PROXY], heartbeatsUnavailable: false } });
		fireEvent.click(screen.getAllByRole("button", { name: m.PROXY_SETUP_RETRY })[0]);
		expect(await screen.findByText("gw-1")).toBeTruthy();
	});

	it("summarizes the settings the proxy enforces, with links to them, and refreshes after a save", async () => {
		render(<ProxySetup server={SERVER} installKey={null} targets={[]} />);
		expect(await screen.findByText(`${m.COLLECTOR_POLICY_AI_GUARD_BLOCK} · ${m.PROXY_SETUP_SETTINGS_OVERRIDES(2)}`)).toBeTruthy();
		expect(
			screen.getByText(`${m.PROXY_SETUP_SETTINGS_TOOLS_DEFAULT(m.COLLECTOR_POLICY_AI_TOOL_WARN)} · ${m.PROXY_SETUP_SETTINGS_BLOCKED(m.COLLECTOR_POLICY_AI_VENDOR_LABELS.openai)}`)
		).toBeTruthy();
		expect(screen.getByText(m.PROXY_SETUP_SETTINGS_FAIL_CLOSED_ON)).toBeTruthy();
		const links = screen.getAllByRole("link", { name: m.PROXY_SETUP_SETTINGS_EDIT }).map((a) => a.getAttribute("href"));
		// SHIELD: central policy — the settings live in Compliance → Policies.
		expect(links).toEqual(["/compliance/policies#sensitive-data", "/compliance/policies#ai-tools", "/compliance/policies#sensitive-data"]);
		expect(screen.getByText(m.PROXY_SETUP_SETTINGS_LOCAL_ONLY)).toBeTruthy();

		reply("GET /api/collector/policy", { data: { ...POLICY, aiGuard: "warn", aiGuardKinds: {}, aiTools: {} } });
		act(() => {
			window.dispatchEvent(new Event(COLLECTOR_POLICY_SAVED_EVENT));
		});
		expect(await screen.findByText(`${m.COLLECTOR_POLICY_AI_GUARD_WARN} · ${m.PROXY_SETUP_SETTINGS_OVERRIDES(0)}`)).toBeTruthy();
		// Fail closed only applies when prompt protection blocks.
		expect(screen.getByText(m.PROXY_SETUP_SETTINGS_FAIL_CLOSED_OFF)).toBeTruthy();
		expect(screen.getByText(m.PROXY_SETUP_SETTINGS_BLOCKED_NONE, { exact: false })).toBeTruthy();
	});

	it("points apps at the proxy locally and, with the token header, remotely", async () => {
		render(<ProxySetup server={SERVER} installKey={null} targets={[]} />);
		await screen.findByText("gw-1");
		fireEvent.mouseDown(screen.getByRole("tab", { name: m.PROXY_SETUP_TAB_APPS }));
		expect(await screen.findByText("http://127.0.0.1:8787/openai/v1")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.PROXY_SETUP_APPS_MODE_CONTAINER }));
		expect(await screen.findByText("http://<proxy-host>:8787/openai/v1")).toBeTruthy();
		expect(screen.getAllByText(/X-Shield360-Proxy-Token/, { selector: "pre" }).length).toBeGreaterThan(0);
	});

	it("offers Push with MDM beside the self-run tabs, pointed at the local proxy", async () => {
		render(<ProxySetup server={SERVER} installKey={null} targets={[]} />);
		await screen.findByText("gw-1");
		fireEvent.mouseDown(screen.getByRole("tab", { name: m.PROXY_MDM_TAB }));
		expect(await screen.findByTestId("proxy-mdm")).toBeTruthy();
		expect(screen.getByRole("button", { name: m.PROXY_MDM_MODE_LOCAL }).getAttribute("aria-pressed")).toBe("true");
		expect(screen.getAllByText(/127\.0\.0\.1:8787\/anthropic/, { selector: "pre" }).length).toBeGreaterThan(0);
	});
});
