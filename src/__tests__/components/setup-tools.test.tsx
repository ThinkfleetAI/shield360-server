/** @jest-environment jsdom */
import { act, render, screen, within } from "@testing-library/react";
import SetupTools, { guessOs } from "@/components/(playground)/setup/setup-tools";
import * as en from "@/constants/messages/en";

// SHIELD: the Setup page's Shield360 tools tab.

jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
		<a href={href} {...rest}>
			{children}
		</a>
	),
}));
jest.mock("@/components/common/code-block", () => ({ __esModule: true, default: ({ code }: { code: string }) => <pre data-testid="snippet">{code}</pre> }));

const targets = [
	{ os: "darwin", arch: "arm64", file: "shield360-darwin-arm64", label: "macOS (Apple silicon)", url: "/api/cli/download/shield360-darwin-arm64", version: "1.4.0", size: 33_660_322 },
	{ os: "linux", arch: "amd64", file: "shield360-linux-amd64", label: "Linux (x86-64)", url: "/api/cli/download/shield360-linux-amd64", version: "1.4.0", size: 30_000_000 },
];

function serve(replies: Record<string, { status?: number; body: unknown }>) {
	global.fetch = jest.fn(async (url: string) => {
		const r = replies[url] ?? { status: 404, body: {} };
		return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.body } as Response;
	}) as unknown as typeof fetch;
}

// jsdom's user agent names the host OS ("... (linux) ... jsdom" on CI), which
// would put only that OS's downloads on screen. Pin a Mac browser so the test
// reads the same everywhere.
const MAC_SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
let userAgent: jest.SpyInstance;
beforeEach(() => {
	userAgent = jest.spyOn(window.navigator, "userAgent", "get").mockReturnValue(MAC_SAFARI);
});
afterEach(() => userAgent.mockRestore());

it("guesses the visitor's platform", () => {
	expect(guessOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("darwin");
	expect(guessOs("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
	expect(guessOs("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
	expect(guessOs("curl/8")).toBeNull();
});

it("lists the CLI, collector, browser and editor extensions with what this server serves", async () => {
	serve({
		"/api/cli/targets": { body: targets },
		"/api/extension/info": { body: { available: true, storeUrl: null, version: "0.2.0" } },
		"/api/ide/info": { body: { available: true, version: "0.1.0", size: 1_100_000, download: "/api/ide/download/shield360-ide.vsix" } },
	});
	await act(async () => {
		render(<SetupTools />);
	});
	const cli = screen.getByTestId("setup-tool-cli");
	expect(within(cli).getByText(en.SETUP_TOOLS_AVAILABLE("1.4.0"))).toBeTruthy();
	expect(within(cli).getAllByTestId("snippet")[0].textContent).toContain("/api/cli/install-cli.sh | sh");
	expect(within(cli).getByText("macOS (Apple silicon)").closest("a")!.getAttribute("href")).toBe("/api/cli/download/shield360-darwin-arm64");

	const collector = screen.getByTestId("setup-tool-collector");
	expect(within(collector).getByTestId("snippet").textContent).toContain("/api/cli/install.sh | SHIELD360_INSTALL_KEY=<your install key> sh");

	const extension = screen.getByTestId("setup-tool-extension");
	expect(within(extension).getByText(en.SETUP_TOOLS_MANAGED_ONLY)).toBeTruthy();
	expect(within(extension).queryByText(en.SETUP_TOOLS_EXTENSION_STORE)).toBeNull();
	expect(within(extension).getByText(en.SETUP_TOOLS_EXTENSION_MANAGE).closest("a")!.getAttribute("href")).toBe("/settings/collection?tab=browser");

	const ide = screen.getByTestId("setup-tool-ide");
	expect(within(ide).getByText(en.SETUP_TOOLS_IDE_DOWNLOAD).closest("a")!.getAttribute("href")).toBe("/api/ide/download/shield360-ide.vsix");
	expect(within(ide).getByTestId("snippet").textContent).toContain("code --install-extension shield360-ide.vsix");
});

it("offers the store listing when there is one, and says what this server lacks", async () => {
	serve({
		"/api/cli/targets": { body: [] },
		"/api/extension/info": { body: { available: true, storeUrl: "https://chromewebstore.google.com/detail/abc", version: "0.2.0" } },
		"/api/ide/info": { body: { available: false, version: null, size: null, download: null } },
	});
	await act(async () => {
		render(<SetupTools />);
	});
	expect(within(screen.getByTestId("setup-tool-extension")).getByText(en.SETUP_TOOLS_EXTENSION_STORE).closest("a")!.getAttribute("href")).toBe(
		"https://chromewebstore.google.com/detail/abc"
	);
	expect(within(screen.getByTestId("setup-tool-cli")).getByText(en.SETUP_TOOLS_NOT_SERVED)).toBeTruthy();
	const ide = screen.getByTestId("setup-tool-ide");
	expect(within(ide).getByText(en.SETUP_TOOLS_NOT_SERVED)).toBeTruthy();
	expect(within(ide).queryByText(en.SETUP_TOOLS_IDE_DOWNLOAD)).toBeNull();
});
