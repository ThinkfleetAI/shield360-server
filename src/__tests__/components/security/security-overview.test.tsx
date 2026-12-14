/**
 * @jest-environment jsdom
 *
 * SHIELD: security overview charts — the page. Every chart names its
 * measure, window and scope; a part the role may not see says so instead of
 * showing zero; plain sentences lead; picking a category narrows the chart
 * over time. The data is mocked (no live database here).
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import getMessage from "@/constants/messages";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));
jest.mock("@/store", () => ({ useRootStore: () => ({ id: "p1", name: "Prod" }) }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: "project" }));
jest.mock("@/selectors/database-config", () => ({ getDatabaseConfigList: "configs" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
const push = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import SecurityOverview, { calloutHref, calloutText } from "@/components/(playground)/security/overview/security-overview";
import { composeOverview } from "@/lib/security/overview/read";
import type { SovSnapshot } from "@/lib/security/overview/shared";

const m = getMessage();
const END = new Date();
const at = (min: number) => new Date(END.getTime() - min * 60_000).toISOString();
const snapshot = (agents: boolean): SovSnapshot =>
	composeOverview({
		now: END,
		scc: {
			stepSeconds: 60,
			start: at(60),
			end: END.toISOString(),
			clients: [],
			series: [],
			attacks: [],
			routes: [{ app: "shop", route: "/cart", count: 25, blocked: 20 }],
			categories: [],
			kinds: [],
			raspAttacks: [{ app: "payments-api", attack: "sql_injection", events: 312, blocked: 312, monitored: 0 }],
			raspRecent: [],
			raspRoutes: [],
			raspSeries: [],
			guard: [],
			ai: null,
		},
		traffic: { at: END.toISOString(), edgeSeries: [{ at: at(4), rule: "waf.blocked", decision: "blocked", count: 7 }], raspSeries: [{ at: at(2), attack: "sql_injection", decision: "blocked", count: 312 }], networks: [], countries: [] },
		live: { blocks: [], calls: [], setup: { edge: true, rasp: true, gateway: true } },
		repeat: new Set(),
		access: { agents, rules: true, clientIps: false },
		cachedSeconds: 30,
	});

let answer: SovSnapshot;
beforeEach(() => {
	global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: answer }) }) as Response) as unknown as typeof fetch;
});

describe("security overview page", () => {
	it("labels every chart and leads with a plain sentence", async () => {
		answer = snapshot(true);
		render(<SecurityOverview />);
		expect(await screen.findByText(calloutText(answer.callouts.find((c) => c.kind === "rasp_blocked")!))).toBeTruthy();
		expect(screen.getByText(m.CHART_CAPTION({ measure: m.SOV_ATTACKS_MEASURE, window: m.SOV_PERIOD_1H, scope: "Prod" }))).toBeTruthy();
		expect(screen.getByText(m.CHART_CAPTION({ measure: m.SOV_TTB_MEASURE, window: m.SOV_PERIOD_1H, scope: "Prod" }))).toBeTruthy();
	});

	it("says a chart is unavailable to the role instead of showing zero", async () => {
		answer = snapshot(false);
		render(<SecurityOverview />);
		await screen.findByText(m.SOV_AGENTS_TITLE);
		expect(await screen.findAllByText(m.CHART_UNAVAILABLE)).toHaveLength(1);
	});

	it("narrows the chart over time to a picked category, and opens its events", async () => {
		answer = snapshot(true);
		render(<SecurityOverview />);
		const bar = await screen.findByRole("button", { name: new RegExp(m.RASP_ATTACK_LABELS.sql_injection) });
		await act(async () => {
			fireEvent.click(bar);
		});
		expect(screen.getByText(m.SOV_FILTER_CATEGORY(m.RASP_ATTACK_LABELS.sql_injection))).toBeTruthy();
		expect(screen.getByText(m.SOV_OPEN_EVENTS(m.RASP_ATTACK_LABELS.sql_injection)).getAttribute("href")).toBe("/security/rasp?attack=sql_injection&window=24h");
	});
});

describe("callout links", () => {
	it("opens the events each sentence counts", () => {
		const c = (kind: "rasp_blocked" | "rasp_through" | "edge_blocked" | "edge_through" | "traps" | "agent_denied", subject = "", attack = "") => calloutHref({ id: kind, tone: "attack", kind, count: 1, subject, attack, ratio: 0 });
		expect(c("rasp_through", "shop", "sql_injection")).toBe("/security/rasp?app=shop&attack=sql_injection&decision=monitored");
		expect(c("edge_blocked")).toBe("/security/waf?decision=blocked");
		expect(c("traps")).toBe("/security/waf?category=decoy");
		expect(c("agent_denied", "bot")).toBe("/security/ai-defense#aid-roster");
	});
});
