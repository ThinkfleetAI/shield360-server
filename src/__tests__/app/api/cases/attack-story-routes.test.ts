/**
 * @jest-environment node
 *
 * SHIELD: /api/cases/<id>/attack-story (GET, POST), …/actions (POST) and
 * …/evidence (GET): bad ids, malformed JSON and bad fields refused with 400;
 * the caller's own environment only; the firewall permission and the
 * environment's organization checked before a block; audit records carrying
 * the client's network, never its address; and only refs the story cites.
 */
const mockSession = jest.fn();
const mockReadOnly = jest.fn();
const mockAudit = jest.fn();
const mockRequest = jest.fn();
const mockView = jest.fn();
const mockAct = jest.fn();
const mockCaller = jest.fn();
const mockPrincipal = jest.fn();
const mockEvidence = jest.fn();

jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (key: string, handler: (...a: unknown[]) => unknown) => Object.assign((...a: unknown[]) => handler(...a), { accessKey: key }),
}));
jest.mock("@/lib/audit/route", () => ({
	withAudit: (h: unknown) => h,
	withAccessLog: (_action: string, h: unknown) => h,
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: (...a: unknown[]) => mockReadOnly(...a) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: () => mockSession() }));
jest.mock("@/lib/platform/cases/routes", () => ({
	CASE_ACCESS: { manage: "cases.manage" },
	auditCase: (...a: unknown[]) => mockAudit(...a),
	failed: () => Response.json({ err: "failed" }, { status: 500 }),
}));
jest.mock("@/lib/platform/edge/block-address", () => ({ canSeeClientIps: async () => true }));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => mockPrincipal(...a),
	allows: (grants: Set<string>, key: string) => grants.has(key),
}));
jest.mock("@/lib/platform/analyst/case-investigation/attack-story/queue", () => ({ requestAttackStory: (...a: unknown[]) => mockRequest(...a) }));
jest.mock("@/lib/platform/analyst/case-investigation/attack-story/view", () => ({ attackStoryView: (...a: unknown[]) => mockView(...a) }));
jest.mock("@/lib/platform/analyst/case-investigation/attack-story/act", () => ({ actOnStoryStep: (...a: unknown[]) => mockAct(...a) }));
jest.mock("@/lib/platform/response-rules/http", () => ({
	NO_STORE: {},
	responseCaller: (...a: unknown[]) => mockCaller(...a),
	invalid: (field: string) => Response.json({ err: "invalid", field }, { status: 400 }),
	malformed: () => Response.json({ err: "malformed" }, { status: 400 }),
	readJson: async (request: Request) => {
		try {
			return { ok: true, body: await request.json() };
		} catch {
			return { ok: false };
		}
	},
}));
jest.mock("@/lib/platform/analyst/case-investigation/attack-story/evidence", () => ({ readStoryEvidence: (...a: unknown[]) => mockEvidence(...a) }));

import { GET, POST } from "@/app/api/cases/[id]/attack-story/route";
import { POST as ACT } from "@/app/api/cases/[id]/attack-story/actions/route";
import { GET as EVIDENCE } from "@/app/api/cases/[id]/attack-story/evidence/route";

const ID = "case00000000000000000000001";
const ctx = (id = ID) => ({ params: { id } });
const post = (body: string) => new Request(`http://x/api/cases/${ID}/attack-story`, { method: "POST", body });
const call = (handler: unknown, ...args: unknown[]) => (handler as (...a: unknown[]) => Promise<Response>)(...args);
const ENV = { databaseConfigId: "cfg1", projectId: "p1", organisationId: "o1" };

beforeEach(() => {
	jest.clearAllMocks();
	mockReadOnly.mockResolvedValue(null);
	mockSession.mockResolvedValue([null, { databaseConfigId: "cfg1", userId: "u1" }]);
	mockRequest.mockResolvedValue(null);
	mockView.mockResolvedValue({ status: "pending" });
	mockPrincipal.mockResolvedValue({ organisationId: "o1", permissions: new Set(["cases.manage", "collector.manage"]) });
	mockCaller.mockResolvedValue([null, { env: ENV, userId: "u1", organisationId: "o1", callerAddress: "192.0.2.1" }]);
	mockAct.mockResolvedValue({ ok: true, existing: false, network: "203.0.113.0/24", action: { outcome: "blocked", expiresAt: "2026-11-17T13:00:00.000Z", target: "203.0.113.9" } });
	mockEvidence.mockResolvedValue({ kind: "detection", evidence: {}, facts: {} });
});

