/**
 * @jest-environment jsdom
 *
 * SHIELD: AI Defense command center — the page. A new environment sees what
 * to install, not empty widgets; otherwise "needs attention" comes first with
 * one next step per item, then each layer's honest status; a panel the role
 * does not reach is not drawn; Approve goes to the gateway's own route; Kill
 * asks once more, then goes to the kill switch route.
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
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/security/ai-defense" }));
// SHIELD: crawler handling — "Who's crawling you" has its own tests (crawling-you.test.tsx).
jest.mock("@/components/(playground)/security/crawlers/crawling-you", () => ({ __esModule: true, default: () => null }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import AiDefenseCommandCenter from "@/components/(playground)/security/ai-defense/ai-defense-command-center";
import { composeAidSnapshot, type AidAccess, type AidLiveRaw, type AidTrafficRaw } from "@/lib/platform/ai-defense/read";
import type { AidSnapshot } from "@/lib/platform/ai-defense/shared";

const m = getMessage();
const NOW = new Date();
const ALL: AidAccess = { traffic: true, agents: true, killSwitch: true, responseRules: true, act: true, approvals: true, decideApprovals: true, decideRasp: true, cases: true, clientIps: false };
const UNAVAILABLE = { clientTypes: "unavailable", traps: "unavailable", rogue: "unavailable", contained: "unavailable" } as const;

const traffic: AidTrafficRaw = { start: new Date(NOW.getTime() - 3_600_000).toISOString(), end: NOW.toISOString(), rules: [{ value: "deception.hit", count: 4 }], kinds: [{ value: "browser", count: 3 }], decisions: [], wafAttacks: [], raspAttacks: [] };
const live = (over: Partial<AidLiveRaw> = {}): AidLiveRaw => ({
	agents: [{ id: "ag_1", name: "billing-bot", lastUsedAt: NOW, profile: { riskTier: "high", killedAt: null, killReason: "", killedByUserId: null, dailySpendUsd: 10 } }],
	agentTotal: 1,
	killed: [],
	killedCount: 0,
	gateway: [],
	decisions: [],
	spend: [],
	protectMode: "enforced",
	approvals: [{ id: "ap_1", agentId: "ag_1", agentName: "billing-bot", tool: "github.merge", createdAt: NOW, expiresAt: new Date(NOW.getTime() + 600_000) }],
	responsePending: [],
	inbound: [],
	operators: [],
	cases: { byStatus: {}, latest: [] },
	setup: { edgeInstances: 1, edge: [{ name: "edge-1", health: "ok", lastHeartbeatAt: NOW }], raspApps: 0, rasp: [] },
	...over,
});
const snapshot = (access: AidAccess = ALL, l: AidLiveRaw = live(), t: AidTrafficRaw = traffic): AidSnapshot => composeAidSnapshot({ now: NOW, traffic: t, live: l, external: UNAVAILABLE, access, cachedSeconds: 15 });

let answer: AidSnapshot;
let calls: { url: string; method: string; body: unknown }[] = [];
beforeEach(() => {
	calls = [];
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
		const body = String(url).startsWith("/api/security/ai-defense") ? { data: answer } : { data: {} };
		return { ok: true, status: 200, json: async () => body } as Response;
	}) as unknown as typeof fetch;
});

// SHIELD: one Security command center — the AI Defense tab's loading, refused, locked and failed states.
describe("AI Defense tab states", () => {
	const reply = (status: number, body: unknown) => {
		global.fetch = jest.fn(async () => ({ ok: status < 400, status, json: async () => body }) as Response) as unknown as typeof fetch;
	};

	it("shows a placeholder while the first read is in flight", () => {
		global.fetch = jest.fn(() => new Promise(() => {})) as unknown as typeof fetch;
		const { container } = render(<AiDefenseCommandCenter />);
		expect(container.querySelector("[aria-busy]")).not.toBeNull();
	});

	it("says the role cannot open it, in its own words when the route gives none", async () => {
		reply(403, {});
		render(<AiDefenseCommandCenter />);
		expect(await screen.findByText(m.AID_DENIED)).toBeTruthy();
	});

	it("says the plan does not include it", async () => {
		reply(402, {});
		render(<AiDefenseCommandCenter />);
		expect(await screen.findByText(m.AID_LOCKED)).toBeTruthy();
	});

	it("says it could not be loaded, with a retry", async () => {
		reply(500, {});
		render(<AiDefenseCommandCenter />);
		expect(await screen.findByRole("alert")).toHaveTextContent(m.AID_LOAD_FAILED);
		expect(screen.getByRole("button", { name: m.AID_RETRY })).toBeTruthy();
	});
});

describe("AI Defense page", () => {
	it("tells a new environment exactly what to install", async () => {
		answer = snapshot(ALL, live({ agents: [], agentTotal: 0, approvals: [], protectMode: null, setup: { edgeInstances: 0, edge: [], raspApps: 0, rasp: [] } }), { ...traffic, rules: [], kinds: [] });
		render(<AiDefenseCommandCenter />);
		expect(await screen.findByText(m.AID_EMPTY_TITLE)).toBeTruthy();
		for (const step of [m.AID_SETUP_EDGE, m.AID_SETUP_RASP, m.AID_SETUP_GATEWAY, m.AID_SETUP_DEFEND]) expect(screen.getByText(step)).toBeTruthy();
		expect(screen.queryByText(m.AID_ATTENTION_TITLE)).toBeNull();
	});

	it("puts what needs attention first, with one next step each, and honest status", async () => {
		answer = snapshot();
		render(<AiDefenseCommandCenter />);
		expect(await screen.findByText(m.AID_ATTENTION_TITLE)).toBeTruthy();
		expect(screen.getByText(m.AID_ATT_DECOYS(4))).toBeTruthy();
		expect(screen.getByText(m.AID_GAP_RASP_MISSING)).toBeTruthy();
		expect(screen.getAllByText(m.AID_STATUS_STATE.not_installed).length).toBeGreaterThan(0);
		expect(screen.getAllByText(m.AID_STATUS_STATE.active).length).toBeGreaterThan(0);
		const headings = screen.getAllByRole("heading").map((h) => h.textContent);
		expect(headings[0]).toBe(m.AID_ATTENTION_TITLE);
	});

	it("does not draw a panel the role does not reach", async () => {
		answer = snapshot({ ...ALL, agents: false, killSwitch: false, approvals: false, decideApprovals: false, cases: false });
		render(<AiDefenseCommandCenter />);
		expect(await screen.findByText(m.AID_ATTACKERS_TITLE)).toBeTruthy();
		expect(screen.queryByText(m.AID_ROSTER_TITLE)).toBeNull();
		expect(screen.queryByText(m.AID_INCIDENTS_TITLE)).toBeNull();
		expect(screen.queryByText("billing-bot")).toBeNull();
	});

	it("shows only Your AI in the agents-only view", async () => {
		answer = snapshot({ traffic: false, agents: true, killSwitch: false, responseRules: false, act: false, approvals: false, decideApprovals: false, decideRasp: false, cases: false, clientIps: false });
		render(<AiDefenseCommandCenter />);
		expect(await screen.findByText(m.AID_SCOPE_AGENTS)).toBeTruthy();
		expect(screen.getByText(m.AID_ROSTER_TITLE)).toBeTruthy();
		expect(screen.getByText("billing-bot")).toBeTruthy();
		expect(screen.queryByText(m.AID_ATTACKERS_TITLE)).toBeNull();
		expect(screen.queryByText(m.AID_STATUS_LAYER.edge)).toBeNull();
		expect(screen.getByText(m.AID_STATUS_LAYER.gateway)).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.AID_KILL })).toBeNull();
	});

	it("approves a gateway call through the gateway's own route", async () => {
		answer = snapshot();
		render(<AiDefenseCommandCenter />);
		const approve = await screen.findByRole("button", { name: m.AID_APPROVE });
		await act(async () => {
			fireEvent.click(approve);
		});
		await waitFor(() => expect(calls.some((c) => c.url === "/api/agent-access/approvals/ap_1" && c.method === "POST")).toBe(true));
		expect(calls.find((c) => c.url === "/api/agent-access/approvals/ap_1")?.body).toEqual({ decision: "approve" });
	});

	it("asks once more before pulling the kill switch", async () => {
		answer = snapshot();
		render(<AiDefenseCommandCenter />);
		const kill = await screen.findByRole("button", { name: m.AID_KILL });
		await act(async () => {
			fireEvent.click(kill);
		});
		expect(calls.some((c) => c.url.endsWith("/kill"))).toBe(false);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.AID_KILL_CONFIRM }));
		});
		await waitFor(() => expect(calls.some((c) => c.url === "/api/agent-authorization/agents/ag_1/kill" && c.method === "POST")).toBe(true));
	});
});
