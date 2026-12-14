/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import LiveNodeSheet, { type LiveNodeOpen } from "@/components/(playground)/traffic/live-node-sheet";
import type { LiveNodeDetail } from "@/lib/platform/traffic/live-shared";
import { getData } from "@/utils/api";

// Double-clicking a node on the live map opens its sheet; a call, violation or
// session in it opens the span detail in place, on top of the node sheet.

const push = jest.fn();
jest.mock("next/navigation", () => ({
	usePathname: () => "/traffic",
	useRouter: () => ({ push, replace: jest.fn() }),
	useSearchParams: () => new URLSearchParams(),
}));
jest.mock("@/utils/api", () => ({ getData: jest.fn() }));
// The trace view itself is covered elsewhere; this stands in for it with the props it was given.
jest.mock("@/components/(playground)/observability/trace-detail-page", () => ({
	TraceDetailView: ({
		spanId,
		navigationRows,
		navigationTotal,
		onSpanChange,
		extraActions,
	}: {
		spanId: string;
		navigationRows?: Array<{ spanId: string }>;
		navigationTotal?: number;
		onSpanChange?: (id: string) => void;
		extraActions?: React.ReactNode;
	}) => {
		const rows = navigationRows ?? [];
		const i = rows.findIndex((r) => r.spanId === spanId);
		return (
			<div data-testid="span-detail" data-span={spanId} data-total={navigationTotal}>
				<button type="button" disabled={i <= 0} onClick={() => onSpanChange?.(rows[i - 1].spanId)}>
					prev
				</button>
				<button type="button" disabled={i < 0 || i >= rows.length - 1} onClick={() => onSpanChange?.(rows[i + 1].spanId)}>
					next
				</button>
				{extraActions}
			</div>
		);
	},
}));

const mockGetData = getData as jest.Mock;

function detail(overrides: Partial<LiveNodeDetail> = {}): LiveNodeDetail {
	return {
		ref: { type: "agent", sourceId: "db-a", environment: "production", service: "claude-code" },
		window: "5m",
		bucketSeconds: 10,
		summary: { calls: 3, errors: 0, traces: 1, p50Ms: 5, p95Ms: 9, inputTokens: 0, outputTokens: 0, cost: 0, firstSeenMs: 1, lastSeenMs: 2 },
		timeline: [],
		counterparts: [],
		operations: [],
		recent: [
			{ timestampMs: 3_000, name: "llm.turn", counterpart: "gpt", subject: "", durationMs: 4, error: false, spanId: "span-1", traceId: "t-1", projectName: "Alpha", isCurrentProject: true },
			{ timestampMs: 2_000, name: "tool.call", counterpart: "Bash", subject: "ls -la src", durationMs: 4, error: false, spanId: "span-2", traceId: "t-1", projectName: "Alpha", isCurrentProject: true },
			{ timestampMs: 1_000, name: "remote.call", counterpart: "db", subject: "", durationMs: 4, error: false, spanId: "span-x", traceId: "t-9", projectName: "Beta", isCurrentProject: false },
		],
		sources: [{ projectName: "Alpha", ok: true }],
		...overrides,
	};
}

const agentNode: LiveNodeOpen = {
	ref: { type: "agent", sourceId: "db-a", environment: "production", service: "claude-code" },
	title: "claude-code",
	subtitle: "Agent",
	isCurrentProject: true,
	projectName: "Alpha",
};

async function openSheet(data: LiveNodeDetail, node: LiveNodeOpen = agentNode, onClose = jest.fn()) {
	mockGetData.mockResolvedValue({ data });
	render(<LiveNodeSheet node={node} liveWindow="5m" onClose={onClose} />);
	await waitFor(() => expect(screen.getByText("llm.turn")).toBeInTheDocument());
}

const detailSheet = () => screen.findByTestId("span-detail");

beforeEach(() => {
	mockGetData.mockReset();
	push.mockReset();
});

