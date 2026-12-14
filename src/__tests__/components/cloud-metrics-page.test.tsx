/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as en from "@/constants/messages/en";
import type { ConnectionView } from "@/lib/platform/cloud-metrics/crud";

// SHIELD: cloud metrics — the Cloud page: loading, refused, empty and
// read-only states; the connection dialog (add, edit, test, start); each
// connection's states (setup, paused, waiting, failed with its fix, a
// service with nothing to read); charts per service; and Save as dashboard,
// which links to a dashboard already saved instead of saving another.

jest.mock("next/navigation", () => ({ useRouter: () => ({ replace: jest.fn(), push: jest.fn() }), usePathname: () => "/telemetry/cloud", useSearchParams: () => new URLSearchParams() }));
jest.mock("@/components/common/code-block", () => ({ __esModule: true, default: ({ code }: { code: string }) => <pre>{code}</pre> }));
jest.mock("@/components/(playground)/query-dashboards/use-panel-data", () => ({ usePanelData: () => ({ state: { status: "loading" }, retry: jest.fn() }) }));

let mockLoad: unknown = { state: "loading" };
const mockApi = jest.fn();
const mockUpdate = jest.fn();
jest.mock("@/components/(playground)/alerts/parts", () => ({
	...jest.requireActual("@/components/(playground)/alerts/parts"),
	useAlertsData: () => [mockLoad, jest.fn(), mockUpdate],
	alertsApi: (...args: unknown[]) => mockApi(...args),
}));

const mockList = jest.fn();
const mockCreate = jest.fn();
jest.mock("@/components/(playground)/query-dashboards/api", () => ({
	listDashboards: (...args: unknown[]) => mockList(...args),
	createDashboard: (...args: unknown[]) => mockCreate(...args),
}));

import CloudMetricsPage from "@/components/(playground)/cloud-metrics/cloud-metrics-page";

const PRINCIPAL = "arn:aws:iam::111122223333:role/console";
const ROLE = "arn:aws:iam::123456789012:role/Shield360CloudMetrics";
const EXTERNAL_ID = "shield360-p-0123456789abcdef01234567";

const connection = (over: Partial<ConnectionView> = {}): ConnectionView => ({
	id: "cloud-metrics:1",
	cloud: "aws",
	name: "Prod AWS",
	environment: "production",
	enabled: true,
	status: "active",
	settings: { regions: "us-east-1", services: "ec2,rds", externalId: EXTERNAL_ID, syncMinutes: "15", roleArn: ROLE },
	secrets: { secretAccessKey: false },
	lastPull: { at: new Date(Date.now() - 4 * 60_000).toISOString(), ok: true, message: "120 points from 3 resources.", points: 120, resources: 3, byService: { ec2: 2, rds: 1 }, errors: [] },
	createdAt: null,
	...over,
});

const ready = (connections: ConnectionView[], canManage = true) => {
	mockLoad = { state: "ready", data: { connections, awsPrincipalArn: PRINCIPAL, canManage } };
};

const dialog = () => screen.getByTestId("cloud-connection-dialog");

/** Renders the page and lets the saved-dashboards list settle. */
async function renderPage() {
	let view!: ReturnType<typeof render>;
	await act(async () => {
		view = render(<CloudMetricsPage />);
	});
	return view;
}

beforeEach(() => {
	mockApi.mockReset();
	mockUpdate.mockReset();
	mockCreate.mockReset();
	mockList.mockReset().mockResolvedValue({ ok: true, data: { dashboards: [], canCreate: true, canEdit: true, canDelete: true } });
});