describe("story", () => {
	it("reads need cases.read and building cases.manage", () => {
		expect([(GET as any).accessKey, (POST as any).accessKey]).toEqual(["cases.read", "cases.manage"]);
	});

	it("reads the caller's own environment with their access; another environment's case is 404", async () => {
		expect((await call(GET, new Request("http://x"), ctx())).status).toBe(200);
		expect(mockView).toHaveBeenCalledWith("cfg1", ID, { clientIps: true, canBuild: true, canAct: true });
		mockView.mockResolvedValue(null);
		expect((await call(GET, new Request("http://x"), ctx())).status).toBe(404);
	});

	it("offers no actions without the firewall permission", async () => {
		mockPrincipal.mockResolvedValue({ organisationId: "o1", permissions: new Set(["cases.manage"]) });
		await call(GET, new Request("http://x"), ctx());
		expect(mockView).toHaveBeenCalledWith("cfg1", ID, expect.objectContaining({ canAct: false, canBuild: true }));
	});

	it.each([
		["a bad id", "{}", "../etc"],
		["malformed JSON", "{oops", ID],
		["a body that is not an object", "[1]", ID],
		["a window out of range", '{"windowHours":48}', ID],
		["a window that is not a number", '{"windowHours":"2"}', ID],
	])("refuses %s with 400", async (_w, body, id) => {
		expect((await call(POST, post(body), ctx(id))).status).toBe(400);
		expect(mockRequest).not.toHaveBeenCalled();
	});

	it("builds on demand in the caller's environment and audits the window only", async () => {
		const res = await call(POST, post('{"windowHours":6}'), ctx());
		expect(res.status).toBe(202);
		expect(mockRequest).toHaveBeenCalledWith("cfg1", ID, "u1", 6);
		expect(mockAudit).toHaveBeenCalledWith("cases.ai_attack_story", "security_case", ID, { tenantId: "cfg1", windowHours: 6 });
	});

	it("passes a refusal on with its status", async () => {
		mockRequest.mockResolvedValue({ err: "spent", status: 429 });
		expect((await call(POST, post("{}"), ctx())).status).toBe(429);
		expect(mockAudit).not.toHaveBeenCalled();
	});

	it("refuses a read-only organization", async () => {
		mockReadOnly.mockResolvedValue(Response.json({ err: "ro" }, { status: 403 }));
		expect((await call(POST, post("{}"), ctx())).status).toBe(403);
	});
});

describe("actions", () => {
	const act = (body: string, id = ID) => call(ACT, new Request("http://x", { method: "POST", body }), ctx(id));

	it("needs cases.manage", () => {
		expect((ACT as any).accessKey).toBe("cases.manage");
	});

	it.each([
		["a bad id", '{"stepId":"s1","action":"block"}', "bad id"],
		["malformed JSON", "{oops", ID],
		["an unknown action", '{"stepId":"s1","action":"allow"}', ID],
		["a bad step", '{"stepId":"1; drop","action":"block"}', ID],
		["a TTL out of range", '{"stepId":"s1","action":"block","ttlMinutes":0}', ID],
	])("refuses %s with 400", async (_w, body, id) => {
		expect((await act(body, id)).status).toBe(400);
		expect(mockAct).not.toHaveBeenCalled();
	});

	it("refuses another organization's environment", async () => {
		mockCaller.mockResolvedValue([Response.json({ err: "wrong org" }, { status: 403 }), null]);
		expect((await act('{"stepId":"s1","action":"block"}')).status).toBe(403);
		expect(mockAct).not.toHaveBeenCalled();
	});

	it("refuses without the firewall permission", async () => {
		mockPrincipal.mockResolvedValue({ organisationId: "o1", permissions: new Set(["cases.manage"]) });
		expect((await act('{"stepId":"s1","action":"block"}')).status).toBe(403);
		expect(mockAct).not.toHaveBeenCalled();
	});

	it("blocks, answers with the network only and audits without the address", async () => {
		const res = await act('{"stepId":"s1","action":"block","ttlMinutes":30}');
		expect(res.status).toBe(201);
		const body = await res.json();
		expect(body.data).toEqual({ outcome: "blocked", expiresAt: "2026-11-17T13:00:00.000Z", existing: false, network: "203.0.113.0/24" });
		expect(mockAct).toHaveBeenCalledWith(ENV, ID, { stepId: "s1", action: "block", ttlMinutes: 30 }, "u1", "192.0.2.1");
		expect(mockAudit).toHaveBeenCalledWith("cases.ai_attack_story.block", "security_case", ID, expect.objectContaining({ network: "203.0.113.0/24", ttlMinutes: 30 }));
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain("203.0.113.9");
		expect(JSON.stringify(body)).not.toContain("203.0.113.9");
	});

	it("passes a guardrail refusal on", async () => {
		mockAct.mockResolvedValue({ ok: false, reason: "protected" });
		expect((await act('{"stepId":"s1","action":"challenge"}')).status).toBe(409);
		mockAct.mockResolvedValue({ ok: false, reason: "not_found" });
		expect((await act('{"stepId":"s1","action":"challenge"}')).status).toBe(404);
		expect(mockAudit).not.toHaveBeenCalled();
	});
});

describe("evidence", () => {
	const read = (ref: string, id = ID) => call(EVIDENCE, new Request(`http://x?ref=${encodeURIComponent(ref)}`), ctx(id));

	it("refuses a malformed ref or id with 400", async () => {
		expect((await read("nope")).status).toBe(400);
		expect((await read("request:'; drop")).status).toBe(400);
		expect((await read("rasp:abc", "bad id")).status).toBe(400);
		expect(mockEvidence).not.toHaveBeenCalled();
	});

	it("reads only in the caller's environment; a ref the story does not cite is 404", async () => {
		expect((await read("detection:ev1")).status).toBe(200);
		expect(mockEvidence).toHaveBeenCalledWith("cfg1", ID, "detection:ev1");
		mockEvidence.mockResolvedValue(null);
		expect((await read("detection:other")).status).toBe(404);
	});
});
