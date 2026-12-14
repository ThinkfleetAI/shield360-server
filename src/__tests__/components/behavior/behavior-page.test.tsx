/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import BehaviorPage from "@/components/(playground)/behavior/behavior-page";
import BehaviorPart from "@/components/(playground)/command/behavior-part";
import type { BehaviorFindingView } from "@/lib/behavior/shared";

// SHIELD: behavior engine — the Behavior tab and the command view panel:
// loading, empty, disabled and error states, findings in words with their
// linked change, triage only for those who may, read-only settings, and a
// project switch reloading.

const mockStore = { project: { current: { id: "p1" }, currentEnvironment: "production" } };
let mockSearch = "";
jest.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(mockSearch), useRouter: () => ({ push: jest.fn() }), usePathname: () => "/telemetry/behavior" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => h ?? {} }));
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector(mockStore) }));

const finding = (patch: Partial<BehaviorFindingView> = {}): BehaviorFindingView => ({
	id: "f1",
	databaseConfigId: "cfg_a",
	kind: "spike",
	category: "observability",
	signal: "error_rate",
	entity: "checkout",
	dimension: "",
	severity: "critical",
	status: "open",
	value: 0.4,
	evidence: { expected: 0.01, score: 12.3, recent: [0.01, 0.01, 0.4], correlatedChange: { kind: "flag", label: "checkout-v2 enabled", at: "2026-10-30T11:57:00Z", minutesBefore: 3, sameEntity: true } },
	occurrences: 1,
	firstSeenAt: "2026-10-30T12:00:00Z",
	lastSeenAt: "2026-10-30T12:00:00Z",
	statusChangedAt: null,
	...patch,
});

const SETTINGS = { settings: { enabled: true, alertMinSeverity: "critical", cooldownMinutes: 60, sensitivity: "normal", predictionHorizonMinutes: 60 }, canManage: false };
type Reply = { status?: number; body: unknown };
let replies: Record<string, Reply>;
const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
	const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
	const reply = replies[key] ?? { status: 404, body: { err: "missing" } };
	return { status: reply.status ?? 200, ok: (reply.status ?? 200) < 300, json: async () => reply.body };
});