describe("page states", () => {
	it("shows loading, refused and the read-only empty state", async () => {
		mockLoad = { state: "loading" };
		const first = render(<CloudMetricsPage />);
		expect(screen.getByText(en.ALERTS_LOADING)).toBeTruthy();
		first.unmount();
		mockLoad = { state: "forbidden", message: "No." };
		const second = render(<CloudMetricsPage />);
		expect(screen.getByText("No.")).toBeTruthy();
		second.unmount();
		ready([], false);
		await renderPage();
		expect(screen.getByText(en.CLOUD_METRICS_EMPTY_READ_ONLY)).toBeTruthy();
		expect(screen.getByTestId("cloud-read-only")).toBeTruthy();
		// The add button is there but disabled, with the reason above.
		expect(screen.getByRole("button", { name: en.CLOUD_METRICS_ADD }).hasAttribute("disabled") || screen.getByRole("button", { name: en.CLOUD_METRICS_ADD }).getAttribute("aria-disabled") === "true").toBe(true);
		expect(screen.queryByText(en.CLOUD_METRICS_CONNECT_CLOUD("AWS"))).toBeNull();
	});

	it("opens the dialog on the cloud picked from the empty state", async () => {
		ready([]);
		await renderPage();
		fireEvent.click(screen.getByText(en.CLOUD_METRICS_CONNECT_CLOUD(en.CLOUD_METRICS_CLOUD_NAMES.azure)));
		const azure = within(dialog()).getByRole("radio", { name: new RegExp(en.CLOUD_METRICS_CLOUD_NAMES.azure) });
		expect(azure.getAttribute("aria-checked")).toBe("true");
		// Azure needs its subscriptions before the next step.
		expect(within(dialog()).getByText(en.CLOUD_METRICS_NEXT).closest("button")?.hasAttribute("disabled")).toBe(true);
	});
});

