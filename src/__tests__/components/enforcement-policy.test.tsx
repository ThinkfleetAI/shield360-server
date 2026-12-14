/**
 * @jest-environment jsdom
 *
 * SHIELD: central policy — the enforcement tabs on Compliance → Policies:
 * switching between the organisation default and the environment's
 * overrides, the kind × channel table (mask unavailable for coding agents,
 * inherited values, overrides and reset), the live preview, what each
 * setting applies to, read-only and failed states, and the Settings summary.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("sonner", () => ({ toast: { loading: jest.fn(), success: jest.fn(), error: jest.fn() } }));
let mockSummary: unknown = null;
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ data: mockSummary, error: null, isLoading: false, fireRequest: jest.fn() }),
}));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import EnforcementTab, { EnforcementPolicyProvider, type EnforcementTabName } from "@/components/(playground)/compliance/enforcement";
import EnforcementSummary from "@/components/(playground)/collector/enforcement-summary";
import { kindLabel } from "@/components/(playground)/compliance/labels";
import * as m from "@/constants/messages/en";
import { DEFAULT_ENFORCEMENT_SETTINGS } from "@/lib/platform/collector/enforcement-settings";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

type Reply = { status: number; body: unknown };
let routes: Record<string, Reply | ((init?: RequestInit) => Reply)> = {};
const calls: { url: string; init?: RequestInit }[] = [];

const ORG_SETTINGS = {
	...DEFAULT_ENFORCEMENT_SETTINGS,
	"sensitive.all.default": "warn",
	"sensitive.all.payment_card": "block",
	"sensitive.coding_agents.default": "warn",
	"aiTools.deepseek": "block",
};
const ORG = (canEdit = true, settings: Record<string, unknown> = ORG_SETTINGS) => ({
	status: 200,
	body: { organisationId: "org-1", settings, updatedAt: null, canEdit, environments: [{ databaseConfigId: "db-stage", environment: "staging", projectName: "Web", overrides: 1 }] },
});
const ENV = (overrides: Record<string, unknown> = { injectionMode: "off" }, canEdit = true) => ({
	status: 200,
	body: {
		databaseConfigId: "db-stage",
		environment: "staging",
		databaseName: "stage",
		project: { id: "proj_a", name: "Web" },
		overrides,
		organisationSettings: ORG_SETTINGS,
		updatedAt: null,
		canEdit,
	},
});

beforeEach(() => {
	calls.length = 0;
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => (selector === getCurrentProject ? { id: "proj_a" } : "staging"));
	routes = {
		"GET /api/compliance/enforcement-policy": ORG(),
		"GET /api/compliance/enforcement-policy/environment": ENV(),
	};
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url: String(url), init });
		const entry = routes[`${init?.method || "GET"} ${String(url)}`];
		const reply = typeof entry === "function" ? entry(init) : entry || { status: 404, body: {} };
		return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
	}) as unknown as typeof fetch;
});

const renderTab = (tab: EnforcementTabName) =>
	render(
		<EnforcementPolicyProvider>
			<EnforcementTab tab={tab} />
		</EnforcementPolicyProvider>
	);

const cell = (kind: string, channel: string) => screen.getByLabelText(`${kind} · ${channel}`) as HTMLSelectElement;
const card = kindLabel("payment_card");
const email = kindLabel("email");

describe("Sensitive data", () => {
	it("shows the kind × channel table with the organization's values and what applies", async () => {
		renderTab("sensitive-data");
		const all = await screen.findByLabelText(`${card} · ${m.CENTRAL_POLICY_COL_ALL}`);
		expect((all as HTMLSelectElement).value).toBe("block");
		// A channel with no value of its own inherits, and says what applies.
		expect(cell(card, m.CENTRAL_POLICY_CHANNEL_LABELS.browser).value).toBe("");
		expect(screen.getAllByText(m.CENTRAL_POLICY_CELL_APPLIES(m.COLLECTOR_POLICY_AI_GUARD_BLOCK)).length).toBeGreaterThan(0);
		// The organisation default cannot be unset.
		const defaultAll = cell(m.CENTRAL_POLICY_ROW_DEFAULT, m.CENTRAL_POLICY_COL_ALL);
		expect(within(defaultAll).queryByText(m.CENTRAL_POLICY_INHERIT_FALLBACK(m.COLLECTOR_POLICY_AI_GUARD_OFF))).toBeNull();
		expect(defaultAll.value).toBe("warn");
	});

	it("offers mask everywhere except for coding agents", async () => {
		renderTab("sensitive-data");
		await screen.findByLabelText(`${card} · ${m.CENTRAL_POLICY_COL_ALL}`);
		const coding = cell(card, m.CENTRAL_POLICY_CHANNEL_LABELS.coding_agents);
		const mask = within(coding).getByText(m.CENTRAL_POLICY_MASK_UNAVAILABLE) as HTMLOptionElement;
		expect(mask.disabled).toBe(true);
		const browserMask = within(cell(card, m.CENTRAL_POLICY_CHANNEL_LABELS.browser)).getByText(m.COLLECTOR_POLICY_AI_GUARD_MASK) as HTMLOptionElement;
		expect(browserMask.disabled).toBe(false);
	});

	it("updates the preview as cells change", async () => {
		renderTab("sensitive-data");
		const preview = await screen.findByTestId("sensitive-preview");
		expect(preview.textContent).toBe(m.CENTRAL_POLICY_PREVIEW(card, "Blocked", "Blocked", "Warned"));
		fireEvent.change(cell(card, m.CENTRAL_POLICY_CHANNEL_LABELS.browser), { target: { value: "mask" } });
		expect(screen.getByTestId("sensitive-preview").textContent).toBe(m.CENTRAL_POLICY_PREVIEW(card, "Masked", "Blocked", "Warned"));
		expect(screen.getByText(m.CENTRAL_POLICY_UNSAVED)).toBeTruthy();
	});

	it("saves the whole organization policy", async () => {
		routes["PUT /api/compliance/enforcement-policy"] = (init) => ORG(true, JSON.parse(String(init?.body)).settings);
		renderTab("sensitive-data");
		await screen.findByLabelText(`${card} · ${m.CENTRAL_POLICY_COL_ALL}`);
		fireEvent.change(cell(email, m.CENTRAL_POLICY_CHANNEL_LABELS.proxy), { target: { value: "block" } });
		fireEvent.click(screen.getByRole("button", { name: m.CENTRAL_POLICY_SAVE }));
		await waitFor(() => expect(calls.some((c) => c.init?.method === "PUT")).toBe(true));
		const put = calls.find((c) => c.init?.method === "PUT")!;
		expect(put.url).toBe("/api/compliance/enforcement-policy");
		expect(JSON.parse(String(put.init?.body)).settings).toEqual({ ...ORG_SETTINGS, "sensitive.proxy.email": "block" });
	});

	it("carries what each common setting applies to", async () => {
		renderTab("sensitive-data");
		expect(await screen.findByText(m.PROXY_APPLIES_TO(m.PROXY_APPLIES_TO_FAIL_CLOSED))).toBeTruthy();
		expect(screen.getByText(m.PROXY_APPLIES_TO(m.PROXY_APPLIES_TO_EXTENSION_PROXY))).toBeTruthy();
		expect(m.PROXY_APPLIES_TO_FAIL_CLOSED).toBe("Coding agents · Browser extension · AI proxy");
	});
});

describe("scope switching", () => {
	it("shows the environment's overrides, what is inherited, and resets one", async () => {
		routes["PUT /api/compliance/enforcement-policy/environment"] = (init) => ENV(JSON.parse(String(init?.body)).overrides);
		renderTab("coding-agents");
		await screen.findByText(m.COLLECTOR_POLICY_INJECTION_TITLE);
		expect(screen.queryByText(m.CENTRAL_POLICY_OVERRIDDEN)).toBeNull();

		fireEvent.click(screen.getByRole("tab", { name: m.CENTRAL_POLICY_SCOPE_ENVIRONMENT("Web", "staging") }));
		expect(screen.getByText(m.CENTRAL_POLICY_SCOPE_OVERRIDE_COUNT(1))).toBeTruthy();
		expect(screen.getByText(m.CENTRAL_POLICY_OVERRIDDEN)).toBeTruthy();
		const agents = screen.getByRole("group", { name: m.COLLECTOR_POLICY_INJECTION_AGENTS_LABEL });
		expect(within(agents).getByRole("button", { name: m.COLLECTOR_POLICY_AGENT_GUARD_OFF }).getAttribute("aria-pressed")).toBe("true");

		fireEvent.click(screen.getByRole("button", { name: m.CENTRAL_POLICY_RESET_FIELD(m.COLLECTOR_POLICY_INJECTION_AGENTS_LABEL) }));
		expect(within(agents).getByRole("button", { name: m.COLLECTOR_POLICY_AGENT_GUARD_WARN }).getAttribute("aria-pressed")).toBe("true");
		expect(screen.getByText(m.CENTRAL_POLICY_SCOPE_OVERRIDE_COUNT(0))).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: m.CENTRAL_POLICY_SAVE }));
		await waitFor(() => expect(calls.some((c) => c.init?.method === "PUT")).toBe(true));
		const put = calls.find((c) => c.init?.method === "PUT")!;
		expect(put.url).toBe("/api/compliance/enforcement-policy/environment");
		expect(JSON.parse(String(put.init?.body))).toEqual({ overrides: {} });
	});

	it("an environment cell inherits the organization's value until overridden", async () => {
		renderTab("sensitive-data");
		await screen.findByLabelText(`${card} · ${m.CENTRAL_POLICY_COL_ALL}`);
		fireEvent.click(screen.getByRole("tab", { name: m.CENTRAL_POLICY_SCOPE_ENVIRONMENT("Web", "staging") }));
		const all = cell(card, m.CENTRAL_POLICY_COL_ALL);
		expect(all.value).toBe("");
		expect(within(all).getByText(m.CENTRAL_POLICY_INHERIT_ORGANISATION(m.COLLECTOR_POLICY_AI_GUARD_BLOCK))).toBeTruthy();
		fireEvent.change(all, { target: { value: "warn" } });
		expect(cell(card, m.CENTRAL_POLICY_COL_ALL).value).toBe("warn");
		expect(screen.getByText(m.CENTRAL_POLICY_SCOPE_OVERRIDE_COUNT(2))).toBeTruthy();
		fireEvent.change(cell(card, m.CENTRAL_POLICY_COL_ALL), { target: { value: "" } });
		expect(screen.getByText(m.CENTRAL_POLICY_SCOPE_OVERRIDE_COUNT(1))).toBeTruthy();
	});

	it("removes every override at once", async () => {
		routes["DELETE /api/compliance/enforcement-policy/environment"] = ENV({});
		renderTab("ai-tools");
		await screen.findByText(m.CENTRAL_POLICY_AI_TOOLS_TITLE);
		fireEvent.click(screen.getByRole("tab", { name: m.CENTRAL_POLICY_SCOPE_ENVIRONMENT("Web", "staging") }));
		fireEvent.click(screen.getByRole("button", { name: m.CENTRAL_POLICY_RESET_ALL }));
		await waitFor(() => expect(calls.some((c) => c.init?.method === "DELETE")).toBe(true));
		expect(await screen.findByText(m.CENTRAL_POLICY_SCOPE_OVERRIDE_COUNT(0))).toBeTruthy();
	});
});

describe("states", () => {
	it("is read-only for a role that may only view it", async () => {
		routes["GET /api/compliance/enforcement-policy"] = ORG(false);
		renderTab("ai-tools");
		expect(await screen.findByText(m.CENTRAL_POLICY_READ_ONLY)).toBeTruthy();
		expect((screen.getByLabelText(m.COLLECTOR_POLICY_AI_VENDOR_LABELS.deepseek) as HTMLSelectElement).disabled).toBe(true);
		expect(screen.getByText(m.CENTRAL_POLICY_AI_TOOLS_SHADOW_NOTE)).toBeTruthy();
	});

	it("says so when the role cannot see policies, and retries a failed load", async () => {
		routes["GET /api/compliance/enforcement-policy"] = { status: 403, body: { err: "Your role does not allow this." } };
		const { unmount } = renderTab("sensitive-data");
		expect(await screen.findByText("Your role does not allow this.")).toBeTruthy();
		unmount();
		let n = 0;
		routes["GET /api/compliance/enforcement-policy"] = () => (++n === 1 ? { status: 500, body: { err: m.CENTRAL_POLICY_LOAD_FAILED } } : ORG());
		renderTab("sensitive-data");
		fireEvent.click(await screen.findByText(m.ALERTS_RETRY));
		expect(await screen.findByLabelText(`${card} · ${m.CENTRAL_POLICY_COL_ALL}`)).toBeTruthy();
	});

	it("disables the environment scope when there is no environment to override", async () => {
		routes["GET /api/compliance/enforcement-policy/environment"] = { status: 404, body: { err: m.CENTRAL_POLICY_NO_ENVIRONMENT_ORGANISATION } };
		renderTab("sensitive-data");
		await screen.findByLabelText(`${card} · ${m.CENTRAL_POLICY_COL_ALL}`);
		expect((screen.getByRole("tab", { name: m.CENTRAL_POLICY_SCOPE_ENVIRONMENT_UNAVAILABLE }) as HTMLButtonElement).disabled).toBe(true);
	});
});

describe("Settings → Collection & deployment", () => {
	it("summarizes what is enforced and links to each tab", () => {
		mockSummary = { aiGuard: "warn", proxyGuard: "block", agentGuard: "block", aiTools: { deepseek: "block" }, editPolicy: { rules: [{}] }, injectionMode: "warn" };
		render(<EnforcementSummary />);
		expect(screen.getByText(m.CENTRAL_POLICY_SUMMARY_SENSITIVE_VALUE("Warn", "Block", "Block"))).toBeTruthy();
		const hrefs = screen.getAllByRole("link", { name: m.PROXY_SETUP_SETTINGS_EDIT }).map((a) => a.getAttribute("href"));
		expect(hrefs).toEqual(["/compliance/policies#sensitive-data", "/compliance/policies#ai-tools", "/compliance/policies#coding-agents"]);
		expect(screen.getByRole("link", { name: m.CENTRAL_POLICY_SUMMARY_EDIT })).toBeTruthy();
	});
});

describe("guard event kind labels", () => {
	it("names an organization's own kind from its id", () => {
		expect(kindLabel("custom_employee_id")).toBe(m.CUSTOM_KIND_LABEL("Employee id"));
		expect(kindLabel("custom_")).toBe("custom ");
	});

	it("names a prompt the proxy could not inspect", () => {
		expect(kindLabel("uninspected")).toBe("Not inspected (too large)");
		expect(kindLabel("payment_card")).toBe("Payment card");
	});
});

// SHIELD: custom AI hosts — Your AI sites on the AI tools tab, and the file
// upload settings on the Sensitive data tab.
describe("Your AI sites", () => {
	const input = () => screen.getByLabelText(m.CUSTOM_AI_HOSTS_INPUT_LABEL) as HTMLInputElement;

	it("starts empty, adds a site with its action, and saves it with the policy", async () => {
		routes["PUT /api/compliance/enforcement-policy"] = (init) => ORG(true, JSON.parse(String(init?.body)).settings);
		renderTab("ai-tools");
		expect(await screen.findByText(m.CUSTOM_AI_HOSTS_EMPTY)).toBeTruthy();
		fireEvent.change(input(), { target: { value: " AI.Corp.Example.com " } });
		fireEvent.change(screen.getByLabelText(m.CUSTOM_AI_HOSTS_NEW_ACTION), { target: { value: "warn" } });
		fireEvent.click(screen.getByRole("button", { name: m.CUSTOM_AI_HOSTS_ADD }));
		expect(screen.getByText("ai.corp.example.com")).toBeTruthy();
		expect((screen.getByLabelText(m.CUSTOM_AI_HOSTS_ACTION_FOR("ai.corp.example.com")) as HTMLSelectElement).value).toBe("warn");
		fireEvent.click(screen.getByRole("button", { name: m.CENTRAL_POLICY_SAVE }));
		await waitFor(() => expect(calls.some((c) => c.init?.method === "PUT")).toBe(true));
		const put = calls.find((c) => c.init?.method === "PUT")!;
		expect(JSON.parse(String(put.init?.body)).settings.customAiHosts).toEqual([{ host: "ai.corp.example.com", action: "warn" }]);
	});

	it("explains why a host is refused, before saving", async () => {
		renderTab("ai-tools");
		await screen.findByText(m.CUSTOM_AI_HOSTS_EMPTY);
		fireEvent.change(input(), { target: { value: "https://ai.corp.example.com/chat" } });
		fireEvent.click(screen.getByRole("button", { name: m.CUSTOM_AI_HOSTS_ADD }));
		expect(screen.getByRole("alert").textContent).toBe(m.CENTRAL_POLICY_INVALID_CUSTOM_HOST("https://ai.corp.example.com/chat", m.CUSTOM_AI_HOST_REASONS.scheme));
		fireEvent.change(input(), { target: { value: "*.com" } });
		fireEvent.click(screen.getByRole("button", { name: m.CUSTOM_AI_HOSTS_ADD }));
		expect(screen.getByRole("alert").textContent).toContain(m.CUSTOM_AI_HOST_REASONS.single_label);
		expect(screen.queryByRole("button", { name: m.CUSTOM_AI_HOSTS_REMOVE("*.com") })).toBeNull();
	});

	it("lists saved sites, changes and removes them", async () => {
		routes["GET /api/compliance/enforcement-policy"] = ORG(true, { ...ORG_SETTINGS, customAiHosts: [{ host: "ai.corp.example.com", action: "allow" }, { host: "*.labs.example.org", action: "block" }] });
		renderTab("ai-tools");
		expect(await screen.findByText("*.labs.example.org")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.CUSTOM_AI_HOSTS_REMOVE("ai.corp.example.com") }));
		expect(screen.queryByText("ai.corp.example.com")).toBeNull();
		expect(screen.getByText(m.CUSTOM_AI_HOSTS_PERMISSION_NOTE)).toBeTruthy();
	});

	it("is read-only for a role that may only view it", async () => {
		routes["GET /api/compliance/enforcement-policy"] = ORG(false);
		renderTab("ai-tools");
		await screen.findByText(m.CUSTOM_AI_HOSTS_EMPTY);
		expect(input().disabled).toBe(true);
	});

	it("shows the upload settings with their defaults when nobody has set them", async () => {
		renderTab("sensitive-data");
		expect(await screen.findByText(m.FILE_UPLOADS_TITLE)).toBeTruthy();
		expect(screen.getByRole("switch", { name: m.FILE_UPLOADS_SCAN_LABEL }).getAttribute("aria-checked")).toBe("true");
		const group = screen.getByRole("group", { name: m.FILE_UPLOADS_UNINSPECTABLE_LABEL });
		expect(within(group).getByRole("button", { name: m.COLLECTOR_POLICY_AGENT_GUARD_OFF }).getAttribute("aria-pressed")).toBe("true");
	});
});

// SHIELD: custom data kinds — the organisation's own rows of the sensitive-data table.
describe("Your own kinds of data", () => {
	const name = () => screen.getByLabelText(m.CUSTOM_KINDS_NAME_LABEL) as HTMLInputElement;
	const values = () => screen.getByLabelText(m.CUSTOM_KINDS_VALUES_LABEL("masks")) as HTMLTextAreaElement;
	const EMPLOYEE = { id: "employee_id", name: "Employee ID", match: { type: "masks", masks: ["EMP-######"] } };

	it("adds a kind by format, tries it, gives it a row in the table, and saves both", async () => {
		routes["PUT /api/compliance/enforcement-policy"] = (init) => ORG(true, JSON.parse(String(init?.body)).settings);
		renderTab("sensitive-data");
		expect(await screen.findByText(m.CUSTOM_KINDS_EMPTY)).toBeTruthy();
		fireEvent.change(name(), { target: { value: "Employee ID" } });
		fireEvent.change(screen.getByLabelText(m.CUSTOM_KINDS_TYPE_LABEL), { target: { value: "masks" } });
		fireEvent.change(values(), { target: { value: "EMP-######" } });
		fireEvent.change(screen.getByLabelText(m.CUSTOM_KINDS_TEST_LABEL), { target: { value: "ids EMP-004211 and EMP-12" } });
		expect(screen.getByTestId("custom-kind-test-result").textContent).toContain("EMP-004211");
		expect(screen.getByTestId("custom-kind-test-result").textContent).not.toContain("EMP-12");
		fireEvent.click(screen.getByRole("button", { name: m.CUSTOM_KINDS_ADD }));
		// The new kind is a row with a cell per channel, inheriting the defaults.
		const coding = cell("Employee ID", m.CENTRAL_POLICY_CHANNEL_LABELS.coding_agents);
		expect(coding.value).toBe("");
		fireEvent.change(coding, { target: { value: "block" } });
		fireEvent.click(screen.getByRole("button", { name: m.CENTRAL_POLICY_SAVE }));
		await waitFor(() => expect(calls.some((c) => c.init?.method === "PUT")).toBe(true));
		const saved = JSON.parse(String(calls.find((c) => c.init?.method === "PUT")!.init?.body)).settings;
		expect(saved.customDataKinds).toEqual([EMPLOYEE]);
		expect(saved["sensitive.coding_agents.custom_employee_id"]).toBe("block");
	});

	it("explains why a definition is refused, before saving", async () => {
		renderTab("sensitive-data");
		await screen.findByText(m.CUSTOM_KINDS_EMPTY);
		fireEvent.change(name(), { target: { value: "Short" } });
		fireEvent.change(screen.getByLabelText(m.CUSTOM_KINDS_TYPE_LABEL), { target: { value: "masks" } });
		fireEvent.change(values(), { target: { value: "EMP-##" } });
		fireEvent.click(screen.getByRole("button", { name: m.CUSTOM_KINDS_ADD }));
		expect(screen.getByRole("alert").textContent).toBe(
			m.CENTRAL_POLICY_INVALID_CUSTOM_KIND("Short", m.CUSTOM_KIND_VALUE_REASON("EMP-##", m.CUSTOM_KIND_REASONS.mask_too_few_placeholders))
		);
		expect(screen.getByText(m.CUSTOM_KINDS_EMPTY)).toBeTruthy();
	});

	it("lists saved kinds in the table and the preview, and removing one drops its cells", async () => {
		routes["GET /api/compliance/enforcement-policy"] = ORG(true, { ...ORG_SETTINGS, customDataKinds: [EMPLOYEE], "sensitive.browser.custom_employee_id": "mask" });
		routes["PUT /api/compliance/enforcement-policy"] = (init) => ORG(true, JSON.parse(String(init?.body)).settings);
		renderTab("sensitive-data");
		expect((await screen.findByLabelText(`Employee ID · ${m.CENTRAL_POLICY_CHANNEL_LABELS.browser}`) as HTMLSelectElement).value).toBe("mask");
		expect(screen.getByText(m.CUSTOM_KINDS_ROW_BADGE)).toBeTruthy();
		fireEvent.change(screen.getByLabelText(m.CENTRAL_POLICY_PREVIEW_KIND), { target: { value: "custom_employee_id" } });
		expect(screen.getByTestId("sensitive-preview").textContent).toBe(m.CENTRAL_POLICY_PREVIEW("Employee ID", "Masked", "Warned", "Warned"));
		fireEvent.click(screen.getByRole("button", { name: m.CUSTOM_KINDS_REMOVE("Employee ID") }));
		expect(screen.queryByLabelText(`Employee ID · ${m.CENTRAL_POLICY_CHANNEL_LABELS.browser}`)).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: m.CENTRAL_POLICY_SAVE }));
		await waitFor(() => expect(calls.some((c) => c.init?.method === "PUT")).toBe(true));
		const saved = JSON.parse(String(calls.find((c) => c.init?.method === "PUT")!.init?.body)).settings;
		expect(saved.customDataKinds).toEqual([]);
		expect(saved).not.toHaveProperty("sensitive.browser.custom_employee_id");
	});

	it("is read-only for a role that may only view it", async () => {
		routes["GET /api/compliance/enforcement-policy"] = ORG(false);
		renderTab("sensitive-data");
		await screen.findByText(m.CUSTOM_KINDS_EMPTY);
		expect(name().disabled).toBe(true);
	});
});

// SHIELD: company AI accounts only.
describe("Company AI accounts only", () => {
	it("starts Off, links to the approved list, and saves Block with the policy", async () => {
		routes["PUT /api/compliance/enforcement-policy"] = (init) => ORG(true, JSON.parse(String(init?.body)).settings);
		renderTab("ai-tools");
		expect(await screen.findByText(m.AI_ACCOUNT_ENFORCEMENT_TITLE)).toBeTruthy();
		expect((screen.getByRole("link", { name: m.AI_ACCOUNT_ENFORCEMENT_SETTINGS_LINK }) as HTMLAnchorElement).getAttribute("href")).toBe("/settings/ai-accounts");
		const group = screen.getByRole("group", { name: m.AI_ACCOUNT_ENFORCEMENT_LABEL });
		expect(within(group).getByRole("button", { name: m.COLLECTOR_POLICY_AGENT_GUARD_OFF }).getAttribute("aria-pressed")).toBe("true");
		fireEvent.click(within(group).getByRole("button", { name: m.COLLECTOR_POLICY_AGENT_GUARD_BLOCK }));
		fireEvent.click(screen.getByRole("button", { name: m.CENTRAL_POLICY_SAVE }));
		await waitFor(() => expect(calls.some((c) => c.init?.method === "PUT")).toBe(true));
		const put = calls.find((c) => c.init?.method === "PUT")!;
		expect(JSON.parse(String(put.init?.body)).settings.personalAiAccounts).toBe("block");
	});
});
