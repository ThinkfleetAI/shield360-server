/**
 * @jest-environment jsdom
 */
// SHIELD: "Push with MDM" — mode switching, the copy blocks per tool, the
// key placeholder, and where the panel offers it.
import { fireEvent, render, screen } from "@testing-library/react";
import copy from "copy-to-clipboard";
import ProxyMdm from "@/components/(playground)/collector/proxy-mdm";
import * as m from "@/constants/messages/en";

jest.mock("copy-to-clipboard", () => jest.fn());

const HOSTED = "https://proxy.shield360.ai";
const KEY = "s360p_" + "K".repeat(43);

function pre(label: string): string {
	const button = screen.getByRole("button", { name: `${m.COPY_SNIPPET}: ${label}` });
	return (button.parentElement?.querySelector("pre")?.textContent || "") as string;
}

function openTab(name: string) {
	fireEvent.mouseDown(screen.getByRole("tab", { name }));
}

beforeEach(() => (copy as jest.Mock).mockClear());

describe("ProxyMdm", () => {
	it("starts on the hosted proxy with the fresh key filled in, and warns that it is a secret", () => {
		render(<ProxyMdm hostedUrl={HOSTED} proxyKey={KEY} />);
		expect(screen.getByRole("button", { name: m.PROXY_MDM_MODE_HOSTED }).getAttribute("aria-pressed")).toBe("true");
		expect(screen.getByText(m.PROXY_MDM_HOSTED_KEY_FILLED)).toBeTruthy();
		expect(screen.getByText(m.PROXY_MDM_SECRET_WARNING)).toBeTruthy();
		expect(JSON.parse(pre(m.PROXY_MDM_CLAUDE_SETTINGS))).toEqual({ env: { ANTHROPIC_BASE_URL: `${HOSTED}/t/${KEY}/anthropic` } });
		expect(screen.getByText("/Library/Application Support/ClaudeCode/managed-settings.json")).toBeTruthy();
		expect(screen.getByText("C:\\Program Files\\ClaudeCode\\managed-settings.json")).toBeTruthy();
		expect(screen.getByText(m.PROXY_MDM_COVERS)).toBeTruthy();
	});

	it("uses the <proxy-key> placeholder until a key is created", () => {
		render(<ProxyMdm hostedUrl={HOSTED} proxyKey={null} />);
		expect(screen.getByText(m.PROXY_MDM_HOSTED_KEY_MISSING)).toBeTruthy();
		expect(pre(m.PROXY_MDM_CLAUDE_SETTINGS)).toContain(`${HOSTED}/t/<proxy-key>/anthropic`);
	});

	it("offers no hosted mode without a hosted proxy and defaults to local", () => {
		render(<ProxyMdm hostedUrl={null} proxyKey={null} />);
		expect(screen.queryByRole("button", { name: m.PROXY_MDM_MODE_HOSTED })).toBeNull();
		expect(screen.getByRole("button", { name: m.PROXY_MDM_MODE_LOCAL }).getAttribute("aria-pressed")).toBe("true");
		expect(screen.queryByText(m.PROXY_MDM_SECRET_WARNING)).toBeNull();
		expect(pre(m.PROXY_MDM_CLAUDE_SETTINGS)).toContain("http://127.0.0.1:8787/anthropic");
	});

	it("switches to a container URL, validates it and adds the token header", () => {
		render(<ProxyMdm hostedUrl={HOSTED} proxyKey={KEY} />);
		fireEvent.click(screen.getByRole("button", { name: m.PROXY_MDM_MODE_CONTAINER }));
		const input = screen.getByPlaceholderText(m.PROXY_MDM_CONTAINER_URL_PLACEHOLDER);
		expect(pre(m.PROXY_MDM_CLAUDE_SETTINGS)).toContain("http://<proxy-host>:8787/anthropic");
		fireEvent.change(input, { target: { value: "ftp://nope" } });
		expect(screen.getByText(m.PROXY_MDM_CONTAINER_URL_INVALID)).toBeTruthy();
		fireEvent.change(input, { target: { value: "http://proxy.internal:8787/" } });
		expect(screen.queryByText(m.PROXY_MDM_CONTAINER_URL_INVALID)).toBeNull();
		const settings = JSON.parse(pre(m.PROXY_MDM_CLAUDE_SETTINGS));
		expect(settings.env).toEqual({
			ANTHROPIC_BASE_URL: "http://proxy.internal:8787/anthropic",
			ANTHROPIC_CUSTOM_HEADERS: "X-Shield360-Proxy-Token: <access-token>",
		});
		expect(screen.getByText(m.PROXY_MDM_CLAUDE_HEADERS_HINT)).toBeTruthy();
		// The key never leaks into another mode's files.
		expect(document.body.textContent).not.toContain(KEY);

		openTab(m.PROXY_MDM_TOOL_CODEX);
		expect(screen.queryByRole("button", { name: `${m.COPY_SNIPPET}: ${m.PROXY_MDM_CODEX_BUILTIN}` })).toBeNull();
		expect(pre(m.PROXY_MDM_CODEX_PROVIDER)).toContain('http_headers = { "X-Shield360-Proxy-Token" = "<access-token>" }');
	});

	it("gives Codex and the machine-wide variables per OS, and copies a block", () => {
		render(<ProxyMdm hostedUrl={HOSTED} proxyKey={KEY} />);
		openTab(m.PROXY_MDM_TOOL_CODEX);
		expect(pre(m.PROXY_MDM_CODEX_BUILTIN)).toContain(`openai_base_url = "${HOSTED}/t/${KEY}/openai/v1"`);
		expect(pre(m.PROXY_MDM_CODEX_PROVIDER)).toContain(`base_url = "${HOSTED}/t/${KEY}/openai/v1"`);

		openTab(m.PROXY_MDM_TOOL_ENV);
		const regLabel = m.PROXY_MDM_ENV_REG("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment");
		expect(pre(regLabel)).toContain(`"OPENAI_BASE_URL"="${HOSTED}/t/${KEY}/openai/v1"`);
		expect(pre(m.PROXY_MDM_ENV_INTUNE)).toContain("'Machine'");
		fireEvent.click(screen.getByRole("button", { name: `${m.COPY_SNIPPET}: ${m.PROXY_MDM_ENV_INTUNE}` }));
		expect(copy).toHaveBeenCalledWith(expect.stringContaining(`[Environment]::SetEnvironmentVariable('ANTHROPIC_BASE_URL', '${HOSTED}/t/${KEY}/anthropic', 'Machine')`));

		openTab(m.PROXY_SETUP_OS_LABELS.macos);
		expect(pre(m.PROXY_MDM_ENV_LAUNCH_AGENT("/Library/LaunchAgents/ai.shield360.proxy-env.plist"))).toContain("launchctl setenv ANTHROPIC_BASE_URL");
		openTab(m.PROXY_SETUP_OS_LABELS.linux);
		expect(pre(m.PROXY_MDM_ENV_LINUX("/etc/environment"))).toContain(`ANTHROPIC_BASE_URL="${HOSTED}/t/${KEY}/anthropic"`);
	});
});
