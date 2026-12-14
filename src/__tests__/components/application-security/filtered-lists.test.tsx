/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as m from "@/constants/messages/en";
import AllDetections from "@/components/(playground)/detections/all-detections";
import RaspVulnerabilities from "@/components/(playground)/compliance/rasp-vulnerabilities";
import CodeFindings from "@/components/(playground)/security/code/code-findings";
import AppContain from "@/components/(playground)/application-security/app-contain";
import AppProtection from "@/components/(playground)/application-security/app-protection";
import type { ApplicationSecurityApp } from "@/lib/application-security/shared";

// SHIELD: Application security — the existing lists, filtered to one app, ask
// the server for that app and offer no other; a detection's panel carries the
// existing block controls; the Protection tab only reads, and every change is
// made on /waf-rasp.

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }), usePathname: () => "/application-security/shop" }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("@/components/(playground)/filter", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/agents/runtime-protection", () => ({ __esModule: true, RaspActivity: ({ serviceName }: { serviceName: string }) => <div data-testid="runtime-activity">{serviceName}</div>, default: () => <div data-testid="runtime-settings" /> }));
jest.mock("@/components/(playground)/agent-authorization/kill-switch", () => ({ __esModule: true, default: ({ agent }: { agent: { id: string } }) => <div data-testid="kill-switch">{agent.id}</div> }));
const mockBlock = jest.fn();
jest.mock("@/components/(playground)/detections/edge-block-button", () => ({
	__esModule: true,
	EDGE_FIREWALL_HREF: "/settings/collection?tab=edge",
	default: ({ address }: { address: string }) => {
		mockBlock(address);
		return <div data-testid="edge-block">{address}</div>;
	},
}));
jest.mock("@/components/(playground)/detections/edge-rule-actions", () => ({
	__esModule: true,
	default: () => <div data-testid="edge-rules" />,
	AttackBlockButton: ({ app, attack }: { app: string; attack: string }) => <div data-testid="attack-block">{`${app}/${attack}`}</div>,
	RouteBlockButton: ({ route }: { route: string }) => <div data-testid="route-block">{route}</div>,
}));
const mockState = {
	project: { current: { id: "p1" } },
	databaseConfig: { list: [{ id: "cfg", isCurrent: true }], ping: { status: "success" } },
	filter: { details: { timeLimit: {} } },
};
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector(mockState) }));
jest.mock("@/selectors/database-config", () => ({ getDatabaseConfigList: (s: typeof mockState) => s.databaseConfig.list, getPingStatus: () => "success" }));
jest.mock("@/selectors/filter", () => ({ getFilterDetails: (s: typeof mockState) => s.filter.details }));

const urls: string[] = [];
let routes: Record<string, unknown>;
beforeEach(() => {
	urls.length = 0;
	mockBlock.mockReset();
	routes = {};
	global.fetch = jest.fn(async (url: string) => {
		urls.push(url);
		const key = Object.keys(routes).find((prefix) => url.startsWith(prefix));
		return { ok: Boolean(key), status: key ? 200 : 404, json: async () => ({ data: key ? routes[key] : undefined }) } as Response;
	}) as unknown as typeof fetch;
});

const vuln = (apps: string[]) => ({ fingerprint: "f1", rule: "sqli", method: "GET", route: "/a", inputKey: "query.id", sink: "sql", location: "", count: 1, apps, environments: [], status: "open", seenSinceFixed: false, firstSeen: "", lastSeen: "" });

describe("Vulnerabilities for one app", () => {
	it("asks the server for the app and offers no app filter", async () => {
		routes["/api/app-security/rasp/vulnerabilities"] = { vulnerabilities: [vuln(["shop"])], unavailable: false, canManage: true };
		render(<RaspVulnerabilities app="shop" />);
		await screen.findByLabelText(m.RASP_VULN_FILTER_STATUS);
		expect(new URL(urls[0], "http://x").searchParams.get("app")).toBe("shop");
		expect(screen.queryByLabelText(m.RASP_VULN_FILTER_APP)).toBeNull();
		expect(screen.getByLabelText(m.RASP_VULN_FILTER_STATUS)).toBeTruthy();
	});

	it("is unchanged without one", async () => {
		routes["/api/app-security/rasp/vulnerabilities"] = { vulnerabilities: [vuln(["shop"])], unavailable: false, canManage: true };
		render(<RaspVulnerabilities />);
		await screen.findByLabelText(m.RASP_VULN_FILTER_STATUS);
		expect(new URL(urls[0], "http://x").searchParams.has("app")).toBe(false);
		expect(screen.getByLabelText(m.RASP_VULN_FILTER_APP)).toBeTruthy();
	});
});

