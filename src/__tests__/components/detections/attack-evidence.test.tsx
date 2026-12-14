/** @jest-environment jsdom */
/**
 * SHIELD: attack evidence — the security event's Evidence tab: the input and
 * the operation it reached with the input marked when they were kept; when
 * not, that payloads are not kept and where an admin turns that on; Edge's
 * matched rules and inputs; and the client's other attempts in order, each
 * opening its own event.
 */
import { render, screen, within } from "@testing-library/react";
import AttackEvidence from "@/components/(playground)/detections/attack-evidence";
import getMessage from "@/constants/messages";
import { markOperation } from "@/lib/security/event-replay/evidence";
import type { AttackAttempt, SecurityEventReplay } from "@/lib/security/event-replay/shared";

jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

const m = getMessage();
const ID = "0123456789abcdef0123456789abcdef";

const rasp = {
	attack: "sql_injection",
	rule: "sqli.userinput",
	decision: "blocked",
	mode: "block",
	sink: "pg.query",
	source: "request",
	inputKey: "query.id",
	route: "/api/orders/:id",
	method: "GET",
	framework: "express",
	cve: "",
	configVersion: "v1",
	language: "node",
	target: "",
	count: 1,
	snippet: "1 OR 1=1",
	payload: "1 OR 1=1 -- [api_key:fp_1a2b3c4d]",
	operation: "SELECT * FROM orders WHERE id = 1 OR 1=1 -- [api_key:fp_1a2b3c4d]",
	location: "src/routes/orders.ts:42",
};

const attempt = (over: Partial<AttackAttempt>): AttackAttempt => ({
	source: "rasp",
	id: "f".repeat(32),
	at: "2026-11-07T09:59:31.000Z",
	app: "shop",
	attack: "path_traversal",
	rule: "path.traversal",
	decision: "monitored",
	sink: "fs.readFile",
	inputKey: "query.file",
	method: "GET",
	route: "/download",
	payload: "../../etc/passwd",
	current: false,
	...over,
});

const replay = (over: Partial<SecurityEventReplay> = {}, raspOver: Record<string, unknown> = {}): SecurityEventReplay => ({
	event: { source: "rasp", eventId: ID, app: "shop", occurredAt: "2026-11-07T10:00:00.500Z", traceId: "", rasp: { ...rasp, ...raspOver }, ai: null },
	request: { link: "none", traceId: "", steps: [] },
	session: null,
	hidden: [],
	clientIps: false,
	storesContent: true,
	partial: false,
	attempts: { by: "client", truncated: false, items: [attempt({}), attempt({ source: "rasp", id: ID, at: "2026-11-07T10:00:00.500Z", attack: "sql_injection", rule: "sqli.userinput", decision: "blocked", payload: "1 OR 1=1", current: true })] },
	...over,
});

