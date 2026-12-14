/**
 * @jest-environment node
 *
 * SHIELD: content capture — reading what was captured for the replay: held to
 * the tenant, a time window and the request ids as bound parameters; only
 * well-formed tokens and references come back; Edge's steps carry the request
 * id the contents are keyed by.
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), connectorDataCollector: jest.fn(), dataCollector: jest.fn() }));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { capturedRequestsQuery, readCapturedRequests, toCapturedContents } from "@/lib/platform/capture/read";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { assembleRequestSteps, toSpanRow, type SecurityEventDetail } from "@/lib/security/event-replay/shared";

const AT = new Date("2026-11-08T12:00:00Z");

it("binds the request ids and holds the read to the tenant and a window", () => {
	const { sql, params } = capturedRequestsQuery("cfg_a", ["req-0001", "req-0001", "bad id'", "req-0002"], AT);
	expect(sql).toContain(tenantPredicate("cfg_a"));
	expect(sql).toContain("request_id IN {ids:Array(String)}");
	expect(sql).toContain("expires_at > now()");
	expect(sql).toMatch(/LIMIT 20$/);
	expect(sql).not.toContain("req-0001");
	expect(params).toEqual({ ids: ["req-0001", "req-0002"] });
});

it("reads nothing without request ids, and nothing when the table does not exist yet", async () => {
	expect(await readCapturedRequests("cfg_a", [], AT)).toEqual({});
	(intelligenceDataCollector as jest.Mock).mockResolvedValueOnce({ err: "Code: 60. DB::Exception: Table default.shield360_edge_captures does not exist. (UNKNOWN_TABLE)" });
	expect(await readCapturedRequests("cfg_a", ["req-0001"], AT)).toEqual({});
});

it("keeps only well-formed credential references", () => {
	const c = toCapturedContents({
		request_id: "req-0001",
		method: "POST",
		path: "/login",
		status: 200,
		request_headers: JSON.stringify([["authorization", "Bearer [token:fp_1a2b3c4d]"], ["bad"]]),
		request_body: "{}",
		credential_refs: JSON.stringify([{ token: "[token:fp_1a2b3c4d]", ref: "clcred000001", kind: "token" }, { token: "<script>", ref: "x" }]),
	});
	expect(c.request.headers).toEqual([["authorization", "Bearer [token:fp_1a2b3c4d]"]]);
	expect(c.credentials).toEqual([{ token: "[token:fp_1a2b3c4d]", ref: "clcred000001", kind: "token" }]);
});

it("puts Edge's request id on its request and response steps", () => {
	const span = toSpanRow({ time: "2026-11-08 11:59:59.900", trace_id: "t".repeat(32), span_id: "s".repeat(16), name: "edge", duration: 50_000_000, request_id: "req-0001", path: "/login" });
	const event = { source: "rasp", eventId: "e".repeat(32), app: "web", occurredAt: AT.toISOString(), rasp: null, ai: null } as unknown as SecurityEventDetail;
	const steps = assembleRequestSteps(event, [span], { edge: true, spans: true });
	expect(steps.filter((s) => s.requestId === "req-0001").map((s) => s.kind)).toEqual(["edge_request", "edge_response"]);
});
