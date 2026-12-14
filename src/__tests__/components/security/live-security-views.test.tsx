/**
 * @jest-environment jsdom
 *
 * SHIELD: live security views — the pages. The map says what to install when
 * nothing is connected, draws nodes as keyboard buttons (Enter opens, arrow
 * keys follow connections), puts plain sentences above the map, and pauses.
 * The attack stream merges new events without duplicates and holds them
 * aside while paused. The data is mocked (no live database here).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import getMessage from "@/constants/messages";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/store", () => ({ useRootStore: () => ({ id: "p1", name: "Prod" }) }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: "project" }));
jest.mock("@/selectors/database-config", () => ({ getDatabaseConfigList: "configs" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: mockReplace }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/security/live" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import ConnectionGraph from "@/components/(playground)/security/live/connection-graph";
import LiveConnectionMap from "@/components/(playground)/security/live/live-connection-map";
import { mergeEvents } from "@/components/(playground)/security/live/attack-stream";
import { nodeLabel, edgeLabel } from "@/components/(playground)/security/live/labels";
import { composeLiveMap, ZERO_COUNTS, type LiveMapRaw, type LiveMapView, type StreamEvent } from "@/lib/security/live/shared";
import { composeReplay, replayParam, type ReplayView } from "@/lib/security/live/replay";

const m = getMessage();
const AT = new Date().toISOString();
const ALL = { agents: true, contain: true, act: true, cases: true, clientIps: false };
const raw = (over: Partial<LiveMapRaw> = {}): LiveMapRaw => ({
	at: AT,
	windowMs: 300_000,
	edge: [{ network: "203.0.113.0/24", country: "NL", kind: "scanner", instance: "edge-1", app: "payments-api", route: "/pay", counts: { ...ZERO_COUNTS, requests: 120, attacks: 3 } }],
	rasp: [{ app: "payments-api", route: "/pay", attack: "sql_injection", dest: "", blocked: 312, monitored: 0 }],
	agents: [],
	active: [],
	killed: [],
	setup: { edge: true, rasp: true, gateway: false },
	...over,
});
const view = (r: LiveMapRaw = raw()): LiveMapView => composeLiveMap({ raw: r, filters: { group: "network", app: null, actor: null, threatsOnly: false }, access: ALL, cachedSeconds: 8 });

let answer: LiveMapView;
let replayAnswer: ReplayView | null = null;
let urls: string[] = [];
beforeEach(() => {
	urls = [];
	mockReplace.mockClear();
	window.history.replaceState(null, "", "/security/live");
	global.fetch = jest.fn(async (url: string) => {
		urls.push(String(url));
		const data = String(url).includes("/replay?") ? replayAnswer : answer;
		return { ok: true, status: 200, json: async () => ({ data }) } as Response;
	}) as unknown as typeof fetch;
});

describe("live connection map", () => {
	it("tells an environment with nothing connected what to install", async () => {
		answer = view(raw({ edge: [], rasp: [], setup: { edge: false, rasp: false, gateway: false } }));
		render(<LiveConnectionMap />);
		expect(await screen.findByText(m.SLV_EMPTY_INSTALL)).toBeTruthy();
		expect(screen.getByText(m.SLV_INSTALL_EDGE)).toBeTruthy();
		expect(screen.getByText(m.SLV_INSTALL_RASP)).toBeTruthy();
	});

	it("labels the chart with its measure, window and scope, and says what matters in a sentence", async () => {
		answer = view();
		render(<LiveConnectionMap />);
		expect(await screen.findByText(m.CHART_CAPTION({ measure: m.SLV_MAP_MEASURE, window: m.SLV_PERIOD_5M, scope: "Prod" }))).toBeTruthy();
		expect(await screen.findByText(m.SLV_CALLOUT.rasp_blocked({ count: 312, who: "payments-api", target: "payments-api", attack: m.RASP_ATTACK_LABELS.sql_injection }))).toBeTruthy();
		expect(urls[0]).toBe("/api/security/live/map?group=network");
	});

	it("asks again with the filters the person chose", async () => {
		answer = view();
		render(<LiveConnectionMap />);
		await screen.findByText(m.SLV_THREATS_ONLY);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.SLV_THREATS_ONLY }));
		});
		await waitFor(() => expect(urls).toContain("/api/security/live/map?group=network&threats=1"));
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.SLV_GROUP_OPTIONS.country }));
		});
		await waitFor(() => expect(urls).toContain("/api/security/live/map?group=country&threats=1"));
	});
});

// SHIELD: live map replay — a shared link opens the replay at its frame; a marker jumps to its moment.
describe("live map replay", () => {
	const to = Date.now() - 60_000;
	const from = to - 15 * 60_000;
	const replayed = (): ReplayView => ({
		...composeReplay({
			raw: {
				at: new Date().toISOString(),
				from,
				to,
				bucketMs: 10_000,
				tier: "raw",
				edge: [{ b: 4, network: "203.0.113.0/24", country: "NL", kind: "scanner", instance: "edge-1", app: "payments-api", route: "/pay", counts: { ...ZERO_COUNTS, requests: 40, blocked: 40, flagged: 40 } }],
				rasp: [],
				agents: [],
				events: [{ id: "v3", at: new Date(from + 75_000).toISOString(), kind: "rule_change", subject: "v3", detail: "updated" }],
				setup: { edge: true, rasp: true, gateway: false },
				truncated: { edge: false, rasp: false, agents: false },
			},
			filters: { group: "network", app: null, actor: null, threatsOnly: false },
			access: ALL,
			cachedSeconds: 300,
		}),
		coarsened: null,
	});

	it("opens a shared link at its frame, draws that frame, and jumps to an event's moment", async () => {
		answer = view();
		replayAnswer = replayed();
		window.history.replaceState(null, "", `/security/live?replay=${encodeURIComponent(replayParam({ from, to }))}&t=4`);
		render(<LiveConnectionMap />);
		expect(await screen.findByText(m.SLV_REPLAY_BACK_TO_LIVE)).toBeTruthy();
		const replayUrl = urls.find((u) => u.includes("/api/security/live/replay?"))!;
		expect(new URLSearchParams(replayUrl.split("?")[1]).get("replay")).toBe(replayParam({ from, to }));
		// Frame 5 of 90 (t=4) holds the blocked client.
		expect(await screen.findByText(new RegExp(`^Frame 5 of 90`))).toBeTruthy();
		expect(screen.getAllByText(m.SLV_REPLAY_TOTALS_FRAME(1, 1, 40, 40, 0)).length).toBeGreaterThan(0);
		// The rule change marker jumps to frame 8 (75 s in) and the address follows.
		const marker = screen.getByRole("button", { name: new RegExp(m.SLV_REPLAY_EVENT_KINDS.rule_change) });
		await act(async () => {
			fireEvent.click(marker);
		});
		expect(screen.getByText(new RegExp(`^Frame 8 of 90`))).toBeTruthy();
		await waitFor(() => expect(mockReplace).toHaveBeenLastCalledWith(expect.stringContaining("t=7"), { scroll: false }));
		// Back to live drops the replay from the address.
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.SLV_REPLAY_BACK_TO_LIVE }));
		});
		await waitFor(() => expect(mockReplace).toHaveBeenLastCalledWith("/security/live", { scroll: false }));
	});
});

describe("connection graph", () => {
	it("opens a node with Enter and follows connections with the arrow keys", () => {
		const v = view();
		const onSelect = jest.fn();
		render(<ConnectionGraph nodes={v.nodes} edges={v.edges} selected={null} onSelect={onSelect} labelOf={(n) => nodeLabel(n, 300)} edgeLabel={(e, a, b) => edgeLabel(e, a, b)} ariaLabel="graph" />);
		const client = v.nodes.find((n) => n.kind === "client")!;
		const node = screen.getByRole("button", { name: nodeLabel(client, 300).aria });
		fireEvent.keyDown(node, { key: "Enter" });
		expect(onSelect).toHaveBeenCalledWith({ type: "node", id: client.id });
		node.focus();
		fireEvent.keyDown(node, { key: "ArrowRight" });
		const edgeNode = v.nodes.find((n) => n.kind === "edge")!;
		expect(document.activeElement).toBe(screen.getByRole("button", { name: nodeLabel(edgeNode, 300).aria }));
		fireEvent.keyDown(node, { key: "Escape" });
		expect(onSelect).toHaveBeenLastCalledWith(null);
	});

	it("names every threat in words, not only color", () => {
		const v = view();
		render(<ConnectionGraph nodes={v.nodes} edges={v.edges} selected={null} onSelect={jest.fn()} labelOf={(n) => nodeLabel(n, 300)} edgeLabel={(e, a, b) => edgeLabel(e, a, b)} ariaLabel="graph" />);
		const sink = v.nodes.find((n) => n.kind === "sink")!;
		const label = nodeLabel(sink, 300).aria;
		expect(label).toContain(m.SLV_THREAT_LABELS.blocked);
		expect(screen.getByRole("button", { name: label })).toBeTruthy();
	});
});

describe("attack stream", () => {
	const ev = (id: string, at: string): StreamEvent => ({ id, at, layer: "edge", threat: "attack", actor: "", actorKey: "", app: "", route: "", what: [], count: 1 });
	it("merges new events once, newest first, and keeps at most the bound", () => {
		const a = mergeEvents([], [ev("1", "2026-11-19T12:00:00Z"), ev("2", "2026-11-19T12:00:05Z")]);
		expect(a.map((e) => e.id)).toEqual(["2", "1"]);
		const b = mergeEvents(a, [ev("2", "2026-11-19T12:00:05Z"), ev("3", "2026-11-19T12:00:09Z")]);
		expect(b.map((e) => e.id)).toEqual(["3", "2", "1"]);
		expect(mergeEvents(b, [ev("4", "2026-11-19T12:00:10Z")], 2).map((e) => e.id)).toEqual(["4", "3"]);
		expect(mergeEvents(b, [ev("1", "2026-11-19T12:00:00Z")])).toBe(b);
	});
});
