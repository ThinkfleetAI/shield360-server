/**
 * @jest-environment jsdom
 *
 * SHIELD: live connection map — the node detail panel: a client says why it
 * was flagged in one sentence and as chips, shows its traffic and newest
 * requests (masked address from the server) with a trace link, and says what
 * is missing in plain words. The data is mocked (no live database here).
 */
import { render, screen } from "@testing-library/react";
import getMessage from "@/constants/messages";

jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("@/store", () => ({ useRootStore: () => ({ id: "p1", name: "Prod" }) }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: "project" }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/security/live" }));

import LiveDetailSection, { whySentence } from "@/components/(playground)/security/live/live-detail";
import { composeDetail } from "@/lib/security/live/detail";
import { composeLiveMap, NO_LIVE_ACCESS, ZERO_COUNTS, type LiveMapView } from "@/lib/security/live/shared";

const m = getMessage();
const AT = "2026-11-20T12:00:00.000Z";
const view: LiveMapView = composeLiveMap({
	raw: { at: AT, windowMs: 300_000, edge: [{ network: "16.216.88.0/24", country: "US", kind: "tool", instance: "edge-prod", app: "base316", route: "base316-api", counts: { ...ZERO_COUNTS, requests: 6, flagged: 6 } }], rasp: [], agents: [], active: [], killed: [], setup: null },
	filters: { group: "network", app: null, actor: null, threatsOnly: true },
	access: NO_LIVE_ACCESS,
	cachedSeconds: 8,
});
const detail = composeDetail(
	{
		at: AT,
		edgeFacets: [
			{ facet: "all", value: "", requests: 6, blocked: 0, attacks: 0, flagged: 6 },
			{ facet: "path", value: "/wp-admin", requests: 4 },
			{ facet: "path", value: "/.env", requests: 2 },
			{ facet: "kind", value: "tool", requests: 6 },
			{ facet: "rule", value: "waf.matched", requests: 6 },
			{ facet: "wafrule", value: "930120", requests: 6 },
			{ facet: "attack", value: "lfi", requests: 6 },
		],
		edgeRecent: [{ time: "2026-11-20 11:59:00.000", trace_id: "4bf92f3577b34da6a3ce929d0e0e4736", span_id: "s1", method: "GET", path: "/wp-admin", status: 404, answered: "false", findings: ["waf.matched"], attacks: ["lfi"], waf_rules: ["930120"], route: "base316-api", app: "base316", network: "16.216.88.0/24", ip: "16.216.88.7", kind: "tool", country: "US", request_id: "3f2a9c0d1e4b5a6978c0d1e2f3a4b5c6", user_agent: "curl/8.4.0", req_bytes: 0, resp_bytes: 512 }],
		rasp: [],
		appSpans: [{ trace_id: "4bf92f3577b34da6a3ce929d0e0e4736", service: "base316-web", route: "/wp-admin", status: 404, ms: 3 }],
		raspByTrace: true,
	},
	NO_LIVE_ACCESS,
	15
);

beforeEach(() => {
	global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: detail }) }) as Response) as unknown as typeof fetch;
});

describe("live detail panel", () => {
	it("says why a client is flagged, what it requested, and links each request's trace", async () => {
		render(<LiveDetailSection selection={{ type: "node", id: "client:16.216.88.0/24" }} view={view} group="network" kind="client" />);
		const why = whySentence(detail);
		expect(why).toContain("/wp-admin");
		expect(why).toContain("WAF rule 930120");
		expect(why).toContain(m.SLV_D_CLIENT_KIND_REASON.tool);
		expect(await screen.findByText(why)).toBeTruthy();
		expect((global.fetch as jest.Mock).mock.calls[0][0]).toContain("/api/security/live/detail?node=client%3A16.216.88.0%2F24");
		expect(screen.getByText(m.SLV_D_RECENT)).toBeTruthy();
		expect(screen.getByText(m.SLV_D_OPEN_TRACE).closest("a")?.getAttribute("href")).toContain("/security/traces?selected=s1");
		// SHIELD: security event page — an Edge request opens its event's page (details, replay, logs, the client).
		expect(screen.getByText(m.SECDRILL_RECORD_LABELS.event).closest("a")?.getAttribute("href")).toContain("/detections/event/4bf92f3577b34da6a3ce929d0e0e4736?source=waf");
		expect(screen.queryByText(/16\.216\.88\.7/)).toBeNull();
		expect(screen.getByText(m.SLV_D_NEXT_EMPTY_TRACE)).toBeTruthy();
		// Edge's request id opens the app's log lines for that request; the user agent and the app's own span are shown.
		const logs = screen.getByText(m.SLV_D_LOGS_BY_REQUEST).closest("a")?.getAttribute("href") ?? "";
		expect(logs).toContain("/logs?");
		expect(new URLSearchParams(logs.split("?")[1]).get("cf")).toBe("LogAttributes|shield360.edge.request_id|3f2a9c0d1e4b5a6978c0d1e2f3a4b5c6");
		expect(screen.getAllByText("curl/8.4.0").length).toBeGreaterThan(0);
		expect(screen.getByText(m.SLV_D_APP_SPAN("base316-web", 404, 3))).toBeTruthy();
		expect(screen.getByText(m.SLV_D_APP)).toBeTruthy();
		expect(screen.queryByText(/not recorded by Edge/)).toBeNull();
	});

	// SHIELD: live map replay — a paused frame's panel reads that moment only and drills to its raw requests.
	it("scopes the detail to a paused replay frame's exact range", async () => {
		const range = { from: Date.parse("2026-11-20T11:59:00.000Z"), to: Date.parse("2026-11-20T11:59:10.000Z") };
		render(<LiveDetailSection selection={{ type: "node", id: "client:16.216.88.0/24" }} view={view} group="network" kind="client" range={range} />);
		await screen.findByText(whySentence(detail));
		const url = (global.fetch as jest.Mock).mock.calls[0][0] as string;
		const params = new URLSearchParams(url.split("?")[1]);
		expect(params.get("from")).toBe("2026-11-20T11:59:00.000Z");
		expect(params.get("until")).toBe("2026-11-20T11:59:10.000Z");
		const moment = screen.getByText(m.SLV_REPLAY_OPEN_MOMENT).closest("a")?.getAttribute("href") ?? "";
		const q = new URLSearchParams(moment.split("?")[1]);
		expect(moment.startsWith("/security/waf?")).toBe(true);
		expect(q.get("from")).toBe("2026-11-20T11:59:00.000Z");
		expect(q.get("to")).toBe("2026-11-20T11:59:10.000Z");
		expect(q.get("client")).toBe("16.216.88.0/24");
	});
});
