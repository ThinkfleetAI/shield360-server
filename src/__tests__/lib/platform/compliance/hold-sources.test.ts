/**
 * @jest-environment node
 */
import { COLLECTOR_SCHEMA } from "@/lib/platform/collector/schema";
import { HOLD_SOURCES, holdSourceLabel, provenanceSource, traceIdentityPredicate, tracesSource } from "@/lib/platform/compliance/hold-sources";

describe("hold sources", () => {
	it("covers every collector table, the tenant's traces and agent provenance", () => {
		expect(HOLD_SOURCES.map((s) => s.table)).toEqual([...COLLECTOR_SCHEMA.map((s) => s.table), "otel_traces", "shield360_activity_provenance"]);
		for (const s of HOLD_SOURCES.slice(0, COLLECTOR_SCHEMA.length)) expect(s.tenant).toBe("column");
		expect(tracesSource.tenant).toBe("hold");
		expect(tracesSource.arrival.overlapMs).toBeGreaterThan(HOLD_SOURCES[0].arrival.overlapMs);
	});

	it("names the traces for a reviewer and leaves other tables as they are", () => {
		expect(holdSourceLabel("otel_traces")).toBe("AI sessions and traces");
		expect(holdSourceLabel("something_else")).toBe("something_else");
	});

	it("finds a person under every identity a span carries, and a computer by host", () => {
		const sql = traceIdentityPredicate(["'ana'"], ["'mac-1'"]);
		expect(sql).toContain("lower(ResourceAttributes['coding_agent.os_user']) IN (lower('ana'))");
		expect(sql).toContain("lower(SpanAttributes['gen_ai.user.name']) IN (lower('ana'))");
		expect(sql).toContain("lower(ResourceAttributes['user.email']) IN (lower('ana'))");
		expect(sql).toContain("splitByChar('@', lower(ResourceAttributes['gen_ai.user.name']))[1] IN (lower('ana'))");
		expect(sql).toContain("ResourceAttributes['host.name'] IN ('mac-1')");
		expect(sql.split(" OR ")).toHaveLength(8);
	});

	it("finds a person's agent actions by the person, the OS user or the human who started them", () => {
		expect(provenanceSource.tenant).toBe("column");
		const sql = provenanceSource.predicate(["'ana'"], ["'mac-1'"]);
		expect(sql).toBe("(lower(person) IN (lower('ana')) OR lower(os_user) IN (lower('ana')) OR lower(initiating_human) IN (lower('ana')) OR host_name IN ('mac-1'))");
		expect(provenanceSource.predicate([], [])).toBe("(0)");
	});

	it("matches nothing when a hold names nobody", () => {
		expect(traceIdentityPredicate([], [])).toBe("(0)");
		expect(HOLD_SOURCES[0].predicate([], [])).toBe("(0)");
	});
});