describe("Code findings for one app", () => {
	it("asks the server for the app and offers no app filter", async () => {
		routes["/api/code-security/findings"] = { findings: [], truncated: false, apps: ["shop", "other"], targetTypes: [], exposure: {}, exposureUnavailable: [], canManage: true, scans: 1 };
		render(<CodeFindings scan={null} onClearScan={() => undefined} preset={{ app: "shop" }} lockApp />);
		await screen.findByLabelText(m.CODE_SECURITY_FILTER_STATUS);
		expect(new URL(urls[0], "http://x").searchParams.get("app")).toBe("shop");
		expect(screen.queryByLabelText(m.CODE_SECURITY_FILTER_APP)).toBeNull();
	});
});

describe("A detection's panel", () => {
	const empty = { "/api/analyst/findings": { items: [], canManage: false }, "/api/telemetry/behavior/findings": { findings: [], canManage: false }, "/api/compliance/violations": { rows: [] }, "/api/app-security/rasp/vulnerabilities": { vulnerabilities: [], canManage: false }, "/api/openshell/decisions": { rows: [] }, "/api/app-security/runtime-events?source=tetragon": { rows: [] } };
	const waf = { time: new Date().toISOString(), spanId: "s1", traceId: "", decision: "monitored", attacks: [], ruleIds: [], route: "shop", app: "shop", method: "GET", mode: "monitor", clientIp: "203.0.113.9", clientNetwork: "" };
	const attack = { key: "k1", app: "shop", attack: "sqli", rule: "r1", route: "/a", source: "app", canBlock: true, decision: null, stillReported: false, events: 1, methods: ["GET"], firstSeen: "", lastSeen: new Date().toISOString(), example: { sink: "", inputKey: "" } };
	const openRow = async (name: RegExp) => {
		fireEvent.click(await screen.findByRole("button", { name }));
		return screen.findByTestId("detection-panel");
	};

	it("offers blocking the client and the rule actions on a web firewall event", async () => {
		routes = { ...empty, "/api/app-security/rasp/queue": { items: [], canManage: false }, "/api/app-security/runtime-events?source=waf": { rows: [waf] } };
		render(<AllDetections app="shop" />);
		fireEvent.click(await screen.findByRole("button", { name: new RegExp(m.DETECTIONS_STATUS_VIEW_LABELS.all) }));
		const panel = await openRow(/shop/);
		expect(within(panel).getByTestId("edge-block").textContent).toBe("203.0.113.9");
		expect(within(panel).getByTestId("edge-rules")).toBeTruthy();
	});

	it("offers blocking the attack type to someone who may decide", async () => {
		routes = { ...empty, "/api/app-security/rasp/queue": { items: [attack], canManage: true }, "/api/app-security/runtime-events?source=waf": { rows: [] } };
		render(<AllDetections app="shop" />);
		const panel = await openRow(/\/a/);
		expect(within(panel).getByTestId("attack-block").textContent).toBe("shop/sqli");
	});

	it("does not offer it to someone who may not", async () => {
		routes = { ...empty, "/api/app-security/rasp/queue": { items: [attack], canManage: false }, "/api/app-security/runtime-events?source=waf": { rows: [] } };
		render(<AllDetections app="shop" />);
		const panel = await openRow(/\/a/);
		expect(within(panel).queryByTestId("detection-response")).toBeNull();
	});

	it("keeps other apps' detections out", async () => {
		routes = { ...empty, "/api/app-security/rasp/queue": { items: [{ ...attack, app: "other" }], canManage: true }, "/api/app-security/runtime-events?source=waf": { rows: [] } };
		render(<AllDetections app="shop" />);
		await waitFor(() => expect(screen.getByText(m.DETECTIONS_EMPTY)).toBeTruthy());
	});
});

