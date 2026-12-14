/**
 * @jest-environment jsdom
 *
 * SHIELD: OpenShell enforcement on screen — the OpenShell sandboxes tab
 * (delivery settings, report, policy file, delivery status; read-only,
 * forbidden and error states) and the Agent sandboxes rules on the
 * Coding agents section of Policies.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("sonner", () => ({ toast: { loading: jest.fn(), success: jest.fn(), error: jest.fn() } }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/compliance/openshell" }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import OpenShellSettings from "@/components/(playground)/compliance/openshell";
import EnforcementTab, { EnforcementPolicyProvider } from "@/components/(playground)/compliance/enforcement";
import * as m from "@/constants/messages/en";
import { DEFAULT_ENFORCEMENT_SETTINGS } from "@/lib/platform/collector/enforcement-settings";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

type Reply = { status: number; body: unknown };
let routes: Record<string, Reply | ((init?: RequestInit) => Reply)> = {};
const calls: { url: string; init?: RequestInit }[] = [];

const view = (overrides: Record<string, unknown> = {}) => ({
	databaseConfigId: "stage",
	environment: "staging",
	project: { id: "p1", name: "Web" },
	target: { enabled: false, delivery: "sandboxes", sandboxes: [], gateway: "" },
	updatedAt: null,
	canEdit: true,
	preview: {
		yaml: "version: 1\nnetwork_policies: {}\n",
		policyHash: "a".repeat(64),
		translatorVersion: "2026-10-23.1",
		report: [{ rule: "approvedModels.models", status: "unsupported", reason: "model_names", value: "claude-*" }],
		summary: { translated: 2, partial: 0, unsupported: 1, not_applicable: 0 },
		source: { organisationVersion: 4, environmentVersion: null, settingsHash: "b".repeat(64), requireApproval: false },
	},
	deliveries: [],
	...overrides,
});

const control = { status: 200, body: { settings: { requireApproval: false, commentMode: "off", freeze: { enabled: false } }, freeze: { enabled: false, inForce: false, stopsYou: false }, pendingCount: 0, canManage: true, canApprove: true } };

beforeEach(() => {
	calls.length = 0;
	jest.clearAllMocks();
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => (selector === getCurrentProject ? { id: "p1" } : "staging"));
	routes = {
		"GET /api/compliance/change-control": control,
		"GET /api/compliance/openshell": { status: 200, body: view() },
		"GET /api/compliance/enforcement-policy": { status: 200, body: { organisationId: "org-1", settings: { ...DEFAULT_ENFORCEMENT_SETTINGS }, updatedAt: null, canEdit: true, environments: [] } },
		"GET /api/compliance/enforcement-policy/environment": { status: 403, body: { err: "no" } },
	};
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url: String(url), init });
		const entry = routes[`${init?.method || "GET"} ${String(url)}`];
		const reply = typeof entry === "function" ? entry(init) : entry || { status: 404, body: {} };
		return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
	}) as unknown as typeof fetch;
});

describe("OpenShell sandboxes tab", () => {
	it("shows the report, the policy file and an empty delivery status", async () => {
		render(<OpenShellSettings />);
		expect(await screen.findByText(m.OPENSHELL_SCOPE("Web", "staging"))).toBeTruthy();
		expect(screen.getByText(m.OPENSHELL_REPORT_REASONS.model_names)).toBeTruthy();
		expect(screen.getByText(m.OPENSHELL_DELIVERIES_EMPTY)).toBeTruthy();
		expect(screen.getByText(m.OPENSHELL_DELIVERIES_OFF)).toBeTruthy();
		expect(screen.getByText(/network_policies/)).toBeTruthy();
	});

	it("turns delivery on for this environment and sends only the target", async () => {
		routes["PUT /api/compliance/openshell"] = (init) => ({ status: 200, body: view({ target: { ...JSON.parse(String(init?.body)).target } }) });
		render(<OpenShellSettings />);
		const save = (await screen.findByRole("button", { name: m.OPENSHELL_SAVE })) as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		fireEvent.click(screen.getByRole("switch"));
		fireEvent.click(screen.getByLabelText(new RegExp(m.OPENSHELL_DELIVERY_OPTIONS.global.label)));
		fireEvent.change(screen.getByLabelText(new RegExp(m.OPENSHELL_GATEWAY_LABEL)), { target: { value: "prod-gw" } });
		expect(save.disabled).toBe(false);
		fireEvent.click(save);
		await screen.findByText(m.OPENSHELL_SAVED);
		const put = calls.find((c) => c.init?.method === "PUT");
		expect(JSON.parse(String(put?.init?.body))).toEqual({ databaseConfigId: "stage", target: { enabled: true, delivery: "global", gateway: "prod-gw", sandboxes: [] } });
	});

	it("is read-only for someone who may not change it", async () => {
		routes["GET /api/compliance/openshell"] = { status: 200, body: view({ canEdit: false }) };
		render(<OpenShellSettings />);
		expect(await screen.findByText(m.OPENSHELL_READ_ONLY)).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.OPENSHELL_SAVE })).toBeNull();
	});

	it("shows each collector's result, flagging an older policy", async () => {
		routes["GET /api/compliance/openshell"] = {
			status: 200,
			body: view({
				target: { enabled: true, delivery: "sandboxes", sandboxes: [], gateway: "" },
				deliveries: [
					{ deviceId: "d1", hostname: "gw-host", gateway: "", mode: "sandboxes", state: "partial", policyHash: "c".repeat(64), translatorVersion: "t", organisationVersion: 3, environmentVersion: null, sandboxes: [{ name: "agent-a", state: "pending_restart", error: "" }], error: "", openshellVersion: "0.1.5", appliedAt: null, reportedAt: new Date(0).toISOString() },
				],
			}),
		};
		render(<OpenShellSettings />);
		expect(await screen.findByText("gw-host")).toBeTruthy();
		expect(screen.getByText(m.OPENSHELL_DELIVERY_STATES.partial)).toBeTruthy();
		expect(screen.getByText(new RegExp(m.OPENSHELL_OUTDATED_POLICY))).toBeTruthy();
		expect(screen.getByText(new RegExp(m.OPENSHELL_SANDBOX_STATES.pending_restart))).toBeTruthy();
	});

	it("shows forbidden and error states", async () => {
		routes["GET /api/compliance/openshell"] = { status: 403, body: { err: "No access" } };
		const { unmount } = render(<OpenShellSettings />);
		expect(await screen.findByText("No access")).toBeTruthy();
		unmount();
		routes["GET /api/compliance/openshell"] = { status: 500, body: { err: m.OPENSHELL_LOAD_FAILED } };
		render(<OpenShellSettings />);
		expect(await screen.findByRole("alert")).toBeTruthy();
	});
});

describe("Agent sandboxes rules", () => {
	it("refuses an always-blocked host and adds a valid rule to the draft", async () => {
		render(
			<EnforcementPolicyProvider>
				<EnforcementTab tab="coding-agents" />
			</EnforcementPolicyProvider>
		);
		expect(await screen.findByText(m.SANDBOX_EGRESS_EMPTY)).toBeTruthy();
		fireEvent.change(screen.getByLabelText(m.SANDBOX_EGRESS_NAME), { target: { value: "meta" } });
		fireEvent.change(screen.getByLabelText(m.SANDBOX_EGRESS_HOSTS), { target: { value: "169.254.169.254" } });
		fireEvent.click(screen.getByRole("button", { name: m.SANDBOX_EGRESS_ADD }));
		expect(await screen.findByText(m.CENTRAL_POLICY_INVALID_SANDBOX_EGRESS("meta", m.SANDBOX_EGRESS_REASONS.always_blocked_host))).toBeTruthy();
		fireEvent.change(screen.getByLabelText(m.SANDBOX_EGRESS_NAME), { target: { value: "github" } });
		fireEvent.change(screen.getByLabelText(m.SANDBOX_EGRESS_HOSTS), { target: { value: "api.github.com" } });
		fireEvent.click(screen.getByRole("button", { name: m.SANDBOX_EGRESS_ADD }));
		await waitFor(() => expect(screen.getByRole("button", { name: m.SANDBOX_EGRESS_REMOVE("github") })).toBeTruthy());
	});
});