beforeEach(() => {
	jest.clearAllMocks();
	mockSearch = "";
	mockStore.project = { current: { id: "p1" }, currentEnvironment: "production" };
	replies = {
		"GET /api/telemetry/behavior/settings": { body: { data: SETTINGS } },
		"GET /api/telemetry/behavior/findings": { body: { data: { findings: [finding()], enabled: true, canManage: true, securityVisible: false } } },
		"PATCH /api/telemetry/behavior/findings/f1": { body: { data: { finding: finding({ status: "acknowledged" }) } } },
	};
	(global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});

describe("a finding's detail panel", () => {
	it("opens from a row with the observed and usual values, the change before it, and where to look", async () => {
		render(<BehaviorPage />);
		fireEvent.click(await screen.findByLabelText("Open details: Error rate spiked in checkout"));
		const dialog = await screen.findByRole("dialog");
		expect(dialog.textContent).toContain("What happened");
		expect(dialog.textContent).toContain("12.3 × the usual spread");
		expect(dialog.textContent).toContain("checkout-v2 enabled, 3 min before, in this app");
		const traces = screen.getByText("This app's traces then").closest("a")!.getAttribute("href")!;
		expect(traces).toMatch(/^\/logs\/traces\?/);
		expect(traces).toContain("services=checkout");
		expect(screen.getByText("Ask Rex to investigate").closest("a")!.getAttribute("href")).toMatch(/^\/chat\?prompt=/);
	});

	it("opens by itself from a ?finding= link, and triage there changes the finding", async () => {
		mockSearch = "finding=f1";
		render(<BehaviorPage />);
		const dialog = await screen.findByRole("dialog");
		await act(async () => {
			fireEvent.click(within(dialog).getByText("Acknowledge"));
		});
		expect(fetchMock.mock.calls.some(([u, i]) => u === "/api/telemetry/behavior/findings/f1" && i?.method === "PATCH")).toBe(true);
	});
});

describe("the Behavior tab", () => {
	it("shows loading, then findings in words with their linked change", async () => {
		render(<BehaviorPage />);
		expect(screen.getByText("Loading findings…")).toBeTruthy();
		expect(await screen.findByText("Error rate spiked in checkout")).toBeTruthy();
		expect(screen.getByText(/40\.0% in the last 10 minutes against a usual 1\.00%/)).toBeTruthy();
		expect(screen.getByText(/Started 3 minutes after feature flag change “checkout-v2 enabled”/)).toBeTruthy();
		expect(screen.getByText("Runtime protection and IAST findings appear here with the Security module and the permission to view runtime protection.")).toBeTruthy();
	});

	it("lets a manager acknowledge a finding, and reloads", async () => {
		render(<BehaviorPage />);
		fireEvent.click(await screen.findByRole("button", { name: "Acknowledge" }));
		await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/telemetry/behavior/findings/f1", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ status: "acknowledged" }) })));
		await waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/telemetry/behavior/findings?")).length).toBe(2));
	});

	it("shows no triage buttons to a reader, and read-only settings", async () => {
		replies["GET /api/telemetry/behavior/findings"] = { body: { data: { findings: [finding()], enabled: true, canManage: false, securityVisible: true } } };
		render(<BehaviorPage />);
		await screen.findByText("Error rate spiked in checkout");
		expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull();
		expect(await screen.findByText(/Ask someone who manages alerts/)).toBeTruthy();
		expect((screen.getByLabelText("Sensitivity") as HTMLSelectElement).disabled).toBe(true);
	});

	it("explains an empty environment and a disabled engine", async () => {
		replies["GET /api/telemetry/behavior/findings"] = { body: { data: { findings: [], enabled: true, canManage: false, securityVisible: true } } };
		const { unmount } = render(<BehaviorPage />);
		expect(await screen.findByText("Nothing unusual right now.")).toBeTruthy();
		unmount();
		replies["GET /api/telemetry/behavior/findings"] = { body: { data: { findings: [], enabled: false, canManage: false, securityVisible: true } } };
		render(<BehaviorPage />);
		expect(await screen.findByText("The behavior engine is off for this organization.")).toBeTruthy();
	});

	it("shows the server's error with a retry", async () => {
		replies["GET /api/telemetry/behavior/findings"] = { status: 403, body: { err: "Your role does not allow this." } };
		render(<BehaviorPage />);
		expect(await screen.findByText("Your role does not allow this.")).toBeTruthy();
		replies["GET /api/telemetry/behavior/findings"] = { body: { data: { findings: [], enabled: true, canManage: false, securityVisible: true } } };
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByText("Nothing unusual right now.")).toBeTruthy();
	});

	it("reloads when the project or environment changes", async () => {
		const { rerender } = render(<BehaviorPage />);
		await screen.findByText("Error rate spiked in checkout");
		const before = fetchMock.mock.calls.length;
		mockStore.project = { current: { id: "p2" }, currentEnvironment: "staging" };
		await act(async () => rerender(<BehaviorPage />));
		await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before));
	});
});

describe("the command view panel", () => {
	const item = (patch: Record<string, unknown> = {}) => ({ ...finding(), projectId: "p1", projectName: "Shop", environment: "production", ...patch });

	it("lists findings, narrowed by app and severity, and opens one in its project", async () => {
		replies["GET /api/command/behavior"] = {
			body: { data: { generatedAt: "", items: [item(), item({ id: "f2", entity: "search", severity: "warning" })], truncated: false, visible: true, projects: [] } },
		};
		const onOpen = jest.fn();
		render(<BehaviorPart url="/api/command/behavior" resetKey="org-1" filters={{ app: "", severity: "critical" }} onOpen={onOpen} />);
		fireEvent.click(await screen.findByRole("button", { name: "Error rate spiked in checkout" }));
		expect(screen.queryByText("Error rate spiked in search")).toBeNull();
		expect(onOpen).toHaveBeenCalledWith({ projectId: "p1", environment: "production", databaseConfigId: "cfg_a" }, "/telemetry/behavior?finding=f1");
	});

	it("says when nothing is unusual, and when the caller may not see it", async () => {
		replies["GET /api/command/behavior"] = { body: { data: { generatedAt: "", items: [], truncated: false, visible: true, projects: [] } } };
		const { unmount } = render(<BehaviorPart url="/api/command/behavior" resetKey="org-1" filters={{ app: "", severity: "all" }} onOpen={jest.fn()} />);
		expect(await screen.findByText("No app is behaving unusually.")).toBeTruthy();
		unmount();
		replies["GET /api/command/behavior"] = { status: 403, body: { err: "Your role does not allow this." } };
		render(<BehaviorPart url="/api/command/behavior" resetKey="org-1" filters={{ app: "", severity: "all" }} onOpen={jest.fn()} />);
		expect(await screen.findByText("Your role does not allow this.")).toBeTruthy();
	});
});
