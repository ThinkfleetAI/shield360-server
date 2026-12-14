/**
 * @jest-environment node
 *
 * SHIELD: host agent in the protection triangle — a detection tied to a web
 * process is joined to the client: its public peer, or, behind Edge, Edge's
 * request on the same connection (the 5-tuple: the agent's peer ip:port is
 * Edge's upstream local address on the span).
 */
import { buildEdgeRequestQuery, correlate, correlationOf, parseConn, readPlan, type EdgeRequestRow } from "@/lib/platform/host-agent/correlate";
import { parseDetection } from "@/lib/platform/host-agent/model";

const AT = new Date("2026-11-20T12:00:10Z");
const row = (over: Partial<EdgeRequestRow>): EdgeRequestRow => ({ time: "2026-11-20 12:00:09.500000000", conn: "10.0.0.9:40005", rid: "req_0123456789", ip: "198.51.100.20", network: "198.51.100.0/24", ...over });

describe("connections from the agent", () => {
	it("are parsed strictly", () => {
		expect(parseConn("10.0.0.9:40005")).toBe("10.0.0.9:40005");
		expect(parseConn("[2001:db8::1]:443")).toBe("[2001:db8::1]:443");
		for (const bad of ["10.0.0.9", "10.0.0.9:0", "10.0.0.9:70000", "host:80", "' OR 1=1 --:80", 5]) expect(parseConn(bad)).toBeNull();
		const d = parseDetection({ id: "a", kind: "shell_from_web", confidence: 0.85, peerConns: ["10.0.0.9:40005", "junk", "10.0.0.9:40004", "1.1.1.1:1", "1.1.1.1:2", "1.1.1.1:3"] }, AT);
		expect(d?.peerConns).toEqual(["10.0.0.9:40005", "10.0.0.9:40004", "1.1.1.1:1", "1.1.1.1:2"]);
	});
});

describe("the join", () => {
	const d = { id: "d1", at: AT, peer: null, peerConns: ["10.0.0.9:40005", "10.0.0.9:40004"] };

	it("takes a public peer as the client without reading Edge", async () => {
		const read = jest.fn();
		const out = await correlate("db1", [{ ...d, peer: "203.0.113.5" }], read);
		expect(out.get("d1")).toEqual({ client: "203.0.113.5", via: "peer", edgeRequestId: null });
		expect(read).not.toHaveBeenCalled();
	});

	it("behind Edge, takes the newest request on the connection that started before the detection", () => {
		const rows = [
			row({ time: "2026-11-20 12:00:05.000000000", ip: "192.0.2.1", rid: "req_older00001" }),
			row({}),
			row({ time: "2026-11-20 12:00:30.000000000", ip: "192.0.2.99", rid: "req_later00001" }),
			row({ conn: "10.0.0.9:49999", ip: "192.0.2.50", time: "2026-11-20 12:00:09.900000000" }),
		];
		expect(correlationOf(d, rows)).toEqual({ client: "198.51.100.20", via: "edge", edgeRequestId: "req_0123456789" });
		expect(correlationOf(d, [row({ conn: "10.0.0.9:1" })])).toBeNull();
		expect(correlationOf(d, [row({ time: "2026-11-20 11:50:00.000000000" })])).toBeNull();
		// Edge reports only the client's network: kept for the chain (never blocked: not an address).
		expect(correlationOf(d, [row({ ip: "" })])).toMatchObject({ client: "198.51.100.0/24" });
	});

	it("reads Edge once per report, bounded, with parameters only", async () => {
		const plan = readPlan([d, { ...d, id: "d2", peerConns: ["10.0.0.9:40005"] }, { ...d, id: "d3", peer: "203.0.113.5" }]);
		expect(plan?.conns).toEqual(["10.0.0.9:40005", "10.0.0.9:40004"]);
		const q = buildEdgeRequestQuery("otel_traces", plan!.conns, plan!.window);
		expect(q.sql).toContain("IN {conns:Array(String)}");
		expect(q.sql).not.toContain("10.0.0.9");
		const read = jest.fn(async () => [row({})]);
		const out = await correlate("db1", [d], read);
		expect(read).toHaveBeenCalledTimes(1);
		expect(out.get("d1")?.via).toBe("edge");
		// A failed read correlates nothing and never throws.
		expect((await correlate("db1", [d], async () => Promise.reject(new Error("down")))).size).toBe(0);
	});
});
