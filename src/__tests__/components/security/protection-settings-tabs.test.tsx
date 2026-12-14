/**
 * @jest-environment jsdom
 *
 * SHIELD: Protection settings sub-tabs — the RASP, Honeypots and "Defend,
 * defaults and network" sections in tabs: edits survive a tab switch, one
 * sticky bar per section saves (each form's own request, byte for byte what
 * its own Save button sends) or discards, leaving a section or switching the
 * RASP app with unsaved edits asks first, and read-only shows on every tab.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import getMessage from "@/constants/messages";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/components/(playground)/waf-rasp/use-protection", () => ({
	useProtection: () => ({ overview: { instances: [] }, protection: null, loading: false, failed: false, loadProtection: jest.fn(), refresh: jest.fn(), onRouteChanged: jest.fn(), reloadKey: "k" }),
}));
jest.mock("@/components/rbac/feature-access", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock("@/components/(playground)/waf-rasp/setup-checklist", () => ({ RaspSetupChecklist: () => <div data-testid="rasp-setup" />, WafSetupChecklist: () => null }));
jest.mock("@/components/(playground)/waf-rasp/waf-status", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/waf-rasp/ai-app-checks", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/security/crawlers/crawler-settings", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/collector/edge-firewall-settings", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/security/rules/edge-ip-sets", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/security/rules/our-networks", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/response-rules/response-rules", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/collector/edge-honeypots", () => ({ __esModule: true, default: () => <div data-testid="edge-honeypots" /> }));
jest.mock("@/components/(playground)/workspaces/use-workspace-href", () => ({ useWorkspaceHref: () => (h: string) => h }));
// The Edge WAF form (its own tests cover it): here it only reports unsaved edits, as the real one does.
jest.mock("@/components/(playground)/collector/edge-waf-settings", () => ({
	__esModule: true,
	default: ({ onDirtyChange }: { onDirtyChange?: (d: boolean) => void }) => (
		<button type="button" onClick={() => onDirtyChange?.(true)}>
			edit firewall
		</button>
	),
}));
// The RASP forms (their own tests cover them): stand-ins that register like the real ones, with an input whose value shows whether they stayed mounted.
jest.mock("@/components/(playground)/agents/runtime-protection", () => {
	const { useUnsavedForm } = jest.requireActual("@/components/(playground)/security/rules/unsaved-changes");
	const Form = ({ serviceName }: { serviceName: string }) => {
		const [value, setValue] = useState("");
		useUnsavedForm("rasp-app", { label: `app ${serviceName}`, dirty: value !== "", save: jest.fn(), discard: () => setValue("") });
		return <input aria-label="app form" value={value} onChange={(e) => setValue(e.target.value)} />;
	};
	return { RASP_APP_FORM: "rasp-app", RaspSettingsPanel: Form };
});
jest.mock("@/components/(playground)/waf-rasp/rasp-defaults", () => {
	const { useUnsavedForm } = jest.requireActual("@/components/(playground)/security/rules/unsaved-changes");
	return {
		__esModule: true,
		default: function RaspDefaults() {
			const [value, setValue] = useState("");
			useUnsavedForm("rasp-defaults", { label: "defaults", dirty: value !== "", save: jest.fn(), discard: () => setValue("") });
			return <input aria-label="defaults form" value={value} onChange={(e) => setValue(e.target.value)} />;
		},
	};
});
jest.mock("@/components/(playground)/agents/rasp-custom-rules", () => ({ __esModule: true, default: ({ ruleDraft }: { ruleDraft?: { route?: string } }) => <div data-testid="custom-rules">{ruleDraft?.route}</div> }));

const m = getMessage();

const WAF = { defaults: { enabled: null, mode: null, paranoiaLevel: null, inboundThreshold: null }, routes: {}, rulePacks: ["log4shell"], extra: { kept: true } };
const RASP_DEFAULTS = { mode: "monitor", attacks: { ssrf: "off" }, iast: false };
const DEFEND = { settings: { trapAction: "block", trapTtlMinutes: 60, killSwitch: false, containAgents: false, updatedAt: null }, apps: [], events: [], counts: {}, canManage: true };
const CONTROLS = {
	placements: { robots: true, html: true, headers: false, files: true, apiDocs: false, tripwire: false, ports: false, mcp: false },
	epochHours: 24,
	grace: 1,
	excludePaths: ["/checkout", "/health"],
	words: ["acme", "vault"],
	learnWords: true,
	disabledDecoys: [],
	blockTtlMinutes: 60,
	levelTtlMinutes: { "1": null, "2": null, "3": 120, "4": null },
	ports: [],
	routes: {},
};
const VIEW = { canManage: true, canManageThreshold: true, changeControl: { frozen: false }, canReadRasp: true, apps: [], edge: { instances: { active: 1, total: 1 } }, unavailable: [], network: undefined };

let view: Record<string, unknown> = VIEW;
let controlsFail = false;
const puts: { url: string; body: string }[] = [];
const mockApi = jest.fn(async (method: string, url: string, body?: unknown) => {
	if (method !== "GET") {
		puts.push({ url, body: JSON.stringify(body) });
		if (url === "/api/defend/settings") return { ok: true, status: 200, data: { settings: { ...DEFEND.settings, ...(body as object) } } };
		return { ok: true, status: 200, data: { controls: body } };
	}
	if (url === "/api/security/rules") return { ok: true, status: 200, data: view };
	if (url === "/api/defend/settings") return { ok: true, status: 200, data: DEFEND };
	if (url === "/api/edge/settings") return { ok: true, status: 200, data: { waf: WAF } };
	if (url === "/api/app-security/rasp/defaults") return { ok: true, status: 200, data: { data: { defaults: RASP_DEFAULTS } } };
	if (url === "/api/edge/honeypots/controls" && controlsFail) return { ok: false, status: 500, err: "down" };
	if (url === "/api/edge/honeypots/controls") return { ok: true, status: 200, data: { controls: CONTROLS, saved: true, preview: null, collisions: [], realPathsFailed: false, instances: [] } };
	return { ok: false, status: 404, err: "nope" };
});
jest.mock("@/components/(playground)/security/rules/rule-text", () => ({ api: (...a: [string, string, unknown?]) => mockApi(...a) }));

import ProtectionSettings from "@/components/(playground)/security/rules/protection-settings";
import DefendPanel from "@/components/(playground)/security/rules/defend-panel";
import RulesSettings from "@/components/(playground)/security/rules/rules-settings";
import HoneypotControlsCard from "@/components/(playground)/security/rules/honeypot-controls";
import type { RulesView } from "@/lib/security/rules/view";

const confirm = jest.spyOn(window, "confirm");

beforeEach(() => {
	view = VIEW;
	puts.length = 0;
	confirm.mockReset();
	confirm.mockReturnValue(false);
});

const bar = () => screen.queryByRole("region", { name: m.SR_UNSAVED });
const tab = (name: string) => screen.getByRole("tab", { name });
const settings = (props: Partial<Parameters<typeof ProtectionSettings>[0]> = {}) => render(<ProtectionSettings section="layers" app={null} ruleDraft={{}} onSelectApp={jest.fn()} {...props} />);

describe("Defend, defaults and network", () => {
	it("is one tab per form, Defend first, Network read only", async () => {
		settings();
		const tabs = within(screen.getByRole("tablist", { name: m.SR_LAYERS_TABS_LABEL })).getAllByRole("tab");
		expect(tabs.map((t) => t.textContent)).toEqual(Object.values(m.SR_LAYERS_TAB_LABELS));
		expect(tab(m.SR_LAYERS_TAB_LABELS.defend)).toHaveAttribute("aria-selected", "true");
		expect(await screen.findByLabelText(m.DEFEND_TRAP_TTL)).toBeVisible();
		fireEvent.click(tab(m.SR_LAYERS_TAB_LABELS.network));
		expect(screen.getByRole("region", { name: m.SR_SETTINGS_NETWORK })).toBeVisible();
		expect(screen.getByLabelText(m.DEFEND_TRAP_TTL)).not.toBeVisible();
	});

	it("keeps an edit across tab switches, says so in one bar, and saves exactly what the form's Save sent", async () => {
		// What the form's own Save button sends, outside Protection settings.
		await act(async () => render(<DefendPanel canEdit />));
		fireEvent.change(await screen.findByLabelText(m.DEFEND_TRAP_TTL), { target: { value: "90" } });
		await act(async () => fireEvent.click(screen.getByRole("button", { name: m.DEFEND_SAVE })));
		const own = puts.splice(0)[0];
		cleanup();

		settings();
		const ttl = await screen.findByLabelText(m.DEFEND_TRAP_TTL);
		expect(bar()).toBeNull();
		expect(screen.queryByRole("button", { name: m.DEFEND_SAVE })).toBeNull();
		fireEvent.change(ttl, { target: { value: "90" } });
		expect(within(bar()!).getByText(m.SR_UNSAVED_IN(...[m.SR_UNSAVED_FORM_LABELS.defend]))).toBeInTheDocument();
		fireEvent.click(tab(m.SR_LAYERS_TAB_LABELS.waf));
		expect(bar()).not.toBeNull();
		fireEvent.click(tab(m.SR_LAYERS_TAB_LABELS.defend));
		expect(screen.getByLabelText(m.DEFEND_TRAP_TTL)).toHaveValue(90);
		await act(async () => fireEvent.click(within(bar()!).getByRole("button", { name: m.SR_UNSAVED_SAVE })));
		expect(puts).toEqual([own]);
		expect(own).toEqual({ url: "/api/defend/settings", body: JSON.stringify({ trapAction: "block", trapTtlMinutes: 90 }) });
		await waitFor(() => expect(bar()).toBeNull());
	});

	it("saves the Edge WAF and RASP defaults each through its own request, byte for byte as before", async () => {
		const edit = async () => {
			fireEvent.change(await screen.findByLabelText(m.SR_SETTINGS_WAF_MODE), { target: { value: "block" } });
			fireEvent.change(screen.getByLabelText(m.SR_SETTINGS_RASP_MODE), { target: { value: "block" } });
		};
		await act(async () => render(<RulesSettings view={VIEW as unknown as RulesView} app={null} canEdit onSaved={jest.fn()} />));
		await edit();
		const [wafSave, raspSave] = screen.getAllByRole("button", { name: m.SR_SETTINGS_SAVE });
		await act(async () => fireEvent.click(wafSave));
		await act(async () => fireEvent.click(raspSave));
		const own = puts.splice(0);
		cleanup();

		settings({ sectionTabs: { layers: "waf" } });
		await edit();
		expect(within(bar()!).getByText(m.SR_UNSAVED_IN(...[m.SR_UNSAVED_FORM_LABELS.layersWaf, m.SR_UNSAVED_FORM_LABELS.layersRasp]))).toBeInTheDocument();
		await act(async () => fireEvent.click(within(bar()!).getByRole("button", { name: m.SR_UNSAVED_SAVE })));
		expect(puts).toEqual(own);
		expect(own).toEqual([
			{ url: "/api/edge/settings", body: JSON.stringify({ waf: { ...WAF, defaults: { ...WAF.defaults, mode: "block" } } }) },
			{ url: "/api/app-security/rasp/defaults", body: JSON.stringify({ ...RASP_DEFAULTS, mode: "block" }) },
		]);
		await waitFor(() => expect(bar()).toBeNull());
	});

	it("discards every unsaved edit", async () => {
		settings({ sectionTabs: { layers: "rasp" } });
		const mode = await screen.findByLabelText(m.SR_SETTINGS_RASP_MODE);
		fireEvent.change(mode, { target: { value: "block" } });
		fireEvent.click(within(bar()!).getByRole("button", { name: m.SR_UNSAVED_DISCARD }));
		expect(mode).toHaveValue("monitor");
		expect(bar()).toBeNull();
		expect(puts).toEqual([]);
	});

	it("is read only on every tab without permission, with no bar", async () => {
		view = { ...VIEW, canManage: false };
		settings();
		expect(await screen.findByText(m.SR_READ_ONLY)).toBeVisible();
		expect(await screen.findByLabelText(m.DEFEND_TRAP_TTL)).toBeDisabled();
		for (const t of ["waf", "rasp", "network"] as const) {
			fireEvent.click(tab(m.SR_LAYERS_TAB_LABELS[t]));
			expect(screen.getByText(m.SR_READ_ONLY)).toBeVisible();
		}
		fireEvent.click(tab(m.SR_LAYERS_TAB_LABELS.waf));
		expect(await screen.findByLabelText(m.SR_SETTINGS_WAF_MODE)).toBeDisabled();
		expect(bar()).toBeNull();
	});

	it("shows loading, then an error with a retry, on every tab", async () => {
		mockApi.mockResolvedValueOnce({ ok: false, status: 500, err: "boom" } as never);
		settings({ sectionTabs: { layers: "network" } });
		expect(screen.getByRole("status")).toHaveTextContent(m.SR_LOADING);
		expect(await screen.findByText("boom")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.SR_RETRY }));
		expect(await screen.findByRole("region", { name: m.SR_SETTINGS_NETWORK })).toBeVisible();
	});
});

describe("leaving with unsaved edits", () => {
	it("asks before another section opens, and stays when the answer is no", async () => {
		const onSelectSection = jest.fn();
		settings({ onSelectSection });
		fireEvent.click(within(screen.getByRole("navigation", { name: m.SR_SETTINGS_SECTIONS_LABEL })).getByRole("button", { name: m.HPC_TITLE }));
		expect(confirm).not.toHaveBeenCalled();
		expect(onSelectSection).toHaveBeenLastCalledWith("honeypots");
		onSelectSection.mockClear();

		fireEvent.change(await screen.findByLabelText(m.DEFEND_TRAP_TTL), { target: { value: "5" } });
		const menu = screen.getByRole("navigation", { name: m.SR_SETTINGS_SECTIONS_LABEL });
		fireEvent.click(within(menu).getByRole("button", { name: m.HPC_TITLE }));
		expect(confirm).toHaveBeenCalledWith(m.SR_UNSAVED_CONFIRM);
		expect(onSelectSection).not.toHaveBeenCalled();
		// A sub-tab switch keeps the edit, so it asks nothing.
		confirm.mockClear();
		fireEvent.click(tab(m.SR_LAYERS_TAB_LABELS.network));
		expect(confirm).not.toHaveBeenCalled();
		confirm.mockReturnValue(true);
		fireEvent.click(within(menu).getByRole("button", { name: m.HPC_TITLE }));
		expect(onSelectSection).toHaveBeenCalledWith("honeypots");
	});

	it("asks for the Edge WAF form too, which keeps its own bar", () => {
		const onSelectSection = jest.fn();
		settings({ section: "waf", onSelectSection });
		fireEvent.click(screen.getByRole("button", { name: "edit firewall" }));
		expect(bar()).toBeNull();
		fireEvent.click(within(screen.getByRole("navigation", { name: m.SR_SETTINGS_SECTIONS_LABEL })).getByRole("button", { name: m.SR_SETTINGS_SECTION_LABELS.rasp }));
		expect(confirm).toHaveBeenCalledWith(m.SR_UNSAVED_CONFIRM);
		expect(onSelectSection).not.toHaveBeenCalled();
	});

	it("warns when the page is closed or reloaded with unsaved edits", async () => {
		settings();
		const before = () => {
			const e = new Event("beforeunload", { cancelable: true });
			window.dispatchEvent(e);
			return e.defaultPrevented;
		};
		await screen.findByLabelText(m.DEFEND_TRAP_TTL);
		expect(before()).toBe(false);
		fireEvent.change(screen.getByLabelText(m.DEFEND_TRAP_TTL), { target: { value: "5" } });
		expect(before()).toBe(true);
	});
});

describe("Honeypots", () => {
	const honeypots = (props: Partial<Parameters<typeof ProtectionSettings>[0]> = {}) => settings({ section: "honeypots", ...props });

	it("opens on Activity (the Edge report and the test run), then Traps and Settings", async () => {
		honeypots();
		const tabs = within(screen.getByRole("tablist", { name: m.SR_HONEYPOTS_TABS_LABEL })).getAllByRole("tab");
		expect(tabs.map((t) => t.textContent)).toEqual(Object.values(m.SR_HONEYPOTS_TAB_LABELS));
		expect(screen.getByTestId("edge-honeypots")).toBeVisible();
		expect(await screen.findByRole("region", { name: m.HPC_SIMULATE_TITLE })).toBeVisible();
		expect(screen.queryByRole("region", { name: m.HPC_PLACEMENT_TITLE })).toBeNull();
		fireEvent.click(tab(m.SR_HONEYPOTS_TAB_LABELS.traps));
		for (const r of [m.HPC_PLACEMENT_TITLE, m.HPC_PREVIEW_TITLE, m.HPC_WORDS_TITLE]) expect(screen.getByRole("region", { name: r })).toBeVisible();
		expect(screen.getByTestId("edge-honeypots")).not.toBeVisible();
		fireEvent.click(tab(m.SR_HONEYPOTS_TAB_LABELS.settings));
		for (const r of [m.HPC_ROTATION_TITLE, m.HPC_EXCLUDE_TITLE, m.HPC_ESCALATION_TITLE, m.HPC_HOST_TITLE, m.HPC_DEFEND_TITLE]) expect(screen.getByRole("region", { name: r })).toBeVisible();
	});

	it("keeps edits on two tabs and saves them in one request, byte for byte what its own Save sent", async () => {
		const edit = async (go?: (t: "traps" | "settings") => void) => {
			go?.("settings");
			fireEvent.change(await screen.findByLabelText(m.HPC_EPOCH), { target: { value: "12" } });
			go?.("traps");
			fireEvent.click(screen.getByLabelText(new RegExp(m.HPC_PLACEMENTS.headers)));
			go?.("settings");
		};
		await act(async () => render(<HoneypotControlsCard canEdit />));
		await edit();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: m.HPC_SAVE })));
		const own = puts.splice(0);
		cleanup();

		honeypots();
		await edit((t) => fireEvent.click(tab(m.SR_HONEYPOTS_TAB_LABELS[t])));
		expect(screen.getByLabelText(m.HPC_EPOCH)).toHaveValue(12);
		expect(screen.queryByRole("button", { name: m.HPC_SAVE })).toBeNull();
		await act(async () => fireEvent.click(within(bar()!).getByRole("button", { name: m.SR_UNSAVED_SAVE })));
		expect(puts).toEqual(own);
		expect(own).toEqual([{ url: "/api/edge/honeypots/controls", body: JSON.stringify({ ...CONTROLS, placements: { ...CONTROLS.placements, headers: true }, epochHours: 12 }) }]);
	});

	it("is read only on every tab without permission", async () => {
		view = { ...VIEW, canManage: false };
		honeypots({ sectionTabs: { honeypots: "settings" } });
		expect(await screen.findByText(m.HPC_READ_ONLY)).toBeVisible();
		await waitFor(() => expect(screen.getByLabelText(m.HPC_EPOCH)).toBeDisabled());
		fireEvent.click(tab(m.SR_HONEYPOTS_TAB_LABELS.activity));
		expect(screen.getByText(m.HPC_READ_ONLY)).toBeVisible();
	});

	it("says so, with a retry, when the controls cannot be read", async () => {
		controlsFail = true;
		honeypots({ sectionTabs: { honeypots: "traps" } });
		expect(await screen.findByText("down")).toBeInTheDocument();
		controlsFail = false;
		fireEvent.click(screen.getByRole("button", { name: m.HPC_RETRY }));
		expect(await screen.findByRole("region", { name: m.HPC_PLACEMENT_TITLE })).toBeVisible();
	});
});

describe("RASP", () => {
	const rasp = (props: Partial<Parameters<typeof ProtectionSettings>[0]> = {}) => settings({ section: "rasp", app: "shop", ...props });

	it("opens an app's link on App settings, and keeps the app's edits across tabs", () => {
		rasp();
		const tabs = within(screen.getByRole("tablist", { name: m.SR_RASP_TABS_LABEL })).getAllByRole("tab");
		expect(tabs.map((t) => t.textContent)).toEqual(Object.values(m.SR_RASP_TAB_LABELS));
		expect(tab(m.SR_RASP_TAB_LABELS.app)).toHaveAttribute("aria-selected", "true");
		fireEvent.change(screen.getByLabelText("app form"), { target: { value: "x" } });
		fireEvent.click(tab(m.SR_RASP_TAB_LABELS.defaults));
		fireEvent.change(screen.getByLabelText("defaults form"), { target: { value: "y" } });
		expect(within(bar()!).getByText(m.SR_UNSAVED_IN(...["app shop", "defaults"]))).toBeInTheDocument();
		fireEvent.click(tab(m.SR_RASP_TAB_LABELS.overview));
		expect(screen.getByTestId("rasp-setup")).toBeVisible();
		fireEvent.click(tab(m.SR_RASP_TAB_LABELS.app));
		expect(screen.getByLabelText("app form")).toHaveValue("x");
		fireEvent.click(within(bar()!).getByRole("button", { name: m.SR_UNSAVED_DISCARD }));
		expect(screen.getByLabelText("app form")).toHaveValue("");
		expect(bar()).toBeNull();
	});

	it("opens a detection's rule on Custom rules, and nothing on Overview", () => {
		rasp({ ruleDraft: { route: "/cart" } });
		expect(tab(m.SR_RASP_TAB_LABELS.rules)).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("custom-rules")).toHaveTextContent("/cart");
		cleanup();
		rasp({ app: null });
		expect(tab(m.SR_RASP_TAB_LABELS.overview)).toHaveAttribute("aria-selected", "true");
		fireEvent.click(tab(m.SR_RASP_TAB_LABELS.app));
		expect(screen.getByText(m.WAF_RASP_CHOOSE_APP)).toBeVisible();
	});

	it("asks before another app replaces the app's unsaved edits, not for the defaults' edits", () => {
		const onSelectApp = jest.fn();
		rasp({ onSelectApp });
		fireEvent.change(screen.getByLabelText(m.WAF_RASP_OPEN_APP_INPUT), { target: { value: "billing" } });
		fireEvent.click(screen.getByRole("button", { name: m.WAF_RASP_OPEN_APP }));
		expect(confirm).not.toHaveBeenCalled();
		expect(onSelectApp).toHaveBeenLastCalledWith("billing");
		onSelectApp.mockClear();
		fireEvent.change(screen.getByLabelText("app form"), { target: { value: "x" } });
		fireEvent.change(screen.getByLabelText(m.WAF_RASP_OPEN_APP_INPUT), { target: { value: "billing" } });
		fireEvent.click(screen.getByRole("button", { name: m.WAF_RASP_OPEN_APP }));
		expect(confirm).toHaveBeenCalledWith(m.SR_UNSAVED_CONFIRM);
		expect(onSelectApp).not.toHaveBeenCalled();
	});

	it("asks the page for a tab it keeps in the address", () => {
		const onSelectSectionTab = jest.fn();
		rasp({ sectionTabs: { rasp: "defaults" }, onSelectSectionTab });
		expect(tab(m.SR_RASP_TAB_LABELS.defaults)).toHaveAttribute("aria-selected", "true");
		fireEvent.click(tab(m.SR_RASP_TAB_LABELS.rules));
		expect(onSelectSectionTab).toHaveBeenCalledWith("rasp", "rules");
	});
});
