/** @jest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import EdgeWafSettingsCard from "@/components/(playground)/collector/edge-waf-settings";
import getMessage from "@/constants/messages";
import { emptyEdgeWaf, emptyRouteSettings, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import { BUNDLED_CATALOG } from "@/lib/security/patch-feed/effective";

// SHIELD: Settings → Edge → Web application firewall: loads, refuses what
// Edge would not apply, and saves the whole settings.
// SHIELD: Edge WAF sub-tabs — one form across the tabs: switching keeps edits,
// a sticky bar saves or discards them, and the PUT body is what the single
// form sent.

const m = getMessage();
const mockFire = jest.fn();
let mockState: { data: unknown; error: unknown; isLoading: boolean } = { data: null, error: null, isLoading: false };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ ...mockState, fireRequest: mockFire }),
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

// SHIELD: virtual patching — the pack list comes with the settings (bundled + CVE protection feed).
const FEED_PACK = { id: "acme-cms-rce", cve: "CVE-2026-12345", title: "Acme CMS template injection", description: "Blocks template expressions in the template parameter." };
const PACKS = [...BUNDLED_CATALOG.edgePacks.map((p) => ({ id: p.id, cve: p.cve })), FEED_PACK];
const loaded = (waf = emptyEdgeWaf(), packs: unknown[] = PACKS) => ({ data: { budget: null, waf, packs }, error: null, isLoading: false });

const openTab = (t: keyof typeof m.EDGE_WAF_TAB_LABELS) => fireEvent.click(screen.getByRole("tab", { name: m.EDGE_WAF_TAB_LABELS[t] }));
const saveBar = () => screen.queryByRole("region", { name: m.EDGE_WAF_UNSAVED });
const putBody = () => {
	const call = mockFire.mock.calls.find((c) => c[0].requestType === "PUT");
	return call ? (call[0].body as string) : undefined;
};
const save = () => fireEvent.click(screen.getByRole("button", { name: m.EDGE_WAF_SAVE_SHORT }));

beforeEach(() => {
	mockFire.mockReset();
	(toast.error as jest.Mock).mockReset();
	mockState = loaded({ ...emptyEdgeWaf(), access: { allow: ["198.51.100.0/24"], deny: [] } });
});

describe("Edge WAF settings card", () => {
	it("shows loading and a retry on a settings tab when the settings cannot be read, and the overview whatever happens", () => {
		mockState = { data: null, error: null, isLoading: true };
		const { rerender } = render(<EdgeWafSettingsCard reloadKey="1" overview={<p>overview here</p>} />);
		expect(screen.getByText("overview here")).toBeTruthy();
		openTab("defaults");
		expect(screen.getByRole("status", { name: m.EDGE_WAF_LOADING })).toBeTruthy();
		mockState = { data: null, error: "boom", isLoading: false };
		rerender(<EdgeWafSettingsCard reloadKey="1" overview={<p>overview here</p>} />);
		expect(screen.getByText("The WAF settings could not be loaded.")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(mockFire).toHaveBeenCalledWith(expect.objectContaining({ requestType: "GET", url: "/api/edge/settings" }));
	});

	it("shows the lists the rules engine owns read-only, the banner once, and saves the rest with the lists as loaded", () => {
		const waf = { ...emptyEdgeWaf(), access: { allow: ["198.51.100.0/24"], deny: ["203.0.113.9"] }, exclusions: [{ route: "web", rules: [942100], pathPrefix: "/forum" }] };
		mockState = loaded(waf);
		render(<EdgeWafSettingsCard reloadKey="1" />);
		openTab("threats");
		const allow = screen.getByLabelText("Allow (never blocked, still reported)") as HTMLTextAreaElement;
		expect(allow.value).toBe("198.51.100.0/24");
		expect(allow.readOnly).toBe(true);
		expect((screen.getByLabelText("Deny (always 403)") as HTMLTextAreaElement).readOnly).toBe(true);
		expect(screen.getAllByText(m.SR_READ_ONLY_EDGE_LISTS, { exact: false })).toHaveLength(1);
		expect(screen.getByRole("link", { name: "Open Rules" }).getAttribute("href")).toBe("/security/rules");

		openTab("routes");
		expect(screen.queryByRole("button", { name: "Add exclusion" })).toBeNull();
		expect(screen.getByText("web · 942100 · /forum · any · any")).toBeTruthy();
		expect(screen.queryByText(m.SR_READ_ONLY_EDGE_LISTS, { exact: false })).toBeNull();
		expect(screen.getByRole("link", { name: m.EDGE_WAF_MANAGED_IN_RULES }).getAttribute("href")).toBe("/security/rules");

		openTab("packs");
		fireEvent.click(screen.getByLabelText(/Log4Shell/));
		openTab("defaults");
		fireEvent.change(screen.getByLabelText("Mode", { selector: "#edge-waf-defaults-mode" }), { target: { value: "block" } });
		save();
		const body = JSON.parse(putBody() as string);
		expect(body.waf).toMatchObject({ defaults: { mode: "block" }, rulePacks: ["log4shell"], access: waf.access, exclusions: waf.exclusions });
	});

	it("saves decoys, the automatic ban, a threat list and a rate limit", () => {
		render(<EdgeWafSettingsCard reloadKey="1" />);
		openTab("bots");
		fireEvent.change(screen.getByLabelText("A client that hits a decoy"), { target: { value: "block" } });
		fireEvent.change(screen.getByLabelText("Decoy paths (added to each instance's)"), { target: { value: "/wp-admin\n/.git" } });
		fireEvent.click(screen.getByLabelText(/Manage the ban here/));
		fireEvent.change(screen.getByLabelText("Banned client"), { target: { value: "block" } });
		openTab("threats");
		fireEvent.click(screen.getByRole("button", { name: "Spamhaus DROP" }));
		expect(screen.queryByRole("button", { name: "Spamhaus DROP" })).toBeNull();
		openTab("defaults");
		fireEvent.change(screen.getByLabelText("Requests a second per IP", { selector: "#edge-waf-defaults-rate" }), { target: { value: "20" } });
		save();
		const body = JSON.parse(putBody() as string);
		expect(body.waf).toMatchObject({
			defaults: { rateLimit: { requestsPerSecond: 20, burst: 0 } },
			deception: { action: "block", paths: ["/wp-admin", "/.git"] },
			reputation: { threshold: 5, windowMinutes: 10, banMinutes: 60, action: "block" },
			feeds: [{ name: "spamhaus-drop", action: "block" }],
		});
	});

	it("refuses a decoy path Edge would not apply, and a list that is not https", () => {
		render(<EdgeWafSettingsCard reloadKey="1" />);
		openTab("threats");
		fireEvent.change(screen.getByLabelText("List name"), { target: { value: "mine" } });
		fireEvent.change(screen.getByLabelText("List URL"), { target: { value: "http://lists.example.com/bad.txt" } });
		fireEvent.click(screen.getByRole("button", { name: "Add list" }));
		expect(toast.error).toHaveBeenCalled();
		expect(screen.getByText("No threat lists.")).toBeTruthy();
		openTab("bots");
		fireEvent.change(screen.getByLabelText("Decoy paths (added to each instance's)"), { target: { value: "/" } });
		save();
		expect(putBody()).toBeUndefined();
	});

	it("says the empty choice is the Edge config file's default, with the option value unchanged", () => {
		render(<EdgeWafSettingsCard reloadKey="1" tab="defaults" />);
		const mode = screen.getByLabelText("Mode", { selector: "#edge-waf-defaults-mode" }) as HTMLSelectElement;
		expect(mode.options[0].textContent).toBe("Default (Edge config file)");
		expect(mode.options[0].value).toBe("");
		expect(screen.queryByText("Instance file")).toBeNull();
	});

	it("says when no rule pack is available", () => {
		mockState = loaded(emptyEdgeWaf(), []);
		render(<EdgeWafSettingsCard reloadKey="1" tab="packs" />);
		expect(screen.getByText(m.EDGE_WAF_PACKS_EMPTY)).toBeTruthy();
	});
});

describe("one form across the tabs", () => {
	it("keeps edits made on one tab when another opens, and saves them all in one PUT", () => {
		render(<EdgeWafSettingsCard reloadKey="1" />);
		openTab("defaults");
		fireEvent.change(screen.getByLabelText("Mode", { selector: "#edge-waf-defaults-mode" }), { target: { value: "block" } });
		openTab("bots");
		fireEvent.change(screen.getByLabelText("Decoy paths (added to each instance's)"), { target: { value: "/wp-admin" } });
		openTab("overview");
		openTab("defaults");
		expect((screen.getByLabelText("Mode", { selector: "#edge-waf-defaults-mode" }) as HTMLSelectElement).value).toBe("block");
		openTab("bots");
		expect((screen.getByLabelText("Decoy paths (added to each instance's)") as HTMLTextAreaElement).value).toBe("/wp-admin");
		save();
		expect(mockFire.mock.calls.filter((c) => c[0].requestType === "PUT")).toHaveLength(1);
		expect(JSON.parse(putBody() as string).waf).toMatchObject({ defaults: { mode: "block" }, deception: { paths: ["/wp-admin"] } });
	});

	it("keeps edits when the caller switches the tab (as ?wafTab= does)", () => {
		const { rerender } = render(<EdgeWafSettingsCard reloadKey="1" tab="defaults" />);
		fireEvent.change(screen.getByLabelText("WAF", { selector: "#edge-waf-defaults-enabled" }), { target: { value: "on" } });
		rerender(<EdgeWafSettingsCard reloadKey="1" tab="routes" />);
		rerender(<EdgeWafSettingsCard reloadKey="1" tab="defaults" />);
		expect((screen.getByLabelText("WAF", { selector: "#edge-waf-defaults-enabled" }) as HTMLSelectElement).value).toBe("on");
	});

	it("asks the caller to change the tab when it keeps it", () => {
		const onSelectTab = jest.fn();
		render(<EdgeWafSettingsCard reloadKey="1" tab="overview" onSelectTab={onSelectTab} />);
		openTab("packs");
		expect(onSelectTab).toHaveBeenCalledWith("packs");
	});
});

describe("the unsaved changes bar", () => {
	it("shows only with unsaved changes, on every tab, and Discard puts back what was loaded", () => {
		const onDirtyChange = jest.fn();
		render(<EdgeWafSettingsCard reloadKey="1" overview={<p>overview here</p>} onDirtyChange={onDirtyChange} />);
		expect(saveBar()).toBeNull();
		openTab("defaults");
		expect(saveBar()).toBeNull();
		fireEvent.change(screen.getByLabelText("Mode", { selector: "#edge-waf-defaults-mode" }), { target: { value: "monitor" } });
		expect(saveBar()).toBeTruthy();
		expect(onDirtyChange).toHaveBeenLastCalledWith(true);
		for (const t of ["overview", "routes", "agents", "packs", "bots", "threats"] as const) {
			openTab(t);
			expect(saveBar()).toBeTruthy();
		}
		fireEvent.click(screen.getByRole("button", { name: m.EDGE_WAF_DISCARD }));
		expect(saveBar()).toBeNull();
		expect(onDirtyChange).toHaveBeenLastCalledWith(false);
		openTab("defaults");
		expect((screen.getByLabelText("Mode", { selector: "#edge-waf-defaults-mode" }) as HTMLSelectElement).value).toBe("");
		expect(putBody()).toBeUndefined();
	});

	it("goes away when an edit is undone by hand", () => {
		render(<EdgeWafSettingsCard reloadKey="1" tab="defaults" />);
		const mode = screen.getByLabelText("Mode", { selector: "#edge-waf-defaults-mode" });
		fireEvent.change(mode, { target: { value: "block" } });
		expect(saveBar()).toBeTruthy();
		fireEvent.change(mode, { target: { value: "" } });
		expect(saveBar()).toBeNull();
	});

	it("is not offered when the settings are read-only, and every control is disabled", () => {
		render(<EdgeWafSettingsCard reloadKey="1" tab="defaults" readOnlyNote={m.EDGE_WAF_READ_ONLY} />);
		expect(screen.getByText(m.EDGE_WAF_READ_ONLY)).toBeTruthy();
		expect((screen.getByLabelText("Mode", { selector: "#edge-waf-defaults-mode" }) as HTMLSelectElement).disabled).toBe(true);
		expect(saveBar()).toBeNull();
		openTab("routes");
		expect(screen.queryByRole("button", { name: m.EDGE_WAF_ADD_ROUTE })).toBeNull();
		openTab("threats");
		expect(screen.queryByRole("button", { name: "Spamhaus DROP" })).toBeNull();
	});
});

// The body the single "Firewall and blocking" form sent before the tabs, copied as it was.
const legacyBody = (waf: EdgeWafSettings, decoys: string[]) =>
	JSON.stringify({
		waf: {
			...waf,
			deception: { ...waf.deception, paths: decoys },
			geo: { ...waf.geo, maxmindAccountId: waf.geo.source === "maxmind" ? waf.geo.maxmindAccountId : null },
		},
	});

describe("the saved payload", () => {
	it("is byte-for-byte what the single form sent for the same edits", () => {
		const start: EdgeWafSettings = {
			...emptyEdgeWaf(),
			routes: { support: { ...emptyRouteSettings(), mode: "monitor" } },
			access: { allow: ["198.51.100.0/24"], deny: ["203.0.113.9"] },
			exclusions: [{ route: "web", rules: [942100], pathPrefix: "/forum" }],
			bots: { verify: null, fakeAction: null, challengePaths: { "*": ["/login"] } },
			geo: { source: "maxmind", maxmindAccountId: "12345", rules: null },
		};
		mockState = loaded(start);
		render(<EdgeWafSettingsCard reloadKey="1" />);
		openTab("defaults");
		fireEvent.change(screen.getByLabelText("Mode", { selector: "#edge-waf-defaults-mode" }), { target: { value: "block" } });
		fireEvent.change(screen.getByLabelText("Requests a second per IP", { selector: "#edge-waf-defaults-rate" }), { target: { value: "20" } });
		openTab("agents");
		fireEvent.change(screen.getByLabelText("LLM tripwire", { selector: "#edge-waf-defaults-agents-tripwire" }), { target: { value: "on" } });
		openTab("routes");
		fireEvent.change(screen.getByLabelText("Mode", { selector: "#edge-waf-route-support-mode" }), { target: { value: "block" } });
		openTab("packs");
		fireEvent.click(screen.getByLabelText(/Log4Shell/));
		openTab("bots");
		fireEvent.change(screen.getByLabelText("Decoy paths (added to each instance's)"), { target: { value: "/wp-admin, /.git" } });
		fireEvent.change(screen.getByLabelText(m.EDGE_BOTS_VERIFY), { target: { value: "on" } });
		openTab("threats");
		fireEvent.click(screen.getByRole("button", { name: "Spamhaus DROP" }));
		save();

		const expected: EdgeWafSettings = {
			...start,
			defaults: { ...start.defaults, mode: "block", rateLimit: { requestsPerSecond: 20, burst: 0 }, aiAgents: { tripwire: true, deter: null, retryAfterSeconds: null, behaviorBlock: null } },
			routes: { support: { ...start.routes.support, mode: "block" } },
			rulePacks: ["log4shell"],
			bots: { ...start.bots, verify: true },
		};
		const body = putBody() as string;
		const sentFeeds = JSON.parse(body).waf.feeds;
		expect(body).toBe(legacyBody({ ...expected, feeds: sentFeeds }, ["/wp-admin", "/.git"]));
		expect(sentFeeds).toEqual([expect.objectContaining({ name: "spamhaus-drop" })]);
	});
});

describe("AI app prompts on a route", () => {
	it("shows the checks on a named route, refuses a bad field and saves the settings", () => {
		mockState = loaded({ ...emptyEdgeWaf(), routes: { support: { enabled: null, mode: null, paranoiaLevel: null, inboundThreshold: null, rateLimit: null, aiApp: null, aiAgents: null, securityCookie: null } } });
		render(<EdgeWafSettingsCard reloadKey="1" tab="routes" />);
		expect(screen.getAllByText("AI app prompts")).toHaveLength(1);
		fireEvent.change(screen.getByLabelText("Check prompts"), { target: { value: "on" } });
		const fields = screen.getByLabelText("Where the prompt is in the request");
		fireEvent.change(fields, { target: { value: "messages[0]" } });
		expect(screen.getByText("Not a field path: messages[0]")).toBeTruthy();
		fireEvent.change(fields, { target: { value: "message, messages.*.content" } });
		save();
		const saved = JSON.parse(putBody() as string);
		expect(saved.waf.routes.support.aiApp).toEqual(expect.objectContaining({ enabled: true, promptFields: ["message", "messages.*.content"] }));
	});

	it("offers the packs the settings answer lists, a feed pack by its own title", () => {
		render(<EdgeWafSettingsCard reloadKey="1" tab="packs" />);
		expect(screen.getByText(FEED_PACK.title)).toBeTruthy();
		expect(screen.getByText(FEED_PACK.description)).toBeTruthy();
		expect(screen.getByText("CVE-2021-44228")).toBeTruthy();
	});
});

// SHIELD: AI attack agents — the LLM tripwire and deter, for every route and per route.
describe("AI attack agents", () => {
	it("saves the tripwire and deter, and refuses a Retry-After Edge would not apply", () => {
		render(<EdgeWafSettingsCard reloadKey="1" tab="agents" />);
		fireEvent.change(screen.getByLabelText("LLM tripwire", { selector: "#edge-waf-defaults-agents-tripwire" }), { target: { value: "on" } });
		fireEvent.change(screen.getByLabelText("Deter instead of block", { selector: "#edge-waf-defaults-agents-deter" }), { target: { value: "on" } });
		const retry = screen.getByLabelText("Retry-After (seconds)", { selector: "#edge-waf-defaults-agents-retry" });
		fireEvent.change(retry, { target: { value: "5" } });
		expect(screen.getAllByText("Retry-After must be a whole number of seconds from 60 to 86400.").length).toBeGreaterThan(0);
		save();
		expect(putBody()).toBeUndefined();
		expect(toast.error).toHaveBeenCalledWith("Retry-After must be a whole number of seconds from 60 to 86400.");
		fireEvent.change(retry, { target: { value: "600" } });
		save();
		expect(JSON.parse(putBody() as string).waf.defaults.aiAgents).toEqual({ tripwire: true, deter: true, retryAfterSeconds: 600, behaviorBlock: null });
	});
});

// SHIELD: visitor identity — the security session cookie, for every route and per route.
describe("Security session cookie", () => {
	it("explains it needs no consent and saves the switch", () => {
		render(<EdgeWafSettingsCard reloadKey="1" tab="defaults" />);
		const select = screen.getByLabelText("Security session cookie", { selector: "#edge-waf-defaults-security-cookie" });
		expect(screen.getByText(/fraud and security only, so it needs no consent/)).toBeTruthy();
		fireEvent.change(select, { target: { value: "on" } });
		save();
		expect(JSON.parse(putBody() as string).waf.defaults.securityCookie).toBe(true);
	});
});

// SHIELD: per-route exemptions — report only or off for one route.
describe("Automatic actions on a route", () => {
	it("saves the modes it is given and nothing else", () => {
		render(<EdgeWafSettingsCard reloadKey="1" tab="defaults" />);
		fireEvent.change(screen.getByLabelText("Decoy hits", { selector: "#edge-waf-defaults-exempt-decoys" }), { target: { value: "monitor" } });
		fireEvent.change(screen.getByLabelText("Automatic IP bans", { selector: "#edge-waf-defaults-exempt-ipBan" }), { target: { value: "off" } });
		save();
		expect(JSON.parse(putBody() as string).waf.defaults.exemptions).toEqual({ decoys: "monitor", ipBan: "off", honeypots: null, reputation: null });
	});
});

// SHIELD: trusted device keys — a route's device mode and the paths Required covers.
describe("Trusted devices", () => {
	it("shows the paths only for Required and saves both", () => {
		render(<EdgeWafSettingsCard reloadKey="1" tab="defaults" />);
		const select = screen.getByLabelText("Trusted devices", { selector: "#edge-waf-defaults-devices" });
		expect(screen.queryByLabelText("Paths that require a device")).toBeNull();
		fireEvent.change(select, { target: { value: "required" } });
		const paths = screen.getByLabelText("Paths that require a device");
		fireEvent.change(paths, { target: { value: "/display, /board" } });
		fireEvent.blur(paths);
		save();
		const body = JSON.parse(putBody() as string);
		expect(body.waf.defaults.devices).toBe("required");
		expect(body.waf.defaults.devicePaths).toEqual(["/display", "/board"]);
	});
});
