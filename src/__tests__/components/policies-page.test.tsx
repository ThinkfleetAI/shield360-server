/**
 * @jest-environment jsdom
 *
 * SHIELD: one Policies page — every section on one page, "What can block
 * right now", one Save with a change summary that saves section by section
 * (and reports a section that failed), and old ?tab= / ?violation= URLs
 * redirected to their new homes (the AI usage policy tab of Security → Rules).
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("sonner", () => ({ toast: { loading: jest.fn(), success: jest.fn(), error: jest.fn() } }));
const mockReplace = jest.fn();
let mockSearch = new URLSearchParams();
const mockRedirect = jest.fn((url: string) => {
	throw new Error(`redirect:${url}`);
});
jest.mock("next/navigation", () => ({
	redirect: (url: string) => mockRedirect(url),
	useSearchParams: () => mockSearch,
	usePathname: () => "/compliance/policies",
	useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
}));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
// SHIELD: security consolidation — the AI usage policy is a tab of Security → Rules; the old page redirects there.
import PoliciesPage from "@/components/(playground)/compliance/ai-usage-policy";
import OldPoliciesPage from "@/app/(playground)/compliance/policies/page";
import * as m from "@/constants/messages/en";
import { DEFAULT_ENFORCEMENT_SETTINGS } from "@/lib/platform/collector/enforcement-settings";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

type Reply = { status: number; body: unknown };
let routes: Record<string, Reply | ((init?: RequestInit) => Reply)> = {};
const calls: { url: string; init?: RequestInit }[] = [];

const ORG = (settings: Record<string, unknown>) => ({
	status: 200,
	body: { organisationId: "org-1", settings, updatedAt: null, canEdit: true, environments: [] },
});
const ENV = {
	status: 200,
	body: {
		databaseConfigId: "db-1",
		environment: "production",
		databaseName: "prod",
		project: { id: "proj_a", name: "Web" },
		overrides: {},
		organisationSettings: DEFAULT_ENFORCEMENT_SETTINGS,
		updatedAt: null,
		canEdit: true,
	},
};
const POLICY = (key: string, mode: string) => ({
	key,
	builtin: true,
	name: `Policy ${key}`,
	description: "What it catches.",
	severity: "critical",
	source: 'raise "x" if:\n    (c: ToolCall)\n    c.privilege\n',
	fixtures: [],
	enabled: true,
	mode,
	uses: [],
	updatedAt: null,
});
const LIST = (modes: Record<string, string>) => ({
	status: 200,
	body: { data: { policies: Object.entries(modes).map(([k, v]) => POLICY(k, v)), settings: { allowedDomains: ["acme.com"] }, canManage: true } },
});

const BLOCKING = { ...DEFAULT_ENFORCEMENT_SETTINGS, "sensitive.all.payment_card": "block", "aiTools.deepseek": "block" };

beforeEach(() => {
	calls.length = 0;
	mockReplace.mockClear();
	mockSearch = new URLSearchParams();
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getCurrentProject) return { id: "proj_a" };
		return "production";
	});
	routes = {
		"GET /api/compliance/enforcement-policy": ORG(DEFAULT_ENFORCEMENT_SETTINGS),
		"GET /api/compliance/enforcement-policy/environment": ENV,
		"GET /api/sequence-policies": LIST({ "secret-then-egress": "warn", "privilege-change": "warn" }),
	};
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url: String(url), init });
		const path = String(url).split("?")[0];
		const entry = routes[`${init?.method || "GET"} ${path}`];
		const reply = typeof entry === "function" ? entry(init) : entry || { status: 404, body: {} };
		return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
	}) as unknown as typeof fetch;
});

const strip = () => screen.getByTestId("policies-blocks");

describe("one Policies page", () => {
	it("shows every section as its own tab, with what each does", async () => {
		render(<PoliciesPage />);
		await screen.findByLabelText(m.SEQUENCE_MODE_FOR("Policy privilege-change"));
		for (const id of ["sensitive-data", "ai-tools", "coding-agents", "sequence-policies", "people-and-groups", "collector-protection", "history"]) expect(document.getElementById(id)).toBeTruthy();
		// SHIELD: AI usage policy sub-tabs — one tab shows at a time, Sensitive data first.
		expect(screen.getByRole("tab", { name: m.CENTRAL_POLICY_TAB_SENSITIVE })).toHaveAttribute("aria-selected", "true");
		expect(document.getElementById("coding-agents")).not.toBeVisible();
		fireEvent.click(screen.getByRole("tab", { name: m.CENTRAL_POLICY_TAB_SEQUENCE }));
		expect(document.getElementById("sequence-policies")).toBeVisible();
		expect(document.getElementById("sensitive-data")).not.toBeVisible();
		expect(screen.queryByRole("tab", { name: m.SEQUENCE_TAB_VIOLATIONS })).toBeNull();
		expect(screen.getByRole("link", { name: m.POLICIES_VIOLATIONS_LINK })).toHaveAttribute("href", "/detections/violations");
		expect(screen.getByText(m.POLICIES_HELP["secret-then-egress"].does)).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: m.CENTRAL_POLICY_TAB_CODING }));
		expect(screen.getByText(m.POLICIES_HELP.injectionMode.does)).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: m.CENTRAL_POLICY_TAB_SEQUENCE }));
		const learnMore = screen.getAllByRole("link", { name: m.POLICIES_LEARN_MORE }).map((a) => a.getAttribute("href"));
		expect(learnMore).toContain("https://docs.shield360.ai/latest/shield360/policies#secret-then-egress");
	});

	it("says nothing blocks when everything warns", async () => {
		render(<PoliciesPage />);
		await waitFor(() => expect(within(strip()).getByText(m.POLICIES_BLOCKS_NONE)).toBeTruthy());
	});

	it("lists every setting that blocks, across sections, with jump links", async () => {
		routes["GET /api/compliance/enforcement-policy"] = ORG(BLOCKING);
		routes["GET /api/sequence-policies"] = LIST({ "secret-then-egress": "block", "privilege-change": "warn" });
		render(<PoliciesPage />);
		const card = m.COLLECTOR_POLICY_AI_KIND_LABELS.payment_card;
		const link = await within(strip()).findByRole("link", { name: m.POLICIES_BLOCKS_SENSITIVE(m.CENTRAL_POLICY_CHANNEL_LABELS.browser, card) });
		expect(link).toHaveAttribute("href", "#sensitive-data");
		expect(within(strip()).getByRole("link", { name: m.POLICIES_BLOCKS_TOOLS(m.COLLECTOR_POLICY_AI_VENDOR_LABELS.deepseek) })).toHaveAttribute("href", "#ai-tools");
		await waitFor(() =>
			expect(within(strip()).getByRole("link", { name: m.POLICIES_BLOCKS_ITEM(m.CENTRAL_POLICY_TAB_SEQUENCE, "Policy secret-then-egress") })).toHaveAttribute(
				"href",
				"#sequence-secret-then-egress"
			)
		);
		expect(within(strip()).queryByText(m.POLICIES_BLOCKS_NONE)).toBeNull();
		// A jump link opens the tab that holds the setting.
		fireEvent.click(within(strip()).getByRole("link", { name: m.POLICIES_BLOCKS_TOOLS(m.COLLECTOR_POLICY_AI_VENDOR_LABELS.deepseek) }));
		expect(screen.getByRole("tab", { name: m.CENTRAL_POLICY_TAB_AI_TOOLS })).toHaveAttribute("aria-selected", "true");
		expect(document.getElementById("ai-tools")).toBeVisible();
	});

	it("saves everything with one Save, after a summary of the changes", async () => {
		routes["PUT /api/compliance/enforcement-policy"] = (init) => ORG(JSON.parse(String(init?.body)).settings);
		routes["PATCH /api/sequence-policies/privilege-change"] = { status: 200, body: { data: {} } };
		render(<PoliciesPage />);
		const select = (await screen.findByLabelText(m.SEQUENCE_MODE_FOR("Policy privilege-change"))) as HTMLSelectElement;
		fireEvent.change(select, { target: { value: "block" } });
		// Edits on one tab survive opening another; the one Save covers both.
		fireEvent.click(screen.getByRole("tab", { name: m.CENTRAL_POLICY_TAB_CODING }));
		const row = document.getElementById("setting-injectionMode") as HTMLElement;
		fireEvent.click(within(row).getByRole("button", { name: m.POLICIES_MODE_LABELS.block }));
		// Nothing is saved until the page's Save.
		expect(calls.some((c) => c.init?.method && c.init.method !== "GET")).toBe(false);
		expect(screen.getByText(m.POLICIES_UNSAVED_COUNT(2))).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: m.POLICIES_SAVE }));
		const summary = await screen.findByTestId("policies-change-summary");
		expect(within(summary).getByText(m.POLICIES_CHANGE(m.POLICIES_SECTION_SEQUENCE_SHORT, "Policy privilege-change", "Block"))).toBeTruthy();
		expect(
			within(summary).getByText(
				m.POLICIES_CHANGE(m.CENTRAL_POLICY_TAB_CODING, `${m.COLLECTOR_POLICY_INJECTION_TITLE} · ${m.COLLECTOR_POLICY_INJECTION_AGENTS_LABEL}`, "Block")
			)
		).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: m.POLICIES_REVIEW_CONFIRM }));
		const results = await screen.findByTestId("policies-save-results");
		expect(within(results).getAllByText(m.POLICIES_RESULT_SAVED)).toHaveLength(2);
		const put = calls.find((c) => c.init?.method === "PUT");
		expect(JSON.parse(String(put?.init?.body)).settings.injectionMode).toBe("block");
		const patch = calls.find((c) => c.init?.method === "PATCH");
		expect(JSON.parse(String(patch?.init?.body))).toEqual({ enabled: true, mode: "block" });
	});

	it("reports a section that failed and keeps its changes", async () => {
		routes["PUT /api/compliance/enforcement-policy"] = (init) => ORG(JSON.parse(String(init?.body)).settings);
		routes["PATCH /api/sequence-policies/privilege-change"] = { status: 500, body: { err: "Database unavailable" } };
		render(<PoliciesPage />);
		fireEvent.change(await screen.findByLabelText(m.SEQUENCE_MODE_FOR("Policy privilege-change")), { target: { value: "block" } });
		fireEvent.click(screen.getByRole("tab", { name: m.CENTRAL_POLICY_TAB_CODING }));
		fireEvent.click(within(document.getElementById("setting-injectionMode") as HTMLElement).getByRole("button", { name: m.POLICIES_MODE_LABELS.block }));
		fireEvent.click(screen.getByRole("button", { name: m.POLICIES_SAVE }));
		fireEvent.click(await screen.findByRole("button", { name: m.POLICIES_REVIEW_CONFIRM }));
		const results = await screen.findByTestId("policies-save-results");
		expect(within(results).getByText(m.POLICIES_RESULT_SAVED)).toBeTruthy();
		expect(within(results).getByText(m.POLICIES_RESULT_FAILED("Policy privilege-change: Database unavailable"))).toBeTruthy();
		fireEvent.click(screen.getAllByRole("button", { name: m.POLICIES_REVIEW_CLOSE })[0]);
		await waitFor(() => expect(screen.getByText(m.POLICIES_UNSAVED_COUNT(1))).toBeTruthy());
		fireEvent.click(screen.getByRole("tab", { name: m.CENTRAL_POLICY_TAB_SEQUENCE }));
		expect(screen.getByText(m.POLICIES_UNSAVED_ROW)).toBeTruthy();
	});
});

describe("old Policies URLs", () => {
	it.each([
		[{ tab: "violations", category: "prompt_injection" }, "/detections/violations?category=prompt_injection"],
		[{ violation: "abc" }, "/detections/violations?violation=abc"],
		[{ tab: "violations" }, "/detections?source=violation"],
		[{ tab: "coding-agents" }, "/security/rules?tab=policy#coding-agents"],
		[{ tab: "policies" }, "/security/rules?tab=policy#sequence-policies"],
		[{}, "/security/rules?tab=policy"],
		// An AI analyst suggestion keeps its finding and option (the old client redirect dropped them).
		[{ tab: "ai-tools", suggestion: "f1", option: "o2" }, "/security/rules?tab=policy&suggestion=f1&option=o2#ai-tools"],
	])("%o redirects to %s", async (query, target) => {
		await expect(OldPoliciesPage({ searchParams: Promise.resolve(query) })).rejects.toThrow(`redirect:${target}`);
	});
});
