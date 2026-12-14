/** @jest-environment jsdom */
// SHIELD: Rex panel — opens from the header button and ⌘J/Ctrl+J and closes
// again; the context chip shows what is shared and can be removed; the off
// and budget-spent states say so and block asking; the question carries ids
// only; and "Ask Rex about this" registers on the detail side panel.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import RexPanel, { contextChipLabel } from "@/components/(playground)/rex-panel/rex-panel";
import RexPanelHost, { isRexShortcut } from "@/components/(playground)/rex-panel/rex-panel-host";
import { getRexPanelState, openRexPanel, resetRexPanel } from "@/components/(playground)/rex-panel/rex-panel-store";
import { ASK_REX_ACTION_ID, registerAskRexAction } from "@/components/(playground)/rex-panel/ask-rex-action";
import AskRexButton from "@/components/(playground)/rex-panel/ask-rex-button";
import DetailSidePanel from "@/components/(playground)/detail-panel/detail-side-panel";
import { ChatHeaderButton } from "@/components/(playground)/chat/chat-floating-button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getQueryActions } from "@/lib/platform/filter-query/actions";
import * as en from "@/constants/messages/en";

const SPAN = "a1b2c3d4e5f60718";
let mockPath = "/telemetry/problems/cm3abc";
let mockSearch = "tr=7D";
jest.mock("next/navigation", () => ({
	usePathname: () => mockPath,
	useSearchParams: () => new URLSearchParams(mockSearch),
	useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));
jest.mock("react-markdown", () => ({ __esModule: true, default: ({ children }: { children: string }) => <div>{children}</div> }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (extra?: Record<string, string>) => ({ ...(extra || {}) }) }));
jest.mock("@/components/(playground)/demo/demo-banner", () => ({ useDemoSnapshot: () => null }));

Object.defineProperty(HTMLElement.prototype, "scrollTo", { writable: true, value: jest.fn() });

type Sent = { url: string; body: Record<string, unknown> | null };
let sent: Sent[] = [];
let panelState = "ready";
let messageStatus = 200;

function stream(text: string) {
	const chunks = [new TextEncoder().encode(`${JSON.stringify({ type: "delta", text })}\n`)];
	return { getReader: () => ({ read: async () => (chunks.length ? { done: false, value: chunks.shift() } : { done: true, value: undefined }) }) };
}

beforeEach(() => {
	resetRexPanel();
	mockPath = "/telemetry/problems/cm3abc";
	mockSearch = "tr=7D";
	sent = [];
	panelState = "ready";
	messageStatus = 200;
	window.history.replaceState(null, "", mockPath);
	global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		sent.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
		if (url === "/api/chat/panel") return { ok: true, json: async () => ({ data: { state: panelState, contentAllowed: false } }) } as Response;
		if (url === "/api/chat/conversation") return { ok: true, json: async () => ({ data: "conv-9" }) } as Response;
		if (url === "/api/chat/message") {
			if (messageStatus !== 200) return { ok: false, status: messageStatus, text: async () => JSON.stringify({ err: en.REX_PANEL_BUDGET_SPENT, state: "budget" }) } as unknown as Response;
			return { ok: true, status: 200, body: stream("The root cause is checkout.") } as unknown as Response;
		}
		throw new Error(`unexpected fetch ${url}`);
	}) as jest.Mock;
});

const key = (init: KeyboardEventInit) => act(() => {
	window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
});