describe("LiveNodeSheet span detail", () => {
	it("opens the span detail for a recent call, with that span id", async () => {
		await openSheet(detail());
		fireEvent.click(screen.getByRole("button", { name: "Show details for llm.turn" }));
		expect((await detailSheet()).getAttribute("data-span")).toBe("span-1");
	});

	it("opens from the keyboard too", async () => {
		await openSheet(detail());
		fireEvent.keyDown(screen.getByRole("button", { name: "Show details for tool.call" }), { key: "Enter" });
		expect((await detailSheet()).getAttribute("data-span")).toBe("span-2");
	});

	it("does not open a call from another project, and says where it is", async () => {
		await openSheet(detail());
		expect(screen.queryByRole("button", { name: "Show details for remote.call" })).toBeNull();
		const row = screen.getByText("remote.call").closest("tr")!;
		expect(row.getAttribute("title")).toBe("This is in Beta. Switch to that project in the header to open it.");
		fireEvent.click(row);
		await new Promise((r) => setTimeout(r, 20));
		expect(screen.queryByTestId("span-detail")).toBeNull();
	});

	it("steps through the list it was opened from with prev and next, never into another project", async () => {
		await openSheet(detail());
		fireEvent.click(screen.getByRole("button", { name: "Show details for llm.turn" }));
		const sheet = await detailSheet();
		expect(sheet.getAttribute("data-total")).toBe("2");
		fireEvent.click(within(sheet).getByText("next"));
		await waitFor(() => expect(screen.getByTestId("span-detail").getAttribute("data-span")).toBe("span-2"));
		expect(within(screen.getByTestId("span-detail")).getByText("next")).toBeDisabled();
		fireEvent.click(within(screen.getByTestId("span-detail")).getByText("prev"));
		await waitFor(() => expect(screen.getByTestId("span-detail").getAttribute("data-span")).toBe("span-1"));
	});

	// SHIELD: workspace isolation — /traffic is Security's: the trace opens in Security's own explorer.
	it("keeps the plain link to the trace, in Security's trace explorer, in a new tab", async () => {
		await openSheet(detail());
		const links = screen.getAllByRole("link", { name: "Open the trace page in a new tab" });
		expect(links).toHaveLength(2);
		expect(links[0].getAttribute("href")).toBe("/security/traces?selected=span-1");
		expect(links[0].getAttribute("target")).toBe("_blank");
	});

	it("offers no full screen into Engineering's trace page: the sheet is the detail", async () => {
		await openSheet(detail());
		fireEvent.click(screen.getByRole("button", { name: "Show details for llm.turn" }));
		expect(within(await detailSheet()).queryByText("Full screen")).toBeNull();
	});

	it("closes the detail on Esc and leaves the node sheet open", async () => {
		const onClose = jest.fn();
		await openSheet(detail(), agentNode, onClose);
		fireEvent.click(screen.getByRole("button", { name: "Show details for llm.turn" }));
		const sheet = await detailSheet();
		fireEvent.keyDown(sheet, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("span-detail")).toBeNull());
		expect(screen.getByText("llm.turn")).toBeInTheDocument();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("opens a violation in the current project, and not one elsewhere", async () => {
		const node: LiveNodeOpen = {
			...agentNode,
			violations: [
				{ id: "v1", timestampMs: 1, source: "guard", category: "credential", severity: "critical", action: "block", from: "", to: "", originName: "", projectName: "Alpha", isCurrentProject: true, spanId: "span-v", eventId: "" },
				{ id: "v2", timestampMs: 1, source: "guard", category: "pii", severity: "warning", action: "", from: "", to: "", originName: "", projectName: "Beta", isCurrentProject: false, spanId: "span-w", eventId: "" },
			],
		};
		await openSheet(detail(), node);
		expect(screen.queryByRole("button", { name: "Open the pii violation" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Open the credential violation" }));
		expect((await detailSheet()).getAttribute("data-span")).toBe("span-v");
	});

	it("shows the switch-project hint for an agent in another project", async () => {
		await openSheet(
			detail({ recent: detail().recent.map((r) => ({ ...r, isCurrentProject: false, projectName: "Beta" })) }),
			{ ...agentNode, isCurrentProject: false, projectName: "Beta" }
		);
		expect(screen.getByText("This agent is in Beta. Switch to that project in the header to open it.")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Show details for/ })).toBeNull();
	});
});

describe("LiveNodeSheet sessions", () => {
	const session = {
		sessionId: "abcdef1234567890",
		vendor: "claude-code",
		user: "ryan@example.com",
		model: "claude-fable-5-1",
		startedMs: Date.parse("2026-09-29T10:00:00Z"),
		lastSeenMs: Date.parse("2026-09-29T10:05:00Z"),
		durationMs: 300_000,
		outcome: "abandoned_with_change",
		cost: 1.25,
		totalTokens: 1000,
		spanId: "root-1",
		traceId: "t-1",
		projectName: "Alpha",
		isCurrentProject: true,
	};

	it("lists the sessions behind the agent and opens one on its root span", async () => {
		await openSheet(detail({ sessions: [session, { ...session, sessionId: "fedcba0987654321", spanId: "root-2", outcome: "unknown", user: "" }] }));
		expect(screen.getByText("Sessions · 2")).toBeInTheDocument();
		expect(screen.getByText("abcdef12")).toBeInTheDocument();
		expect(screen.getByText("ryan@example.com")).toBeInTheDocument();
		expect(screen.getByText("abandoned with change")).toBeInTheDocument();
		expect(screen.getByText("In progress")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Show details for claude-code session fedcba09" }));
		const sheet = await detailSheet();
		expect(sheet.getAttribute("data-span")).toBe("root-2");
		expect(sheet.getAttribute("data-total")).toBe("2");
	});

	it("does not open a session in another project", async () => {
		await openSheet(detail({ sessions: [{ ...session, isCurrentProject: false, projectName: "Beta" }] }));
		expect(screen.queryByRole("button", { name: /session abcdef12/ })).toBeNull();
	});

	it("says when there are no sessions in the window", async () => {
		await openSheet(detail({ sessions: [] }));
		expect(screen.getByText("No coding sessions in this window.")).toBeInTheDocument();
	});

	it("hides the section when the role can't view coding agents", async () => {
		await openSheet(detail());
		expect(screen.queryByText(/^Sessions/)).toBeNull();
	});

	it("asks the node endpoint, not a second API, for the sessions", async () => {
		await openSheet(detail({ sessions: [session] }));
		expect(mockGetData).toHaveBeenCalledTimes(1);
		expect(mockGetData.mock.calls[0][0].url).toBe("/api/traffic/live/node?window=5m&type=agent&source=db-a&env=production&service=claude-code");
	});
});

// SHIELD: live drill-down — a violation without a span opens its event, a
// counterpart narrows the calls to it, and a call says what it acted on.
describe("LiveNodeSheet drill-down", () => {
	const guardViolation = (over: Record<string, unknown> = {}) => ({
		id: "db-a:guard:e1",
		timestampMs: 1,
		source: "guard" as const,
		category: "sensitive_file",
		severity: "warning",
		action: "warn",
		from: "",
		to: "",
		originName: "",
		projectName: "Alpha",
		isCurrentProject: true,
		spanId: "",
		eventId: "e1",
		...over,
	});

	it("opens a hook's guard event in place, by its event id", async () => {
		await openSheet(detail(), { ...agentNode, violations: [guardViolation()] });
		fireEvent.click(screen.getByRole("button", { name: "Open the sensitive_file violation" }));
		await waitFor(() =>
			expect(mockGetData).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/compliance/guard-events/detail", body: JSON.stringify({ eventId: "e1" }) }))
		);
	});

	it("links a sequence-policy event to the Violations feed, which opens it", async () => {
		const id = "0123456789abcdef0123456789abcdef";
		await openSheet(detail(), { ...agentNode, violations: [guardViolation({ source: "policy", category: "exfil", eventId: id })] });
		expect(screen.queryByRole("button", { name: "Open the exfil violation" })).toBeNull();
		expect(screen.getByRole("link", { name: "Open in Violations" }).getAttribute("href")).toBe(`/detections/violations?violation=${id}`);
	});

	it("opens nothing for an event in another project", async () => {
		await openSheet(detail(), { ...agentNode, violations: [guardViolation({ isCurrentProject: false, projectName: "Beta" })] });
		expect(screen.queryByRole("button", { name: "Open the sensitive_file violation" })).toBeNull();
		expect(screen.queryByRole("link", { name: "Open in Violations" })).toBeNull();
	});

	it("narrows the calls to one counterpart, and shows all again", async () => {
		await openSheet(detail({ counterparts: [{ kind: "tool", name: "Bash", calls: 42, errors: 0, projectName: "Alpha" }] }));
		fireEvent.click(screen.getByRole("button", { name: "Show only the calls with Bash" }));
		await waitFor(() => expect(screen.getByText("Only calls with Bash")).toBeInTheDocument());
		const urls = () => mockGetData.mock.calls.map(([arg]) => String(arg.url));
		await waitFor(() => expect(urls().some((u) => u.includes("via_kind=tool") && u.includes("via_name=Bash"))).toBe(true));
		// Narrowed, a counterpart no longer narrows again.
		expect(screen.queryByRole("button", { name: "Show only the calls with Bash" })).toBeNull();
		const before = mockGetData.mock.calls.length;
		fireEvent.click(screen.getByRole("button", { name: "Show all" }));
		await waitFor(() => expect(mockGetData.mock.calls.length).toBeGreaterThan(before));
		expect(urls().at(-1)).not.toContain("via_kind");
	});

	it("does not narrow a target's callers", async () => {
		await openSheet(detail({ counterparts: [{ kind: "agent", name: "claude-code", calls: 4, errors: 0, projectName: "Alpha" }] }), {
			...agentNode,
			ref: { type: "target", kind: "tool", target: "Bash" },
		});
		expect(screen.queryByRole("button", { name: "Show only the calls with claude-code" })).toBeNull();
	});

	it("shows what a call acted on under its operation", async () => {
		await openSheet(detail());
		expect(screen.getByText("ls -la src")).toBeInTheDocument();
	});
});