describe("connection dialog", () => {
	it("adds an AWS connection: create paused, role with its external ID, test with a fix, then start", async () => {
		ready([]);
		const created = connection({ enabled: false, status: "disabled", lastPull: null, settings: { regions: "us-east-1", services: "ec2,rds,lambda,alb,sqs,dynamodb", externalId: EXTERNAL_ID, syncMinutes: "15" } });
		const withRole = { ...created, settings: { ...created.settings, roleArn: ROLE } };
		mockApi.mockImplementation(async (url: string, init?: RequestInit) => {
			const body = init?.body ? JSON.parse(String(init.body)) : {};
			if (url === "/api/telemetry/cloud" && init?.method === "POST") return created;
			if (url.endsWith("/test")) return { ok: false, message: "ec2 (us-east-1): User: arn:aws:sts::123456789012:assumed-role/x is not authorized to perform: cloudwatch:GetMetricData" };
			if (init?.method === "PATCH" && body.enabled === true) return { ...withRole, enabled: true, status: "active" };
			if (init?.method === "PATCH") return withRole;
			throw new Error(`unexpected ${url}`);
		});
		await renderPage();
		fireEvent.click(screen.getByRole("button", { name: en.CLOUD_METRICS_ADD }));
		fireEvent.click(within(dialog()).getByText(en.CLOUD_METRICS_NEXT));
		// Services: AWS saves now so the trust policy can name the external ID.
		expect(within(dialog()).getByText(en.CLOUD_METRICS_SERVICES)).toBeTruthy();
		await act(async () => {
			fireEvent.click(within(dialog()).getByText(en.CLOUD_METRICS_CREATE_CONTINUE));
		});
		const post = mockApi.mock.calls.find(([url, init]) => url === "/api/telemetry/cloud" && init?.method === "POST");
		expect(JSON.parse(post[1].body)).toMatchObject({ cloud: "aws", name: "AWS", settings: { regions: "us-east-1" } });
		expect(JSON.parse(post[1].body).settings.roleArn).toBeUndefined();
		expect(mockUpdate).toHaveBeenCalled();

		// Access: the trust policy names Shield360's principal and this connection's external ID.
		expect(within(dialog()).getByText(new RegExp(EXTERNAL_ID))).toBeTruthy();
		expect(within(dialog()).getAllByText(/cloudwatch:GetMetricData/).length).toBeGreaterThan(0);
		expect(within(dialog()).getByText(en.CLOUD_METRICS_NEXT).closest("button")?.hasAttribute("disabled")).toBe(true);
		fireEvent.change(within(dialog()).getByLabelText(new RegExp(en.CLOUD_METRICS_AWS_ROLE_ARN)), { target: { value: ROLE } });
		await act(async () => {
			fireEvent.click(within(dialog()).getByText(en.CLOUD_METRICS_NEXT));
		});
		const patch = mockApi.mock.calls.find(([, init]) => init?.method === "PATCH");
		expect(JSON.parse(patch[1].body).settings.roleArn).toBe(ROLE);

		// Test: the failure names the missing permission and the policy that adds it.
		await act(async () => {
			fireEvent.click(within(dialog()).getByText(en.CLOUD_METRICS_TEST));
		});
		expect(within(dialog()).getByText(en.CLOUD_METRICS_FIX_TITLE("aws_permission", "cloudwatch:GetMetricData"))).toBeTruthy();
		expect(within(dialog()).getByText(/put-role-policy --role-name Shield360CloudMetrics/)).toBeTruthy();

		await act(async () => {
			fireEvent.click(within(dialog()).getByText(en.CLOUD_METRICS_START));
		});
		expect(mockApi.mock.calls.some(([, init]) => init?.method === "PATCH" && JSON.parse(String(init.body)).enabled === true)).toBe(true);
		expect(screen.queryByTestId("cloud-connection-dialog")).toBeNull();
	});

	it("edits a connection prefilled, on any step, and saves only on change", async () => {
		const c = connection();
		ready([c]);
		mockApi.mockResolvedValue({ ...c, name: "Production AWS" });
		await renderPage();
		fireEvent.click(screen.getByRole("button", { name: en.CLOUD_METRICS_EDIT }));
		expect(within(dialog()).getByText(en.CLOUD_METRICS_EDIT_TITLE("Prod AWS"))).toBeTruthy();
		const name = within(dialog()).getByLabelText(new RegExp(`^${en.CLOUD_METRICS_NAME}`)) as HTMLInputElement;
		expect(name.value).toBe("Prod AWS");
		// The cloud cannot change; every step can be opened.
		expect(within(dialog()).getByRole("radio", { name: new RegExp(en.CLOUD_METRICS_CLOUD_NAMES.gcp) }).hasAttribute("disabled")).toBe(true);
		const save = () => within(dialog()).getByText(en.CLOUD_METRICS_SAVE_CLOSE).closest("button")!;
		expect(save().hasAttribute("disabled")).toBe(true);
		fireEvent.change(name, { target: { value: "Production AWS" } });
		fireEvent.click(within(dialog()).getByRole("button", { name: new RegExp(en.CLOUD_METRICS_STEP_LABEL.access) }));
		expect(within(dialog()).getByDisplayValue(ROLE)).toBeTruthy();
		await act(async () => {
			fireEvent.click(save());
		});
		const [url, init] = mockApi.mock.calls[0];
		expect(url).toBe("/api/telemetry/cloud/cloud-metrics%3A1");
		expect(JSON.parse(init.body)).toMatchObject({ name: "Production AWS", settings: { roleArn: ROLE, services: "ec2,rds" } });
		expect(screen.queryByTestId("cloud-connection-dialog")).toBeNull();
	});
});

