/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EnterpriseFeatureAccessProvider } from "@/components/enterprise-feature-access-provider";
import EngineeringCommandCenter from "@/components/(playground)/command/engineering/engineering-command-center";
import type { EngCodeSummary, EngLogs, EngNowSummary } from "@/lib/command/engineering/shared";
import * as en from "@/constants/messages/en";

// SHIELD: Engineering command center — the page asks its three summaries for
// the current environment, answers the six questions top to bottom, opens a
// row in the side panel, and shows the setup checklist for a new environment
// and the refusal for a role that cannot open it.

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => "/command" }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) => (
		<a href={href} className={className}>
			{children}
		</a>
	),
}));
jest.mock("recharts", () => {
	const actual = jest.requireActual("recharts");
	return { ...actual, ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div style={{ width: 400, height: 160 }}>{children}</div> };
});
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => ({ ...(h || {}) }) }));
const mockState = { organisation: { current: { id: "org-1" } }, project: { current: { id: "p1" }, currentEnvironment: "production" } };
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector(mockState) }));

const NOW_DATA: EngNowSummary = {
	part: "now",
	window: "1h",
	generatedAt: "2026-11-17T10:00:00.000Z",
	denied: [],
	partial: [],
	setup: { traces: true, logs: null, infrastructure: true, uptime: true, repositories: null },
	health: {
		services: [{ service: "checkout", environment: "production", requests: 1000, perSecond: 0.28, errorRate: 0.08, p95: 400, apdex: 0.9, lastSeen: 1, status: "critical", uptime: { up: 0, down: 1, unknown: 0 }, deploy: { version: "2.4.1", at: 1 } }],
		totals: { services: 1, requests: 1000, perSecond: 0.28, errorRate: 0.08, p95: 420, degraded: 1 },
		deploys: [{ service: "checkout", version: "2.4.1", at: 1_763_373_600_000, requests: 50, errorRate: 0.1 }],
		monitors: [{ id: "m1", name: "Checkout health", service: "checkout", status: "down", downSince: null, lastResponseMs: null, uptime24h: 0.5 }],
	},
	performance: {
		series: [{ at: 1_763_373_600_000, requests: 10, errors: 1, p95: 420 }],
		endpoints: [{ service: "checkout", operation: "POST /pay", requests: 40, errorRate: 0.1, p95: 900, p99: 1500 }],
		hosts: [{ name: "node-a", cpu: 0.5, memory: 0.95, services: ["checkout"], status: "critical" }],
		externalApis: [{ host: "api.stripe.com", kind: "api", provider: "", calls: 30, errorRate: 0.1, p95: 300, services: ["checkout"] }],
	},
	risks: {
		signals: [{ id: "prob-1", kind: "problem", severity: "critical", title: "Checkout errors", service: "checkout", at: null, detail: "3", acknowledged: false, href: "/telemetry/problems/prob-1", actions: ["acknowledge"] }],
		counts: { problems: 1, incidents: 0, alerts: 0, slos: 0, issues: 0, uptime: 1, saturation: 1 },
		canManage: true,
	},
};

const CODE_DATA: EngCodeSummary = {
	part: "code",
	window: "1h",
	generatedAt: "2026-11-17T10:00:00.000Z",
	denied: [],
	partial: [],
	code: { repos: [{ repoKey: "acme/shop", criticalHigh: 3, secretScanning: "off", codeScanning: null, branchProtected: true, codeowners: true, readAt: null, readError: null, status: "critical" }], totals: { repos: 1, criticalHigh: 3, withoutSecretScanning: 1, unread: 0 } },
	cost: { aiByApp: [{ app: "assistant", amount: 4.25 }], externalApis: [], codeFindings: [], currency: "USD" },
};

const LOGS_DATA: EngLogs = {
	window: "1h",
	level: "error",
	service: null,
	generatedAt: "",
	truncated: false,
	items: [{ id: "123", at: "2026-11-17T10:00:00.000Z", service: "checkout", level: "error", levelText: "ERROR", message: "payment failed", traceId: "t1", spanId: "s1" }],
};

type Reply = { status: number; body: unknown };
const routes: Record<"now" | "code" | "logs", () => Reply> = {
	now: () => ({ status: 200, body: { data: NOW_DATA } }),
	code: () => ({ status: 200, body: { data: CODE_DATA } }),
	logs: () => ({ status: 200, body: { data: LOGS_DATA } }),
};
const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
	if (init?.method === "POST") return { ok: true, status: 200, json: async () => ({ data: {} }) };
	const part = url.includes("/logs") ? "logs" : url.includes("part=code") ? "code" : "now";
	const reply = routes[part]();
	return { ok: reply.status < 400, status: reply.status, json: async () => reply.body };
});

const renderPage = () =>
	render(
		<EnterpriseFeatureAccessProvider snapshot={{ accounts: [], selectedAccountId: "", accessByAccountId: {} }}>
			<EngineeringCommandCenter />
		</EnterpriseFeatureAccessProvider>
	);

const asked = () => fetchMock.mock.calls.map(([url]) => url as string);

