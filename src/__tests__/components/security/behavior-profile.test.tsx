/**
 * @jest-environment jsdom
 *
 * SHIELD: behavior profiles — the admin screen (Security → Rules → RASP →
 * Behavior) and the novel_behavior event actions: the state reads Learning
 * (day N of M) / Enforcing, known-bad shapes wait for review, every row
 * drills down to its events, shapes ending in `*` say "starts with", each
 * action posts one decision, history undoes through the queue, a reader
 * sees everything disabled, and loading, empty and failed reads say so.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import getMessage from "@/constants/messages";
import type { BehaviorProfileResponse } from "@/lib/security/rasp/behavior";

jest.mock("@/store", () => ({ useRootStore: (selector: unknown) => (selector === "ping" ? "success" : { id: "p1" }) }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: "ping" }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: "project" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

import BehaviorProfilePanel from "@/components/(playground)/security/rasp/behavior-profile";
import BehaviorEventActions from "@/components/(playground)/security/rasp/behavior-event-actions";

const m = getMessage();
const T = "2026-11-20T10:00:00.000Z";
const data = (over: Partial<BehaviorProfileResponse> = {}): BehaviorProfileResponse => ({
	app: "orders-api",
	saved: true,
	state: { mode: "block", learningDays: 14, relearnDays: 3, blockCategories: ["process"], learningStartedAt: T, learningUntil: T, profileBuiltAt: T, profileVersion: 4, appVersion: "1.5.0", relearnVersion: "", relearnUntil: null, droppedShapes: 0, lastReportAt: T },
	phase: { phase: "enforcing", mode: "block" },
	signedMode: "block",
	entries: [
		{ id: "ckentry0000000000000001", route: "/orders/:id", category: "process", shape: "git", status: "allowed", source: "learned", sourceVersion: "", count: 12, firstSeen: T, lastSeen: T, createdAt: T, knownBad: null },
		{ id: "ckentry0000000000000002", route: "*", category: "file", shape: "read:/app/templates/*", status: "allowed", source: "manual", sourceVersion: "", count: 0, firstSeen: null, lastSeen: null, createdAt: T, knownBad: null },
		{ id: "ckentry0000000000000003", route: "/orders/:id", category: "module", shape: "zod", status: "allowed", source: "relearned", sourceVersion: "1.6.0", count: 2, firstSeen: T, lastSeen: T, createdAt: T, knownBad: null },
		{ id: "ckentry0000000000000004", route: "/x", category: "process", shape: "curl", status: "review", source: "known_bad", sourceVersion: "", count: 1, firstSeen: T, lastSeen: T, createdAt: T, knownBad: "network_tool" },
	],
	novel: [{ route: "-", category: "outbound", shape: "evil.example.com:443", count: 3, firstSeen: T, lastSeen: T, firstVersion: "1.5.0", knownBad: null }],
	signedShapes: 3,
	novelTruncated: false,
	history: [{ id: "ckdecision000000000000001", op: "learn", key: null, count: 3, review: 1, truncated: 0, version: null, note: null, decidedAt: T, decidedBy: null }],
	canManage: true,
	...over,
});

let calls: { url: string; body: unknown }[] = [];
const serve = (profile: () => unknown, ok = true) => {
	calls = [];
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		if (init?.method === "POST") {
			calls.push({ url, body: JSON.parse(String(init.body)) });
			return { ok: true, status: 201, json: async () => ({ data: { decision: { id: "x" } } }) };
		}
		return { ok, status: ok ? 200 : 500, json: async () => (ok ? { data: profile() } : { err: m.RASP_BEHAVIOR_LOAD_FAILED }) };
	}) as unknown as typeof fetch;
};

describe("the behavior profile screen", () => {
	it("asks for an app when none is chosen", () => {
		serve(() => data());
		render(<BehaviorProfilePanel app="" />);
		expect(screen.getByText(m.RASP_BEHAVIOR_CHOOSE_APP)).toBeInTheDocument();
	});

	it("shows loading, then a failed read with Retry", async () => {
		serve(() => data(), false);
		render(<BehaviorProfilePanel app="orders-api" />);
		expect(screen.getByText(m.RASP_BEHAVIOR_LOADING)).toBeInTheDocument();
		expect(await screen.findByText(m.RASP_BEHAVIOR_LOAD_FAILED)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.RASP_BEHAVIOR_RETRY })).toBeInTheDocument();
	});

	it("shows an off app with Start learning and empty lists", async () => {
		serve(() => data({ saved: false, phase: { phase: "off" }, signedMode: "off", entries: [], novel: [], history: [], signedShapes: 0, state: { ...data().state, mode: "off", profileBuiltAt: null } }));
		render(<BehaviorProfilePanel app="orders-api" />);
		expect(await screen.findByTestId("behavior-phase")).toHaveTextContent(m.RASP_BEHAVIOR_PHASE_OFF);
		expect(screen.getByText(m.RASP_BEHAVIOR_PROFILE_EMPTY)).toBeInTheDocument();
		expect(screen.getByText(m.RASP_BEHAVIOR_HISTORY_EMPTY)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.RASP_BEHAVIOR_START }));
		await waitFor(() => expect(calls[0]?.body).toMatchObject({ app: "orders-api", op: "start", settings: { mode: "monitor", learningDays: 14 } }));
	});

	it("reads Learning (day N of M) while learning", async () => {
		serve(() => data({ phase: { phase: "learning", day: 3, days: 14 }, signedMode: "learn", state: { ...data().state, profileBuiltAt: null } }));
		render(<BehaviorProfilePanel app="orders-api" />);
		expect(await screen.findByTestId("behavior-phase")).toHaveTextContent(m.RASP_BEHAVIOR_PHASE_LEARNING(3, 14));
		expect(screen.getByText(m.RASP_BEHAVIOR_NOVEL_TITLE_LEARNING)).toBeInTheDocument();
	});

	it("lists review items, new shapes and the profile, with drill-downs, sources and starts-with", async () => {
		serve(() => data());
		render(<BehaviorProfilePanel app="orders-api" />);
		expect(await screen.findByTestId("behavior-phase")).toHaveTextContent(m.RASP_BEHAVIOR_PHASE_ENFORCING(m.RASP_BEHAVIOR_MODE_LABELS.block));
		const review = screen.getByRole("region", { name: new RegExp(m.RASP_BEHAVIOR_REVIEW_TITLE) });
		expect(within(review).getByText("curl")).toBeInTheDocument();
		expect(within(review).getByText(m.RASP_BEHAVIOR_KNOWN_BAD_LABELS.network_tool)).toBeInTheDocument();
		const list = screen.getByRole("region", { name: m.RASP_BEHAVIOR_PROFILE_TITLE });
		expect(within(list).getByText(m.RASP_BEHAVIOR_SOURCE_LABEL("relearned", "1.6.0"))).toBeInTheDocument();
		expect(within(list).getByText(m.RASP_BEHAVIOR_PREFIX_BADGE)).toBeInTheDocument();
		expect(within(list).getByText("read:/app/templates/")).toBeInTheDocument();
		expect(within(list).getByText(m.RASP_BEHAVIOR_WHOLE_APP)).toBeInTheDocument();
		const gitRow = within(list).getByText("git").closest("tr") as HTMLElement;
		expect(within(gitRow).getByRole("link", { name: m.RASP_BEHAVIOR_EVENTS })).toHaveAttribute("href", "/security/rasp?app=orders-api&attack=novel_behavior&rule=behavior.process&shape=git");
		const novel = screen.getByRole("region", { name: m.RASP_BEHAVIOR_NOVEL_TITLE });
		expect(within(novel).getByText(m.RASP_BEHAVIOR_OUTSIDE_REQUESTS)).toBeInTheDocument();
		expect(screen.getByText(m.RASP_BEHAVIOR_HISTORY_LEARNED(3, 1, 0))).toBeInTheDocument();
	});

	it("posts one decision per action and undoes through the queue", async () => {
		serve(() => data());
		render(<BehaviorProfilePanel app="orders-api" />);
		const novel = await screen.findByRole("region", { name: m.RASP_BEHAVIOR_NOVEL_TITLE });
		fireEvent.click(within(novel).getByRole("button", { name: m.RASP_BEHAVIOR_APPROVE }));
		await waitFor(() => expect(calls[0]).toEqual({ url: "/api/app-security/rasp/behavior-profile/decisions", body: { app: "orders-api", op: "approve", route: "-", category: "outbound", shape: "evil.example.com:443" } }));
		expect(await screen.findByText(m.RASP_BEHAVIOR_SAVED)).toBeInTheDocument();

		const list = screen.getByRole("region", { name: m.RASP_BEHAVIOR_PROFILE_TITLE });
		const gitRow = within(list).getByText("git").closest("tr") as HTMLElement;
		fireEvent.click(within(gitRow).getByRole("button", { name: m.RASP_BEHAVIOR_DENY }));
		await waitFor(() => expect(calls[1]?.body).toMatchObject({ op: "deny", category: "process", shape: "git" }));
		fireEvent.click(within(gitRow).getByRole("button", { name: m.RASP_BEHAVIOR_REMOVE }));
		await waitFor(() => expect(calls[2]?.body).toEqual({ app: "orders-api", op: "remove", entryId: "ckentry0000000000000001" }));

		fireEvent.change(screen.getByLabelText(m.RASP_BEHAVIOR_MANUAL_SHAPE), { target: { value: "lodash/*" } });
		fireEvent.change(screen.getByLabelText(m.RASP_BEHAVIOR_MANUAL_CATEGORY), { target: { value: "module" } });
		fireEvent.click(screen.getByRole("button", { name: m.RASP_BEHAVIOR_MANUAL_ADD }));
		await waitFor(() => expect(calls[3]?.body).toEqual({ app: "orders-api", op: "manual", category: "module", route: "*", shape: "lodash/*", list: "profile" }));

		fireEvent.click(screen.getByRole("button", { name: m.RASP_BEHAVIOR_UNDO }));
		await waitFor(() => expect(calls[4]?.url).toBe("/api/app-security/rasp/queue/decisions/ckdecision000000000000001/undo"));
	});

	it("saves mode and block categories", async () => {
		serve(() => data());
		render(<BehaviorProfilePanel app="orders-api" />);
		await screen.findByTestId("behavior-phase");
		fireEvent.change(screen.getByLabelText(m.RASP_BEHAVIOR_MODE_LABEL), { target: { value: "monitor" } });
		fireEvent.click(screen.getByLabelText(m.RASP_BEHAVIOR_CATEGORY_LABELS.file));
		fireEvent.click(screen.getByRole("button", { name: m.RASP_BEHAVIOR_SAVE }));
		await waitFor(() => expect(calls[0]?.body).toEqual({ app: "orders-api", op: "settings", settings: { mode: "monitor", learningDays: 14, relearnDays: 3, blockCategories: ["process", "file"] } }));
	});

	it("is read-only for someone who cannot manage policies", async () => {
		serve(() => data({ canManage: false }));
		render(<BehaviorProfilePanel app="orders-api" />);
		expect(await screen.findByText(m.RASP_BEHAVIOR_CANNOT_MANAGE)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.RASP_BEHAVIOR_SAVE })).toBeDisabled();
		for (const b of screen.getAllByRole("button", { name: m.RASP_BEHAVIOR_APPROVE })) expect(b).toBeDisabled();
		expect(screen.getByRole("button", { name: m.RASP_BEHAVIOR_UNDO })).toBeDisabled();
	});
});

describe("the novel_behavior event actions", () => {
	it("approves the shape on the event's route, or denies it", async () => {
		serve(() => data());
		render(<BehaviorEventActions app="orders-api" rule="behavior.process" route="/orders/:id" shape="curl" />);
		expect(screen.getByRole("link", { name: m.RASP_BEHAVIOR_OPEN_PROFILE })).toHaveAttribute("href", "/security/rules?tab=settings&section=rasp&raspTab=behavior&app=orders-api");
		fireEvent.click(screen.getByRole("button", { name: m.RASP_BEHAVIOR_APPROVE }));
		await waitFor(() => expect(calls[0]?.body).toEqual({ app: "orders-api", op: "approve", category: "process", route: "/orders/:id", shape: "curl" }));
		expect(await screen.findByText(m.RASP_BEHAVIOR_EVENT_APPROVED)).toBeInTheDocument();
	});

	it("offers no Deny for SQL (never blocks) and uses - outside requests", async () => {
		serve(() => data());
		render(<BehaviorEventActions app="orders-api" rule="behavior.sql" route="" shape="select:3f2a9c1b4d5e6f70" />);
		expect(screen.queryByRole("button", { name: m.RASP_BEHAVIOR_DENY })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: m.RASP_BEHAVIOR_APPROVE }));
		await waitFor(() => expect(calls[0]?.body).toMatchObject({ route: "-", category: "sql" }));
	});

	it("renders nothing for a rule that is not a behavior category", () => {
		const { container } = render(<BehaviorEventActions app="orders-api" rule="sqli.userinput" route="/x" shape="x" />);
		expect(container).toBeEmptyDOMElement();
	});
});