describe("opening and closing", () => {
	it("opens and closes with ⌘J and Ctrl+J, and closes on Escape and the close button", async () => {
		render(<RexPanelHost />);
		expect(screen.queryByRole("dialog", { name: en.REX_PANEL_LABEL })).toBeNull();
		key({ key: "j", metaKey: true });
		expect(await screen.findByRole("dialog", { name: en.REX_PANEL_LABEL })).toBeInTheDocument();
		key({ key: "j", metaKey: true });
		expect(screen.queryByRole("dialog", { name: en.REX_PANEL_LABEL })).toBeNull();
		key({ key: "J", ctrlKey: true });
		const dialog = await screen.findByRole("dialog", { name: en.REX_PANEL_LABEL });
		fireEvent.keyDown(dialog, { key: "Escape" });
		expect(screen.queryByRole("dialog")).toBeNull();
		act(() => openRexPanel());
		fireEvent.click(await screen.findByRole("button", { name: en.REX_PANEL_CLOSE }));
		expect(screen.queryByRole("dialog")).toBeNull();
	});

	it("leaves ⌘K and other keys alone", () => {
		expect(isRexShortcut(new KeyboardEvent("keydown", { key: "k", metaKey: true }))).toBe(false);
		expect(isRexShortcut(new KeyboardEvent("keydown", { key: "j" }))).toBe(false);
		expect(isRexShortcut(new KeyboardEvent("keydown", { key: "j", metaKey: true, shiftKey: true }))).toBe(false);
	});

	it("opens from the header button instead of leaving the page", async () => {
		render(
			<TooltipProvider>
				<ChatHeaderButton />
				<RexPanel />
			</TooltipProvider>
		);
		fireEvent.click(screen.getByRole("link", { name: en.CHAT_ASK_OTTER }));
		expect(await screen.findByRole("dialog", { name: en.REX_PANEL_LABEL })).toBeInTheDocument();
	});
});

describe("the context chip", () => {
	it("shows the page, item and time range, sends ids only, and can be removed", async () => {
		render(<RexPanel />);
		act(() => openRexPanel());
		const chip = await screen.findByTestId("rex-context-chip");
		expect(chip).toHaveTextContent(en.REX_PANEL_ITEM_LABELS.problem);
		expect(chip).toHaveTextContent(en.REX_PANEL_TIME_LABELS["7D"]);

		const input = await screen.findByLabelText(en.REX_PANEL_PLACEHOLDER);
		await waitFor(() => expect(input).not.toBeDisabled());
		fireEvent.change(input, { target: { value: "Why did this start?" } });
		fireEvent.click(screen.getByRole("button", { name: en.REX_PANEL_SEND }));
		expect(await screen.findByText("The root cause is checkout.")).toBeInTheDocument();
		const message = sent.find((s) => s.url === "/api/chat/message")!.body!;
		expect(message).toMatchObject({ conversationId: "conv-9", content: "Why did this start?", surface: "panel" });
		expect(message.context).toEqual({ page: { path: "/telemetry/problems/cm3abc" }, clauses: [], time: { type: "7D" }, item: { kind: "problem", id: "cm3abc" } });
		expect(screen.getByRole("link", { name: en.REX_PANEL_OPEN_IN_CHAT })).toHaveAttribute("href", "/chat?id=conv-9");

		fireEvent.click(screen.getByRole("button", { name: en.REX_PANEL_REMOVE_CONTEXT }));
		expect(screen.queryByTestId("rex-context-chip")).toBeNull();
		expect(screen.getByText(en.REX_PANEL_NOT_SHARING)).toBeInTheDocument();
		fireEvent.change(input, { target: { value: "And now?" } });
		fireEvent.click(screen.getByRole("button", { name: en.REX_PANEL_SEND }));
		await waitFor(() => expect(sent.filter((s) => s.url === "/api/chat/message")).toHaveLength(2));
		expect(sent.filter((s) => s.url === "/api/chat/message")[1].body!.context).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: en.REX_PANEL_SHARE_AGAIN }));
		expect(screen.getByTestId("rex-context-chip")).toBeInTheDocument();
	});

	it("withholds filter values that could carry content when the environment does not share content", async () => {
		mockPath = "/telemetry";
		mockSearch = `tab=logs&fq=${encodeURIComponent(JSON.stringify([["field", "body", "contains", "card 4111"]]))}`;
		render(<RexPanel />);
		act(() => openRexPanel());
		expect(await screen.findByText(en.REX_PANEL_CONTENT_WITHHELD)).toBeInTheDocument();
		const input = await screen.findByLabelText(en.REX_PANEL_PLACEHOLDER);
		await waitFor(() => expect(input).not.toBeDisabled());
		fireEvent.change(input, { target: { value: "What is failing?" } });
		fireEvent.click(screen.getByRole("button", { name: en.REX_PANEL_SEND }));
		await waitFor(() => expect(sent.some((s) => s.url === "/api/chat/message")).toBe(true));
		expect(JSON.stringify(sent.find((s) => s.url === "/api/chat/message")!.body)).not.toContain("4111");
	});

	it("names the item in words a person reads", () => {
		expect(contextChipLabel({ page: { path: "/telemetry" }, clauses: [{ scope: "field", key: "service", op: "is", values: ["a"] }], time: { type: "24H" }, item: { kind: "span", id: SPAN } })).toBe(
			`Telemetry · ${en.REX_PANEL_ITEM_LABELS.span} ${SPAN.slice(0, 12)}… · ${en.REX_PANEL_FILTER_COUNT(1)} · ${en.REX_PANEL_TIME_LABELS["24H"]}`
		);
	});
});

