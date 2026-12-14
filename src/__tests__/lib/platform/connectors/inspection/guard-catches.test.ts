/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));

import { entityOfGuardKind, findingsOfGuardRows, guardCatchesQuery, type GuardCatchRow } from "@/lib/platform/connectors/inspection/guard-catches";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

const row = (over: Partial<GuardCatchRow> = {}): GuardCatchRow => ({
	event_id: "ev1",
	occurred: "2026-12-03 15:00:00.000",
	client: "claude-code",
	source: "coding_agent",
	target: "prompt",
	user_name: "dev@example.com",
	host_name: "laptop",
	app_name: "",
	findings: JSON.stringify([{ kind: "payment_card", fingerprint: "3f9c2a1b44aa", masked: "4111…1111" }]),
	...over,
});

describe("guard catches as sensitive-data findings", () => {
	it("maps data kinds and leaves out kinds that are not data", () => {
		expect(entityOfGuardKind("payment_card")).toBe("payment_card");
		expect(entityOfGuardKind("password")).toBe("credential");
		expect(entityOfGuardKind("ssn")).toBe("national_id");
		expect(entityOfGuardKind("sensitive_file")).toBeNull();
		expect(entityOfGuardKind("cost_pattern")).toBeNull();
		expect(entityOfGuardKind("__proto__")).toBeNull();
	});

	it("keeps only the kind and fingerprint, never the reported mask", () => {
		const [f] = findingsOfGuardRows([row()], "scan1");
		expect(f).toMatchObject({
			subjectId: "ev1",
			source: "guard",
			field: "guard.prompt",
			entity: "payment_card",
			severity: "critical",
			matchHash: "3f9c2a1b44aa",
			scanId: "scan1",
			userName: "dev@example.com",
			serviceName: "claude-code",
		});
		expect(f.excerpt).toMatch(/^\[payment_card:fp_3f9c/);
		expect(JSON.stringify(f)).not.toContain("4111");
		expect(f.foundAt.toISOString()).toBe("2026-12-03T15:00:00.000Z");
	});

	it("skips malformed rows and findings, and falls back when the fingerprint is not one", () => {
		const out = findingsOfGuardRows(
			[
				row({ event_id: "bad", findings: "not json" }),
				row({ event_id: "ev2", target: "x;drop", findings: JSON.stringify([{ kind: "cost_pattern" }, { kind: "email", fingerprint: "zz" }, null]) }),
			],
			"s"
		);
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({ subjectId: "ev2", field: "guard.prompt", entity: "email", matchHash: "ev2:1", excerpt: "[email]" });
	});

	it("reads one tenant's window, bounded", () => {
		const sql = guardCatchesQuery("tenant_1", { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2026-12-02T00:00:00Z") });
		expect(sql).toContain(tenantPredicate("tenant_1"));
		expect(sql).toMatch(/LIMIT \d+$/);
	});
});
