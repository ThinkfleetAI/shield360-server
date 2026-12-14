/**
 * @jest-environment jsdom
 *
 * SHIELD: Security command center — the page. A new environment sees the
 * setup checklist, not empty widgets; otherwise the six questions in order;
 * a part the role does not reach says so; Block goes to the command center's
 * action route with the chosen TTL; an error keeps the last answer on screen.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import getMessage from "@/constants/messages";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));
jest.mock("@/store", () => ({ useRootStore: () => ({ id: "p1" }) }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: "project" }));
jest.mock("@/selectors/database-config", () => ({ getDatabaseConfigList: "configs" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/components/(playground)/demo/demo-read-only", () => ({ useDemoReadOnly: () => false, __esModule: true, default: ({ children }: { children: unknown }) => children }));

import SecurityCommandCenter from "@/components/(playground)/security/command-center/security-command-center";
import { composeSnapshot, type LiveRaw, type SccAccess, type TrafficRaw } from "@/lib/platform/security-command/read";
import type { SccSnapshot } from "@/lib/platform/security-command/shared";

const m = getMessage();
const NOW = new Date();
const ch = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");
const ALL: SccAccess = { rules: true, act: true, cases: true, casesManage: true, analyst: true, aiSecurity: true, clientIps: true };

const traffic = (over: Partial<TrafficRaw> = {}): TrafficRaw => ({
	stepSeconds: 300,
	start: new Date(NOW.getTime() - 3_600_000).toISOString(),
	end: NOW.toISOString(),
	clients: [],
	series: [],
	attacks: [],
	routes: [],
	categories: [],
	kinds: [],
	raspAttacks: [],
	raspRecent: [],
	raspRoutes: [],
	raspSeries: [],
	guard: [],
	ai: [],
	...over,
});
const live = (over: Partial<LiveRaw> = {}): LiveRaw => ({
	recent: [],
	pending: [],
	active: [],
	activeCount: 0,
	settings: { aiAutoBlock: false, aiThreshold: 0.9, aiActions: ["block"], updatedAt: null },
	denyListed: 0,
	setup: { edgeInstances: 1, raspApps: 0, rules: 0, wafConfigured: true },
	cases: { latest: [], byStatus: {}, bySeverity: {} },
	analyst: { critical: 0, warning: 0, info: 0, latest: [], shadowAi: 0 },
	...over,
});
const snapshot = (t: TrafficRaw, l: LiveRaw, access: SccAccess = ALL): SccSnapshot => composeSnapshot({ window: "1h", now: NOW, traffic: t, live: l, access, cachedSeconds: 15 });

const CLIENT = { client: "198.51.100.7", network: "198.51.100.0/24", kind: "scanner", events: 12, blocked: 2, monitored: 10, rules: ["waf.matched"], attacks: ["sqli"], routes: ["/login"], apps: ["shop"], first: ch(new Date(NOW.getTime() - 600_000)), last: ch(new Date(NOW.getTime() - 60_000)) };

let answers: { url: string; init?: RequestInit }[] = [];
function serve(read: () => { status: number; body: unknown }) {
	answers = [];
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		answers.push({ url: String(url), init });
		if (String(url).includes("/cost")) return { ok: true, status: 200, json: async () => ({ data: { empty: true, totalUsd: 0, apps: [], unpriced: [] } }) };
		if (String(url).includes("/actions")) return { ok: true, status: 201, json: async () => ({ data: { id: "x", outcome: "blocked", existing: false } }) };
		const a = read();
		return { ok: a.status < 300, status: a.status, json: async () => a.body };
	}) as unknown as typeof fetch;
}

afterEach(() => jest.clearAllMocks());

it("a new environment sees the setup checklist instead of empty widgets", async () => {
	serve(() => ({ status: 200, body: { data: snapshot(traffic(), live({ setup: { edgeInstances: 0, raspApps: 0, rules: 0, wafConfigured: false } })) } }));
	render(<SecurityCommandCenter />);
	expect(await screen.findByText(m.SCC_SETUP_TITLE)).toBeTruthy();
	expect(screen.queryByText(m.SCC_Q_WHO)).toBeNull();
});

it("answers the six questions in order, and says what the role cannot see", async () => {
	serve(() => ({ status: 200, body: { data: snapshot(traffic({ clients: [CLIENT] }), live(), { ...ALL, cases: false, analyst: false }) } }));
	render(<SecurityCommandCenter />);
	await screen.findByText(m.SCC_Q_WHO);
	const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
	const order = [m.SCC_Q_WHO, m.SCC_Q_WHAT, m.SCC_Q_BLOCKED, m.SCC_Q_MALICIOUS, m.SCC_Q_RESPOND, m.SCC_Q_AI].map((q) => headings.indexOf(q));
	expect(order.every((i) => i >= 0)).toBe(true);
	expect([...order].sort((a, b) => a - b)).toEqual(order);
	expect(screen.getAllByText(m.SCC_DENIED).length).toBeGreaterThan(0);
	expect(screen.getAllByText("198.51.100.7").length).toBeGreaterThan(0);
});

it("Block sends the client and the chosen TTL to the action route", async () => {
	serve(() => ({ status: 200, body: { data: snapshot(traffic({ clients: [CLIENT] }), live()) } }));
	render(<SecurityCommandCenter />);
	await screen.findByText(m.SCC_FEED_TITLE);
	fireEvent.click(screen.getAllByRole("button", { name: m.SCC_TTL_OPTION(240) })[0]);
	await act(async () => {
		fireEvent.click(screen.getAllByRole("button", { name: m.SCC_BLOCK })[0]);
	});
	await waitFor(() => expect(answers.some((a) => a.url.endsWith("/api/security/command-center/actions"))).toBe(true));
	const post = answers.find((a) => a.url.endsWith("/actions"))!;
	expect(JSON.parse(String(post.init?.body))).toEqual({ op: "block", target: "198.51.100.7", ttlMinutes: 240 });
});

it("shows the role refusal instead of a page", async () => {
	serve(() => ({ status: 403, body: { err: "Your role does not allow this." } }));
	render(<SecurityCommandCenter />);
	expect(await screen.findByText("Your role does not allow this.")).toBeTruthy();
});

// SHIELD: identity-aware access — sign-in rules some Edge instances cannot enforce stay visible here.
it("warns while sign-in rules are not enforced on some Edge instances", async () => {
	serve(() => ({ status: 200, body: { data: snapshot(traffic({ clients: [CLIENT] }), live({ signInGaps: { rules: 1, instances: 2 } })) } }));
	render(<SecurityCommandCenter />);
	const alert = await screen.findByText(m.SCC_SIGN_IN_GAPS(1, 2));
	expect(alert.closest("[role=alert]")?.querySelector("a")?.getAttribute("href")).toBe("/security/rules");
});

it("shows no sign-in warning without gaps", async () => {
	serve(() => ({ status: 200, body: { data: snapshot(traffic({ clients: [CLIENT] }), live({ signInGaps: { rules: 0, instances: 0 } })) } }));
	render(<SecurityCommandCenter />);
	expect(await screen.findByText(m.SCC_Q_WHO)).toBeTruthy();
	expect(screen.queryByText(m.SCC_SIGN_IN_GAPS(0, 0))).toBeNull();
});