describe("when Rex may not answer", () => {
	it.each([
		["disabled", en.REX_PANEL_OFF],
		["budget", en.REX_PANEL_BUDGET_SPENT],
		["hourly_cap", en.REX_PANEL_HOURLY_CAP],
		["no_provider", en.REX_PANEL_NO_PROVIDER],
	])("says so when %s, and blocks asking", async (state, text) => {
		panelState = state;
		render(<RexPanel />);
		act(() => openRexPanel());
		expect(await screen.findByText(text)).toBeInTheDocument();
		expect(screen.getByLabelText(en.REX_PANEL_PLACEHOLDER)).toBeDisabled();
	});

	it("switches to the budget notice when the budget runs out mid-conversation", async () => {
		messageStatus = 429;
		render(<RexPanel />);
		act(() => openRexPanel());
		const input = await screen.findByLabelText(en.REX_PANEL_PLACEHOLDER);
		await waitFor(() => expect(input).not.toBeDisabled());
		fireEvent.change(input, { target: { value: "Why?" } });
		fireEvent.click(screen.getByRole("button", { name: en.REX_PANEL_SEND }));
		expect(await screen.findByTestId("rex-panel-notice")).toHaveTextContent(en.REX_PANEL_BUDGET_SPENT);
		expect(input).toBeDisabled();
	});
});

describe("Ask Rex entry points", () => {
	const query = { clauses: [], time: { type: "24H" as const }, signal: "logs" as const };

	it("registers on the detail side panel, ids only, and removes itself", () => {
		const open = jest.fn();
		const remove = registerAskRexAction(open);
		const record = { rowId: "42", Body: "secret body", ServiceName: "checkout" };
		const actions = getQueryActions("detail-panel", { query, record });
		const action = actions.find((a) => a.id === ASK_REX_ACTION_ID)!;
		expect(action.label).toBe(en.REX_PANEL_ASK_ABOUT_THIS);
		expect(getQueryActions("filter-bar", { query, record }).some((a) => a.id === ASK_REX_ACTION_ID)).toBe(false);
		expect(getQueryActions("detail-panel", { query, record: { Body: "no id" } }).some((a) => a.id === ASK_REX_ACTION_ID)).toBe(false);
		action.run({ query, record });
		expect(open).toHaveBeenCalledWith({ item: { kind: "log", id: "42", service: "checkout" }, query });
		expect(JSON.stringify(open.mock.calls[0])).not.toContain("secret body");
		remove();
		expect(getQueryActions("detail-panel", { query, record }).some((a) => a.id === ASK_REX_ACTION_ID)).toBe(false);
	});

	it("shows in the detail side panel's action slot and opens the panel about the record", () => {
		const remove = registerAskRexAction();
		render(<DetailSidePanel open title="row" tabs={[{ id: "body", label: "Body", content: <p>x</p> }]} onClose={() => {}} query={query} record={{ rowId: "42" }} />);
		fireEvent.click(screen.getByRole("button", { name: en.REX_PANEL_ASK_ABOUT_THIS }));
		expect(getRexPanelState()).toMatchObject({ open: true, selection: { item: { kind: "log", id: "42" }, query } });
		remove();
	});

	it("opens from a page's own Ask Rex button", () => {
		render(<AskRexButton item={{ kind: "slo", id: "cm3slo" }} />);
		fireEvent.click(screen.getByRole("button", { name: en.REX_PANEL_OPEN }));
		expect(getRexPanelState()).toMatchObject({ open: true, selection: { item: { kind: "slo", id: "cm3slo" } } });
	});
});
