/**
 * @jest-environment node
 *
 * SHIELD: log stream — rows stored one per printed line read as one entry:
 * consecutive rows of the same service, resource, severity, trace and stream,
 * in the same millisecond, where the later ones continue the first (indented,
 * or closing a bracket it opened). Never across services or traces, and
 * bounded.
 */
import { bracketBalance, groupLogRows, isContinuationLine, logMillisecondKey, LOG_GROUP_MAX_LINES } from "@/lib/platform/logs/group";

const resource = { "k8s.pod.name": "base316-billing-api-7d9", "service.name": "base316-billing-api" };
let id = 0;
const row = (Body: string, over: Record<string, unknown> = {}) => ({
	rowId: String(++id),
	Timestamp: "2026-11-08 12:00:00.123456789",
	ServiceName: "base316-billing-api",
	SeverityText: "INFO",
	SeverityNumber: 9,
	TraceId: "",
	SpanId: "",
	ResourceAttributes: resource,
	LogAttributes: { "log.iostream": "stdout" },
	Body,
	...over,
});

// The split record from the owner's screenshot, as Node printed it.
const split = () => [row("request { requestId: '***',"), row("  method: 'GET',"), row("  status: 200,"), row("  path: '/',"), row("  durationMs: 0 }")];

it("joins the split request {...} record into one entry, in order", () => {
	const entries = groupLogRows(split());
	expect(entries).toHaveLength(1);
	expect(entries[0].body).toBe("request { requestId: '***',\n  method: 'GET',\n  status: 200,\n  path: '/',\n  durationMs: 0 }");
	expect(entries[0].id).toBe(entries[0].rows[0].rowId);
	expect(entries[0].rows).toHaveLength(5);
});

it("joins a closing bracket at the start of a line when the entry left one open", () => {
	const entries = groupLogRows([row("request {"), row("  method: 'GET'"), row("}"), row("} stray")]);
	expect(entries.map((e) => e.body)).toEqual(["request {\n  method: 'GET'\n}", "} stray"]);
});

it("joins a stack trace", () => {
	const entries = groupLogRows([row("Error: boom", { SeverityText: "ERROR", SeverityNumber: 17 }), row("    at handler (/app/index.js:3:9)", { SeverityText: "ERROR", SeverityNumber: 17 })]);
	expect(entries).toHaveLength(1);
});

it("keeps lines that do not continue as their own entries", () => {
	expect(groupLogRows([row("first"), row("second"), row("] not opened")])).toHaveLength(3);
});

describe("never merges", () => {
	it.each([
		["another service", { ServiceName: "orders" }],
		["another trace", { TraceId: "a1" }],
		["another span", { SpanId: "s1" }],
		["another pod", { ResourceAttributes: { ...resource, "k8s.pod.name": "other" } }],
		["another severity", { SeverityText: "ERROR", SeverityNumber: 17 }],
		["the other stream", { LogAttributes: { "log.iostream": "stderr" } }],
		["another millisecond", { Timestamp: "2026-11-08 12:00:00.124000000" }],
	])("across %s", (_why, over) => {
		const entries = groupLogRows([row("request {"), row("  method: 'GET',", over)]);
		expect(entries).toHaveLength(2);
	});

	it("when the time cannot be read", () => {
		expect(groupLogRows([row("a {", { Timestamp: "" }), row("  b", { Timestamp: "" })])).toHaveLength(2);
	});
});

it("treats the same millisecond as the same time, whatever the precision", () => {
	const entries = groupLogRows([row("request {", { Timestamp: "2026-11-08T12:00:00.123Z" }), row("  a", { Timestamp: "2026-11-08 12:00:00.123999999" })]);
	expect(entries).toHaveLength(1);
	expect(logMillisecondKey("2026-11-08T12:00:00Z")).toBe("2026-11-08 12:00:00.000");
	expect(logMillisecondKey("nonsense")).toBe("");
});

it("is bounded in lines", () => {
	const rows = [row("big {"), ...Array.from({ length: LOG_GROUP_MAX_LINES + 5 }, () => row("  x"))];
	const entries = groupLogRows(rows);
	expect(entries[0].rows).toHaveLength(LOG_GROUP_MAX_LINES);
	expect(entries).toHaveLength(2);
});

it("counts brackets outside quotes only", () => {
	expect(bracketBalance("a { b: '}' ")).toBe(1);
	expect(bracketBalance('x "[" ] }')).toBe(-2);
	expect(isContinuationLine("   ", 1)).toBe(false);
	expect(isContinuationLine("  y", 0)).toBe(true);
	expect(isContinuationLine("}", 0)).toBe(false);
	expect(isContinuationLine("}", 1)).toBe(true);
});

describe("entry ids", () => {
	// Prod 2026-11-08: base316-api and base316-billing-api logged the same line in
	// the same millisecond. A line's id hashes neither the service nor the
	// storage position, so both had one id; the stream keyed rows and their
	// heights by it, re-measured forever, and the Logs page crashed.
	it("are unique when two lines share an id, and still open the line itself", () => {
		const a = row("GET /health 200", { rowId: "same", ServiceName: "base316-api" });
		const b = row("GET /health 200", { rowId: "same", ServiceName: "base316-billing-api" });
		const c = row("GET /health 200", { rowId: "same", ServiceName: "base316-app" });
		const entries = groupLogRows([a, b, c]);
		expect(entries.map((e) => e.id)).toEqual(["same", "same~2", "same~3"]);
		expect(entries.map((e) => e.head)).toEqual([a, b, c]);
	});

	it("keep a unique row's own id", () => {
		const rows = [row("one"), row("two")];
		expect(groupLogRows(rows).map((e) => e.id)).toEqual(rows.map((r) => r.rowId));
	});
});
