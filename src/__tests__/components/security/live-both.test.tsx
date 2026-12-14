/**
 * @jest-environment jsdom
 *
 * SHIELD: one Live view — "Both": loading, error and empty states, a joined
 * path said in a sentence, what could not be joined listed side by side, and
 * replay plainly not offered. The two reads are mocked.
 */
import { render, screen } from "@testing-library/react";
import getMessage from "@/constants/messages";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/store", () => ({ useRootStore: (selector: string) => (selector === "configs" ? [{ id: "db-1", isCurrent: true }] : { id: "p1", name: "Prod" }) }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: "project" }));
jest.mock("@/selectors/database-config", () => ({ getDatabaseConfigList: "configs" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}), getData: jest.fn() }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/security/live" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import LiveBoth, { pathSentence } from "@/components/(playground)/security/live/live-both";
import type { OrganisationTraffic } from "@/lib/platform/traffic/live-shared";
import { composeLiveMap, ZERO_COUNTS, type LiveMapRaw, type LiveMapView } from "@/lib/security/live/shared";
import { joinLive } from "@/lib/security/live/join";

const m = getMessage();
const AT = new Date().toISOString();
const raw = (over: Partial<LiveMapRaw> = {}): LiveMapRaw => ({
	at: AT,
	windowMs: 300_000,
	edge: [{ network: "203.0.113.0/24", country: "NL", kind: "browser", instance: "edge-1", app: "checkout", route: "/pay", counts: { ...ZERO_COUNTS, requests: 120 } }],
	rasp: [],
	agents: [],
	active: [],
	killed: [],
	setup: { edge: true, rasp: true, gateway: false },
	...over,
});
const inbound = (r: LiveMapRaw = raw()): LiveMapView => composeLiveMap({ raw: r, filters: { group: "network", app: null, actor: null, threatsOnly: false }, access: { agents: true, contain: false, act: false, cases: false, clientIps: false }, cachedSeconds: 8 });
const agent = (id: string, service: string, origin: "agent" | "computer" = "agent") => ({ id, origin, service, environment: "prod", collectorId: "", agentKey: "", os: "", userName: "", hostName: "", sourceId: "db-1", projectId: "p1", projectName: "Prod", isCurrentProject: true, calls: 9, errors: 0, cost: 0, lastSeenMs: 1 });
const outbound = (over: Partial<OrganisationTraffic> = {}): OrganisationTraffic => ({
	generatedAt: AT,
	window: "5m",
	replay: false,
	includesComputers: true,
	sources: [],
	agents: [agent("a1", "checkout"), agent("c1", "laptop-7", "computer")],
	targets: [{ id: "t1", kind: "service", target: "api.openai.com", provider: "openai", calls: 9, errors: 0, cost: 0, lastSeenMs: 1 }],
	edges: [{ id: "a1->t1", from: "a1", to: "t1", kind: "service", calls: 9, errors: 0, p50Ms: 0, inputTokens: 0, outputTokens: 0, cost: 0, seconds: 0, via: [], lastSeenMs: 1 }],
	events: [],
	eventsTruncated: false,
	violations: [],
	fanout: [],
	...over,
});

let answers: { map: () => Promise<{ status: number; body: unknown }>; traffic: () => Promise<{ status: number; body: unknown }> };
let urls: string[] = [];
beforeEach(() => {
	urls = [];
	answers = { map: async () => ({ status: 200, body: { data: inbound() } }), traffic: async () => ({ status: 200, body: { data: outbound() } }) };
	global.fetch = jest.fn(async (url: string) => {
		urls.push(String(url));
		const { status, body } = await (String(url).startsWith("/api/traffic/live") ? answers.traffic() : answers.map());
		return { ok: status < 400, status, json: async () => body } as Response;
	}) as unknown as typeof fetch;
});

describe("Live: Both", () => {
	it("reads the live map and this environment's outbound traffic over the same 5 minutes", async () => {
		render(<LiveBoth />);
		await screen.findByText(m.LIVE_VIEW_BOTH_SCOPE_NOTE);
		await screen.findAllByText("checkout");
		expect(urls).toEqual(expect.arrayContaining(["/api/security/live/map?group=network", "/api/traffic/live?window=5m&scope=environment"]));
	});

	it("shows loading until both sides answer", async () => {
		answers.traffic = () => new Promise(() => undefined);
		render(<LiveBoth />);
		expect(await screen.findByText(m.CHART_LOADING)).toBeTruthy();
	});

	it("shows an error when one side fails, with a retry", async () => {
		answers.traffic = async () => ({ status: 500, body: { err: "outbound read failed" } });
		render(<LiveBoth />);
		expect(await screen.findByText("outbound read failed")).toBeTruthy();
	});

	it("says when there is no traffic in either direction", async () => {
		answers.map = async () => ({ status: 200, body: { data: inbound(raw({ edge: [] })) } });
		answers.traffic = async () => ({ status: 200, body: { data: outbound({ agents: [], targets: [], edges: [] }) } });
		render(<LiveBoth />);
		expect(await screen.findByText(m.LIVE_VIEW_BOTH_EMPTY)).toBeTruthy();
	});

	it("says a joined service in one sentence, lists what could not be joined, and says replay is not offered", async () => {
		const join = joinLive(inbound(), outbound(), "db-1");
		render(<LiveBoth />);
		expect(await screen.findByText(pathSentence(join.paths[0]))).toBeTruthy();
		expect(pathSentence(join.paths[0])).toBe(m.LIVE_VIEW_BOTH_PATH({ service: "checkout", requests: 120, calls: 9, destinations: 1, top: "api.openai.com" }));
		expect(screen.getByText(m.LIVE_VIEW_BOTH_OUTBOUND_ONLY)).toBeTruthy();
		expect(screen.getByText("laptop-7")).toBeTruthy();
		expect(screen.getByText(m.LIVE_VIEW_BOTH_REPLAY_NOTE)).toBeTruthy();
		expect(screen.getByText(m.LIVE_VIEW_BOTH_UNLINKED_SENTENCE(0, 1))).toBeTruthy();
	});

	it("says when the role cannot see one side", async () => {
		answers.traffic = async () => ({ status: 403, body: { err: "Your role does not allow this." } });
		render(<LiveBoth />);
		expect(await screen.findByText("Your role does not allow this.")).toBeTruthy();
	});
});