describe("The Protection tab", () => {
	const route = (name: string, mode: "block" | "monitor" | "off" | null, over = {}) => ({ route: name, mode, configured: mode, reported: null, reporting: true, lastSeen: null, ...over });
	const app = (over: Partial<ApplicationSecurityApp> = {}): ApplicationSecurityApp => ({ app: "team/shop", agentKey: null, runtime: { status: "blocking", lastSeen: new Date().toISOString() }, guard: null, waf: { status: "block", routes: [route("a", "block")] }, vulnerabilities: null, code: null, agent: null, ...over });

	it("changes nothing: one link to WAF & RASP for this app, and no controls", () => {
		const { container } = render(<AppProtection app={app({ waf: { status: "mixed", routes: [route("a", "monitor"), route("b", "block")] } })} restricted={[]} />);
		expect(screen.getByRole("link", { name: m.APPSEC_MANAGE }).getAttribute("href")).toBe("/waf-rasp?app=team%2Fshop");
		expect(screen.queryByTestId("route-block")).toBeNull();
		expect(screen.queryByTestId("runtime-settings")).toBeNull();
		expect(screen.queryByTestId("kill-switch")).toBeNull();
		expect(container.querySelectorAll("button, select, input, [role=switch]")).toHaveLength(0);
		expect(screen.getByTestId("runtime-activity").textContent).toBe("team/shop");
	});

	it("says Edge is not reporting, whatever mode is set", () => {
		render(<AppProtection app={app({ waf: { status: "not_reporting", routes: [route("a", "block", { reporting: false })] } })} restricted={[]} />);
		expect(screen.getByText(m.APPSEC_WAF_SILENT)).toBeTruthy();
		const row = screen.getByTestId("application-security-route");
		expect(within(row).getAllByText(m.APPSEC_WAF_LABELS.not_reporting).length).toBeGreaterThan(0);
		expect(within(row).queryAllByText(m.APPSEC_WAF_LABELS.block)).toHaveLength(1); // the console's setting, labeled as such
		expect(within(row).getByText(m.APPSEC_WAF_REPORTING_NONE)).toBeTruthy();
	});

	it("says the app is not reporting rather than implying runtime protection is on", () => {
		render(<AppProtection app={app({ runtime: { status: "not_reporting", lastSeen: null } })} restricted={[]} />);
		expect(screen.getByText(m.APPSEC_RUNTIME_SILENT)).toBeTruthy();
		expect(screen.getByText(m.APPSEC_RUNTIME_LAST_NONE)).toBeTruthy();
	});

	it("shows the effective mode beside a reporting route", () => {
		render(<AppProtection app={app({ waf: { status: "monitor", routes: [{ ...route("a", "monitor"), configured: "block", reported: "monitor" }] } })} restricted={[]} />);
		expect(screen.getByText(m.APPSEC_WAF_DRIFT)).toBeTruthy();
		expect(screen.queryByText(m.APPSEC_WAF_SILENT)).toBeNull();
	});

	it("says when no Edge route serves the app", () => {
		render(<AppProtection app={app({ waf: { status: "none", routes: [] } })} restricted={[]} />);
		expect(screen.getByText(m.APPSEC_WAF_NONE)).toBeTruthy();
	});

	it("says a part is hidden rather than showing a mode", () => {
		render(<AppProtection app={app({ waf: null, runtime: null })} restricted={["waf", "runtime"]} />);
		expect(screen.getAllByText(m.APPSEC_NOT_VISIBLE)).toHaveLength(2);
	});
});

describe("Contain, on the overview", () => {
	const app = (agent: ApplicationSecurityApp["agent"]): ApplicationSecurityApp => ({ app: "shop", agentKey: null, runtime: null, guard: null, waf: null, vulnerabilities: null, code: null, agent });

	it("offers the kill switch only for a linked agent and someone who may pull it", () => {
		const agent = { id: "agent-1", name: "Shop agent", profile: null };
		const { rerender } = render(<AppContain app={app(agent)} canContain onChanged={() => undefined} />);
		expect(screen.getByTestId("kill-switch").textContent).toBe("agent-1");
		rerender(<AppContain app={app(agent)} canContain={false} onChanged={() => undefined} />);
		expect(screen.queryByTestId("kill-switch")).toBeNull();
		rerender(<AppContain app={app(null)} canContain onChanged={() => undefined} />);
		expect(screen.getByText(m.APPSEC_CONTAIN_NONE)).toBeTruthy();
	});
});
