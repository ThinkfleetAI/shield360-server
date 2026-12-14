/**
 * @jest-environment jsdom
 *
 * SHIELD: transports — one transport's page: the prompt diff, the policy
 * diff, the timeline, the steps the server offers, the self-approval note,
 * an Auditor's read-only view, and the read-only demo (every step shown,
 * disabled, with the "Read-only demo" tooltip).
 */
import { render, screen } from "@testing-library/react";
import TransportDetail from "@/components/(playground)/compliance/transports/transport-detail";
import { DemoProvider } from "@/components/(playground)/demo/demo-banner";
import getMessage from "@/constants/messages";

const mockState: { data: unknown } = { data: null };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ data: mockState.data, error: null, fireRequest: jest.fn(), isLoading: false, isFetched: true, reset: jest.fn() }),
}));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

const m = getMessage();
const ID = "ctransport0000000000000005";

function detail(extra: Record<string, unknown> = {}) {
	return {
		transport: {
			id: ID,
			reference: "TR-0005",
			title: "Support assistant v8 and stricter guardrails",
			description: "Promote the change running in staging.",
			status: "submitted",
			sourceDatabaseConfigId: "cfg_stg",
			targetDatabaseConfigId: "cfg_prod",
			sourceEnvironment: "staging",
			targetEnvironment: "production",
			requesterUserId: "u_eng",
			approverUserId: null,
			releasedByUserId: null,
			rolledBackByUserId: null,
			decisionReason: "",
			rollbackReason: "",
			submittedAt: "2026-10-13T12:00:00.000Z",
			decidedAt: null,
			releasedAt: null,
			rolledBackAt: null,
			createdAt: "2026-10-13T11:00:00.000Z",
			updatedAt: "2026-10-13T12:00:00.000Z",
			items: [
				{
					id: "i1",
					artifactType: "prompt",
					artifactKey: "support-assistant",
					artifactName: "support-assistant",
					fromVersion: "7.0.0",
					toVersion: "8.0.0",
					before: { version: "7.0.0", text: "Answer from the knowledge base.", pinned: true },
					after: { version: "8.0.0", text: "Answer from the knowledge base.\\nRefunds over $500 go to a person.", pinned: true },
				},
				{
					id: "i2",
					artifactType: "enforcement_policy",
					artifactKey: "enforcement-overrides",
					artifactName: "Guardrail and enforcement policy",
					fromVersion: "#aaaaaaa",
					toVersion: "#bbbbbbb",
					before: { overrides: {} },
					after: { overrides: { gatewayInjectionMode: "block" } },
				},
			],
			releaseLog: [],
			events: [
				{ id: "e1", action: "create", fromStatus: null, toStatus: "draft", actorUserId: "u_eng", createdAt: "2026-10-13T11:00:00.000Z" },
				{ id: "e2", action: "submit", fromStatus: "draft", toStatus: "submitted", actorUserId: "u_eng", createdAt: "2026-10-13T12:00:00.000Z" },
			],
		},
		nextActions: ["approve", "reject"],
		names: { u_eng: "Sam Engineer" },
		canManage: true,
		own: false,
		auditor: false,
		...extra,
	};
}

const show = () => render(<TransportDetail id={ID} onChanged={jest.fn()} onClose={jest.fn()} />);

describe("transport detail", () => {
	it("shows the prompt line diff, the policy diff and the timeline", () => {
		mockState.data = detail();
		show();
		const diff = screen.getByTestId("transport-prompt-diff");
		expect(diff.textContent).toContain("+ Refunds over $500 go to a person.");
		expect(screen.getByText("gatewayInjectionMode")).toBeTruthy();
		expect(screen.getByTestId("transport-timeline").textContent).toContain(m.TRANSPORT_EVENT_LABELS.submit);
		expect(screen.getByText(/Requested by Sam Engineer/)).toBeTruthy();
	});

	it("offers the steps the server allows", () => {
		mockState.data = detail();
		show();
		expect(screen.getByTestId("transport-action-approve")).toHaveProperty("disabled", false);
		expect(screen.getByTestId("transport-action-reject")).toHaveProperty("disabled", true);
		expect(screen.queryByTestId("transport-action-release")).toBeNull();
	});

	it("tells a manager they cannot approve their own transport", () => {
		mockState.data = detail({ nextActions: ["withdraw"], own: true });
		show();
		expect(screen.queryByTestId("transport-action-approve")).toBeNull();
		mockState.data = detail({ nextActions: [], own: true });
		show();
		expect(screen.getByTestId("transport-self-approval").textContent).toContain(m.TRANSPORT_SELF_APPROVAL);
	});

	it("gives an Auditor no steps and no impact panel", () => {
		mockState.data = detail({ nextActions: [], auditor: true, canManage: false });
		show();
		expect(screen.queryByTestId("transport-actions")).toBeNull();
		expect(screen.queryByText(m.TRANSPORT_UI_IMPACT_LOADING)).toBeNull();
	});

	it("shows every step disabled with the read-only tooltip in the demo", () => {
		mockState.data = detail();
		render(
			<DemoProvider snapshot={{ signUpUrl: "https://example.test/sign-up" }}>
				<TransportDetail id={ID} onChanged={jest.fn()} onClose={jest.fn()} />
			</DemoProvider>
		);
		expect(screen.getByTestId("transport-action-approve")).toHaveProperty("disabled", true);
		const wrappers = screen.getAllByTestId("demo-read-only");
		expect(wrappers.length).toBe(2);
		for (const w of wrappers) expect(w.getAttribute("title")).toBe(m.DEMO_READ_ONLY_HINT);
	});
});