describe("connection states", () => {
	it("asks to finish setup for an AWS connection without its role", async () => {
		ready([connection({ enabled: false, status: "disabled", lastPull: null, settings: { regions: "us-east-1", externalId: EXTERNAL_ID } })]);
		await renderPage();
		expect(screen.getByText(en.CLOUD_METRICS_HEALTH.setup)).toBeTruthy();
		fireEvent.click(screen.getByText(en.CLOUD_METRICS_FINISH_SETUP));
		// Straight to the access step, with the trust policy.
		expect(within(dialog()).getByText(new RegExp(EXTERNAL_ID))).toBeTruthy();
	});

	it("says when the first pull happens and offers Pull now", async () => {
		const waiting = connection({ lastPull: null });
		ready([waiting]);
		mockApi.mockResolvedValue({ outcome: { ok: true, message: "120 points from 3 resources." }, connection: connection() });
		await renderPage();
		expect(screen.getByText(en.CLOUD_METRICS_WAITING_BODY(15))).toBeTruthy();
		expect(screen.queryAllByTestId("cloud-chart")).toHaveLength(0);
		await act(async () => {
			fireEvent.click(within(screen.getByTestId("cloud-state-waiting")).getByText(en.CLOUD_METRICS_PULL_NOW));
		});
		expect(mockApi).toHaveBeenCalledWith("/api/telemetry/cloud/cloud-metrics%3A1/pull", expect.objectContaining({ method: "POST" }));
		expect(screen.getByText(en.CLOUD_METRICS_PULLED("120 points from 3 resources."))).toBeTruthy();
	});

	it("offers to start a paused connection that never pulled, and keeps charts for one paused later", async () => {
		ready([connection({ enabled: false, status: "disabled", lastPull: null })]);
		const first = render(<CloudMetricsPage />);
		expect(screen.getByText(en.CLOUD_METRICS_PAUSED_NEVER_BODY)).toBeTruthy();
		expect(screen.getByText(en.CLOUD_METRICS_START)).toBeTruthy();
		first.unmount();
		ready([connection({ enabled: false, status: "disabled" })]);
		await renderPage();
		expect(screen.getByText(en.CLOUD_METRICS_PAUSED_BODY)).toBeTruthy();
		expect(screen.getAllByTestId("cloud-chart").length).toBeGreaterThan(0);
	});

	it("shows a failed pull's missing permission with the exact policy", async () => {
		ready([
			connection({
				status: "error",
				lastPull: { at: new Date().toISOString(), ok: false, message: "ec2 (us-east-1): AccessDenied: not authorized to perform: cloudwatch:GetMetricData", errors: ["ec2 (us-east-1): AccessDenied: not authorized to perform: cloudwatch:GetMetricData", "rds (us-east-1): AccessDenied: not authorized to perform: cloudwatch:GetMetricData"] },
			}),
		]);
		await renderPage();
		expect(screen.getByText(en.CLOUD_METRICS_HEALTH.error)).toBeTruthy();
		const fixes = screen.getAllByTestId("cloud-fix");
		expect(fixes).toHaveLength(1);
		expect(within(fixes[0]).getByText(en.CLOUD_METRICS_FIX_TITLE("aws_permission", "cloudwatch:GetMetricData"))).toBeTruthy();
		expect(within(fixes[0]).getByText(en.CLOUD_METRICS_FIX_WHERE("ec2 (us-east-1), rds (us-east-1)"))).toBeTruthy();
		expect(within(fixes[0]).getByText(/"cloudwatch:GetMetricData"/)).toBeTruthy();
	});

	it("explains how to turn on Container Insights when EKS had nothing to read", async () => {
		ready([connection({ settings: { ...connection().settings, services: "eks,ec2" }, lastPull: { at: new Date().toISOString(), ok: true, message: "ok", points: 10, resources: 1, byService: { eks: 0, ec2: 1 }, errors: [] } })]);
		await renderPage();
		expect(screen.getByText(en.CLOUD_METRICS_FIX_TITLE("aws_container_insights", null))).toBeTruthy();
		expect(screen.getByText(/amazon-cloudwatch-observability/)).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: /Amazon EKS/ }));
		expect(screen.getByTestId("cloud-service-empty")).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: /Amazon EC2/ }));
		expect(screen.getAllByTestId("cloud-chart")).toHaveLength(4);
	});

	it("charts each service on the page, each opening its query", async () => {
		ready([connection()]);
		await renderPage();
		expect(screen.getByRole("tab", { name: /Amazon EC2/ }).getAttribute("aria-selected")).toBe("true");
		expect(screen.getByText("CPU utilization")).toBeTruthy();
		expect(screen.getAllByText(en.QD_OPEN_IN_QUERY).length).toBe(4);
		fireEvent.click(screen.getByRole("tab", { name: /Amazon RDS/ }));
		expect(screen.getAllByTestId("cloud-chart")).toHaveLength(6);
		expect(screen.getByText("Database connections")).toBeTruthy();
	});

	it("gives a read-only role the data and no change controls", async () => {
		ready([connection()], false);
		mockList.mockResolvedValue({ ok: true, data: { dashboards: [], canCreate: false, canEdit: false, canDelete: false } });
		await renderPage();
		expect(screen.getByText(en.CLOUD_METRICS_READ_ONLY)).toBeTruthy();
		expect(screen.queryByRole("button", { name: en.CLOUD_METRICS_EDIT })).toBeNull();
		expect(screen.queryByRole("button", { name: en.CLOUD_METRICS_MENU("Prod AWS") })).toBeNull();
		expect(screen.getAllByTestId("cloud-chart").length).toBeGreaterThan(0);
	});

	it("disconnects only after the confirm", async () => {
		ready([connection()]);
		mockApi.mockResolvedValue({ ok: true });
		await renderPage();
		fireEvent.click(screen.getByRole("button", { name: en.CLOUD_METRICS_MENU("Prod AWS") }));
		fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(en.CLOUD_METRICS_DISCONNECT) }));
		expect(mockApi).not.toHaveBeenCalled();
		const confirm = await screen.findByRole("alertdialog");
		await act(async () => {
			fireEvent.click(within(confirm).getByText(en.CLOUD_METRICS_DISCONNECT));
		});
		expect(mockApi).toHaveBeenCalledWith("/api/telemetry/cloud/cloud-metrics%3A1", { method: "DELETE" });
	});
});