beforeEach(() => {
	jest.clearAllMocks();
	routes.now = () => ({ status: 200, body: { data: NOW_DATA } });
	routes.code = () => ({ status: 200, body: { data: CODE_DATA } });
	routes.logs = () => ({ status: 200, body: { data: LOGS_DATA } });
	(global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});

describe("Engineering command center", () => {
	it("asks its three summaries for the current environment and answers the six questions in order", async () => {
		renderPage();
		await screen.findByText("POST /pay");
		await screen.findByText("acme/shop");
		await screen.findByText("payment failed");
		expect(asked()).toEqual(expect.arrayContaining(["/api/command/engineering?part=now&window=1h", "/api/command/engineering?part=code&window=1h", "/api/command/engineering/logs?window=1h&level=error"]));
		const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
		const questions = ["health", "logs", "performance", "risks", "code", "cost"].map((s) => en.ENG_CC_QUESTION[s]);
		const order = questions.map((q) => headings.findIndex((h) => h?.includes(q)));
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		expect(order.every((i) => i >= 0)).toBe(true);
		expect(screen.getByRole("grid", { name: en.ENG_CC_TABLE_SERVICES })).toHaveTextContent("checkout");
		expect(screen.getByText("payment failed")).toBeInTheDocument();
		expect(screen.getByText("acme/shop")).toBeInTheDocument();
		expect(screen.getByText("$4.25")).toBeInTheDocument();
		expect(screen.getAllByText(en.ENG_CC_ESTIMATED).length).toBeGreaterThan(0);
	});

	it("links only inside Engineering", async () => {
		const { container } = renderPage();
		await screen.findByText("POST /pay");
		const hrefs = [...container.querySelectorAll("a[href]")].map((a) => a.getAttribute("href")!);
		expect(hrefs.length).toBeGreaterThan(5);
		const { workspaceOfRoute } = await import("@/lib/workspaces/routes");
		for (const href of hrefs) {
			if (href.startsWith("#") || href.startsWith("https://github.com/")) continue;
			expect([href, workspaceOfRoute(href)]).toEqual([href, "engineering"]);
		}
	});

	it("opens a deploy in the side panel with its actions", async () => {
		renderPage();
		const row = await screen.findByRole("button", { name: /2\.4\.1/ });
		fireEvent.click(row);
		const panel = await screen.findByRole("dialog");
		expect(within(panel).getByText(en.ENG_CC_SELECTION_KIND.deploy)).toBeInTheDocument();
		expect(within(panel).getByRole("link", { name: en.ENG_CC_OPEN_RELEASES })).toHaveAttribute("href", "/releases?app=checkout&release=2.4.1");
	});

	it("asks the logs again for warnings when the level changes", async () => {
		renderPage();
		await screen.findByText("payment failed");
		fireEvent.click(screen.getByRole("radio", { name: en.ENG_CC_LOG_LEVEL_FILTER.warning }));
		await waitFor(() => expect(asked()).toContain("/api/command/engineering/logs?window=1h&level=warning"));
	});

	it("asks every summary again for a new time window", async () => {
		renderPage();
		await screen.findByText("POST /pay");
		fireEvent.click(screen.getByRole("radio", { name: en.ENG_CC_WINDOW["6h"] }));
		await waitFor(() => expect(asked()).toEqual(expect.arrayContaining(["/api/command/engineering?part=now&window=6h", "/api/command/engineering?part=code&window=6h"])));
	});

	it("opens a new environment on the Add data checklist", async () => {
		routes.now = () => ({
			status: 200,
			body: {
				data: {
					...NOW_DATA,
					setup: { traces: false, logs: null, infrastructure: false, uptime: false, repositories: null },
					health: { services: [], totals: { services: 0, requests: 0, perSecond: 0, errorRate: 0, p95: null, degraded: 0 }, deploys: [], monitors: [] },
					performance: { series: [], endpoints: [], hosts: [], externalApis: [] },
					risks: { signals: [], counts: { problems: 0, incidents: 0, alerts: 0, slos: 0, issues: 0, uptime: 0, saturation: 0 }, canManage: false },
				},
			},
		});
		routes.code = () => ({ status: 200, body: { data: { ...CODE_DATA, code: { repos: [], totals: { repos: 0, criticalHigh: 0, withoutSecretScanning: 0, unread: 0 } }, cost: null } } });
		routes.logs = () => ({ status: 200, body: { data: { ...LOGS_DATA, items: [] } } });
		renderPage();
		expect(await screen.findByText(en.ENG_CC_SETUP_TITLE)).toBeInTheDocument();
		expect(screen.getByText(en.ENG_CC_SETUP_STEP.traces.title)).toBeInTheDocument();
		expect(screen.queryByText(en.ENG_CC_QUESTION.health)).not.toBeInTheDocument();
	});

	it("shows the refusal and asks nothing more when the role cannot open it", async () => {
		routes.now = () => ({ status: 403, body: { err: "Your role does not allow this." } });
		renderPage();
		expect(await screen.findByText("Your role does not allow this.")).toBeInTheDocument();
		expect(asked().filter((u) => u.includes("part=code") || u.includes("/logs"))).toEqual([]);
	});

	it("shows an error with a retry when the summary fails", async () => {
		routes.now = () => ({ status: 500, body: { err: en.ENG_CC_ERROR_LOAD_FAILED } });
		renderPage();
		expect((await screen.findAllByText(en.ENG_CC_ERROR_LOAD_FAILED)).length).toBeGreaterThan(0);
		expect(screen.getAllByRole("button", { name: en.ENG_CC_RETRY }).length).toBeGreaterThan(0);
	});
});
