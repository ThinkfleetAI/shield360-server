/** @jest-environment jsdom */
import { render, screen, waitFor } from "@testing-library/react";
import FindingResponse from "@/components/(playground)/analyst/finding-response";
import getMessage from "@/constants/messages";
import type { FindingResponseView } from "@/lib/platform/analyst/response";
import type { FindingView } from "@/lib/platform/analyst/types";

// SHIELD: Respond on a finding: what the server says the viewer may do, and nothing else.

jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => ({ fireRequest: jest.fn(), isLoading: false }) }));
const mockApi = jest.fn();
jest.mock("@/components/(playground)/alerts/parts", () => ({ alertsApi: (...a: unknown[]) => mockApi(...a) }));

const m = getMessage();
const finding = { id: "f1", alertEventId: "a1" } as FindingView;
const addresses: NonNullable<FindingResponseView["addresses"]> = {
	actors: [
		{ address: "203.0.113.7", kind: "scanner", events: 21, lastSeen: "2026-11-06 15:29:00.123456789", blocked: false },
		{ address: "203.0.113.8", kind: "bot", events: 3, lastSeen: "2026-11-06 15:20:00", blocked: true },
	],
	failed: false,
	enrolledEdge: true,
	from: "2026-11-06T14:00:00.000Z",
	to: "2026-11-06T15:35:00.000Z",
};

beforeEach(() => mockApi.mockReset());

it("lists the clients with a block for each, and undo for one already blocked", async () => {
	mockApi.mockResolvedValue({ addresses, attack: null });
	render(<FindingResponse finding={finding} />);
	expect(await screen.findByText("203.0.113.7")).toBeInTheDocument();
	expect(mockApi).toHaveBeenCalledWith("/api/analyst/findings/f1/response");
	expect(screen.getByRole("button", { name: m.EDGE_BLOCK_IP })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: m.EDGE_UNBLOCK })).toBeInTheDocument();
	expect(screen.queryByText(m.ANALYST_RESPONSE_NOT_ENROLLED)).toBeNull();
});

it("says a block will not be enforced when no Edge is enrolled", async () => {
	mockApi.mockResolvedValue({ addresses: { ...addresses, enrolledEdge: false }, attack: null });
	render(<FindingResponse finding={finding} />);
	expect(await screen.findByText(m.ANALYST_RESPONSE_NOT_ENROLLED)).toBeInTheDocument();
});

it("offers the attack's rule", async () => {
	mockApi.mockResolvedValue({ addresses: null, attack: { app: "base316", attack: "deception", rule: "deception.hit", route: "/wp-admin", source: "app", decisionId: null } });
	render(<FindingResponse finding={finding} />);
	expect(await screen.findByRole("button", { name: m.EDGE_ATTACK_BLOCK(m.RASP_ATTACK_LABELS.deception, "base316") })).toBeInTheDocument();
});

it("says why there is no client to block", async () => {
	mockApi.mockResolvedValue({ addresses: { ...addresses, actors: [] }, attack: null });
	render(<FindingResponse finding={finding} />);
	expect(await screen.findByText(m.ANALYST_RESPONSE_NO_ACTORS)).toBeInTheDocument();
});

it("shows nothing when the role can do nothing, or the finding has no alert", async () => {
	mockApi.mockResolvedValue({ addresses: null, attack: null });
	const { container, rerender } = render(<FindingResponse finding={finding} />);
	await waitFor(() => expect(mockApi).toHaveBeenCalled());
	expect(container).toBeEmptyDOMElement();
	mockApi.mockClear();
	rerender(<FindingResponse finding={{ ...finding, id: "f2", alertEventId: null }} />);
	expect(mockApi).not.toHaveBeenCalled();
	expect(container).toBeEmptyDOMElement();
});
