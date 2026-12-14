/**
 * @jest-environment node
 *
 * SHIELD: GET/POST /api/cases/<id>/investigation: bad ids, malformed JSON and
 * oversized questions refused, a read-only organization refused, refusals
 * passed on with their status, the caller's own environment, and an audit
 * record that never carries what was asked. Who may call it is the route
 * wrapper's: cases.read and cases.manage.
 */
const mockRequest = jest.fn();
const mockView = jest.fn();
const mockAudit = jest.fn();
const mockReadOnly = jest.fn();
const mockSession = jest.fn();

jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (key: string, handler: (...a: unknown[]) => unknown) => Object.assign((...a: unknown[]) => handler(...a), { accessKey: key }),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: (...a: unknown[]) => mockReadOnly(...a) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: () => mockSession() }));
jest.mock("@/lib/platform/cases/routes", () => ({
	auditCase: (...a: unknown[]) => mockAudit(...a),
	failed: () => Response.json({ err: "failed" }, { status: 500 }),
}));
jest.mock("@/lib/platform/analyst/case-investigation/queue", () => ({ requestCaseInvestigation: (...a: unknown[]) => mockRequest(...a) }));
jest.mock("@/lib/platform/analyst/case-investigation/view", () => ({ caseInvestigationView: (...a: unknown[]) => mockView(...a) }));

import { GET, POST } from "@/app/api/cases/[id]/investigation/route";

const ID = "case00000000000000000000001";
const context = (id = ID) => ({ params: { id } });
const post = (body: string) => new Request(`http://x/api/cases/${ID}/investigation`, { method: "POST", body });
const call = (handler: unknown, ...args: unknown[]) => (handler as (...a: unknown[]) => Promise<Response>)(...args);

beforeEach(() => {
	jest.clearAllMocks();
	mockReadOnly.mockResolvedValue(null);
	mockSession.mockResolvedValue([null, { databaseConfigId: "cfg1", userId: "u1" }]);
	mockRequest.mockResolvedValue(null);
	mockView.mockResolvedValue({ status: "pending" });
});

it("reading needs cases.read and running it cases.manage", () => {
	expect([(GET as any).accessKey, (POST as any).accessKey]).toEqual(["cases.read", "cases.manage"]);
});

it("reads the caller's environment, and a case it cannot find is 404", async () => {
	const ok = await call(GET, new Request("http://x"), context());
	expect(ok.status).toBe(200);
	expect(mockView).toHaveBeenCalledWith("cfg1", ID);
	mockView.mockResolvedValue(null);
	expect((await call(GET, new Request("http://x"), context())).status).toBe(404);
});

it.each([
	["a bad id", "{}", "not an id!"],
	["malformed JSON", "{oops", ID],
	["a question that is not text", '{"question":5}', ID],
	["a question that is too long", JSON.stringify({ question: "x".repeat(501) }), ID],
])("refuses %s", async (_what, body, id) => {
	expect((await call(POST, post(body), context(id))).status).toBe(400);
	expect(mockRequest).not.toHaveBeenCalled();
});

it("refuses a read-only organization", async () => {
	mockReadOnly.mockResolvedValue(Response.json({ err: "read only" }, { status: 403 }));
	expect((await call(POST, post("{}"), context())).status).toBe(403);
	expect(mockRequest).not.toHaveBeenCalled();
});

it("queues in the caller's environment and audits without the question", async () => {
	const res = await call(POST, post(JSON.stringify({ question: "  Was Bo Chen on leave?  " })), context());
	expect(res.status).toBe(202);
	expect(mockRequest).toHaveBeenCalledWith("cfg1", ID, "u1", "Was Bo Chen on leave?");
	expect(mockAudit).toHaveBeenCalledWith("cases.ai_investigation", "security_case", ID, { tenantId: "cfg1", asked: true });
	expect(JSON.stringify(mockAudit.mock.calls)).not.toContain("Bo Chen");
});

it("passes a refusal on with its status and audits nothing", async () => {
	mockRequest.mockResolvedValue({ err: "spent", status: 429 });
	const res = await call(POST, post("{}"), context());
	expect(res.status).toBe(429);
	expect(await res.json()).toEqual({ err: "spent" });
	expect(mockAudit).not.toHaveBeenCalled();
});