describe("payload evidence", () => {
	it("shows the input and the operation, with the input marked in it", () => {
		render(<AttackEvidence data={replay()} />);
		expect(screen.getByTestId("attack-evidence-payload").textContent).toBe(rasp.payload);
		const op = screen.getByTestId("attack-evidence-operation");
		expect(op.textContent).toBe(rasp.operation);
		expect(op.querySelector("mark")?.textContent).toBe(rasp.payload);
		expect(screen.getByText("query.id")).toBeTruthy();
		expect(screen.getByText("src/routes/orders.ts:42")).toBeTruthy();
		expect(screen.queryByTestId("attack-evidence-not_kept")).toBeNull();
	});

	it("says payloads are not kept, and links to Data retention, when the environment does not store content", () => {
		render(<AttackEvidence data={replay({ storesContent: false }, { payload: null, operation: null, snippet: null })} />);
		const notice = screen.getByTestId("attack-evidence-not_kept");
		expect(notice.textContent).toContain(m.ATTACK_EVIDENCE.NOT_KEPT);
		expect(screen.getByTestId("attack-evidence-retention-link").getAttribute("href")).toBe("/settings/data-retention");
		expect(screen.queryByTestId("attack-evidence-payload")).toBeNull();
		expect(screen.queryByTestId("attack-evidence-operation")).toBeNull();
		// The safe facts are still shown.
		expect(screen.getByText("pg.query")).toBeTruthy();
		expect(screen.getByText("query.id")).toBeTruthy();
	});

	it("says no payload was sent when content is stored but none came", () => {
		render(<AttackEvidence data={replay({}, { payload: null, operation: null })} />);
		expect(screen.getByTestId("attack-evidence-not_sent").textContent).toContain(m.ATTACK_EVIDENCE.NOT_SENT);
	});

	it("shows Edge's matched rules and inputs for an Edge event", () => {
		const waf = {
			row: { time: "2026-11-07 10:00:00", traceId: ID, spanId: "s", service: "edge", decision: "blocked", route: "", app: "shop", requestId: "rq", method: "POST", serverAddress: "shop.example.com", statusCode: 403, ruleIds: ["942100"], attacks: ["sqli"], mode: "block", blockingRule: "949110", host: "", namespace: "", pod: "", rule: "waf.matched", category: "waf", path: "/api", score: 10, threshold: 5, paranoia: 1, targets: ["ARGS:id"], clientNetwork: "", clientIp: "", clientKind: "", allowlisted: false, feed: "", rateLimitRule: "" },
			matches: [],
		} as unknown as NonNullable<SecurityEventReplay["event"]["waf"]>;
		render(<AttackEvidence data={replay({ event: { source: "waf", eventId: ID, app: "shop", occurredAt: "2026-11-07T10:00:00.000Z", traceId: ID, rasp: null, ai: null, waf } })} />);
		expect(screen.getByText("ARGS:id")).toBeTruthy();
		expect(screen.getByText("942100")).toBeTruthy();
		expect(screen.getByText(m.ATTACK_EVIDENCE.EDGE_NO_VALUE)).toBeTruthy();
	});
});

describe("other attempts", () => {
	it("lists the client's attempts in order, each opening its own event, this one marked", () => {
		render(<AttackEvidence data={replay()} />);
		const rows = within(screen.getByTestId("attack-attempts")).getAllByTestId("attack-attempt");
		expect(rows).toHaveLength(2);
		expect(rows[0].textContent).toContain("../../etc/passwd");
		expect(within(rows[0]).getByText(m.ATTACK_EVIDENCE.OPEN).closest("a")?.getAttribute("href")).toContain(`/detections/event/${"f".repeat(32)}?source=rasp`);
		expect(rows[1].textContent).toContain(m.ATTACK_EVIDENCE.THIS_EVENT);
	});

	it("says why attempts are not listed", () => {
		const { rerender } = render(<AttackEvidence data={replay({ attempts: { reason: "hidden" } })} />);
		expect(screen.getByText(m.ATTACK_EVIDENCE.ATTEMPTS_HIDDEN)).toBeTruthy();
		rerender(<AttackEvidence data={replay({ attempts: { reason: "no_client" } })} />);
		expect(screen.getByText(m.ATTACK_EVIDENCE.ATTEMPTS_NO_CLIENT)).toBeTruthy();
		rerender(<AttackEvidence data={replay({ attempts: { by: "client", truncated: false, items: [attempt({ current: true })] } })} />);
		expect(screen.getByText(m.ATTACK_EVIDENCE.ATTEMPTS_NONE)).toBeTruthy();
	});
});

describe("markOperation", () => {
	it("marks every place the input appears, and a cut input without its marker", () => {
		expect(markOperation("a X b X", "X")).toEqual([
			{ text: "a ", hit: false },
			{ text: "X", hit: true },
			{ text: " b ", hit: false },
			{ text: "X", hit: true },
		]);
		expect(markOperation("SELECT abc", "abc [truncated]").some((p) => p.hit)).toBe(true);
		expect(markOperation("SELECT 1", "zzz")).toEqual([{ text: "SELECT 1", hit: false }]);
		expect(markOperation("SELECT 1", null)).toEqual([{ text: "SELECT 1", hit: false }]);
	});
});