describe("save as dashboard", () => {
	it("saves the service's charts for this account and keeps a link to the saved dashboard", async () => {
		ready([connection()]);
		mockCreate.mockResolvedValue({ ok: true, data: { id: "dash-1", title: "Amazon EC2 · Prod AWS (cloud metrics)", workspace: "engineering", description: "", panels: 4, starter: false, version: 1, updatedAt: "" } });
		await renderPage();
		const button = await screen.findByRole("button", { name: en.CLOUD_METRICS_SAVE_DASHBOARD });
		await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
		await act(async () => {
			fireEvent.click(button);
		});
		const [workspace, board] = mockCreate.mock.calls[0];
		expect(workspace).toBe("engineering");
		expect(board.title).toBe(en.CLOUD_METRICS_DASHBOARD_TITLE("Amazon EC2", "Prod AWS"));
		expect(board.definition.panels[0].query.queries[0].expr).toContain('{account="123456789012"}');
		const link = within(screen.getByTestId("cloud-saved-dashboard")).getByRole("link");
		expect(link.getAttribute("href")).toBe("/telemetry/dashboards?board=dash-1");
		expect(screen.queryByRole("button", { name: en.CLOUD_METRICS_SAVE_DASHBOARD })).toBeNull();
	});

	it("links to a dashboard already saved for the service instead of saving another", async () => {
		ready([connection()]);
		mockList.mockResolvedValue({ ok: true, data: { dashboards: [{ id: "old", title: "Amazon EC2 (cloud metrics)" }], canCreate: true, canEdit: true, canDelete: true } });
		await renderPage();
		const saved = await screen.findByTestId("cloud-saved-dashboard");
		expect(within(saved).getByRole("link").getAttribute("href")).toBe("/telemetry/dashboards?board=old");
		expect(screen.queryByRole("button", { name: en.CLOUD_METRICS_SAVE_DASHBOARD })).toBeNull();
		expect(mockCreate).not.toHaveBeenCalled();
	});

	it("explains why a role that cannot create dashboards cannot save", async () => {
		ready([connection()]);
		mockList.mockResolvedValue({ ok: true, data: { dashboards: [], canCreate: false, canEdit: false, canDelete: false } });
		await renderPage();
		expect(await screen.findByText(en.CLOUD_METRICS_SAVE_DASHBOARD_DENIED)).toBeTruthy();
	});
});
