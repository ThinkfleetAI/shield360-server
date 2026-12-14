/**
 * Ensures new telemetry / connector / agents route surfaces export access
 * wrappers so EE path aliases can enforce RBAC + audit without CE forks.
 */
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";

const API_ROOT = join(__dirname, "../../../app/api");

function collectRouteFiles(dir: string, acc: string[] = []): string[] {
	for (const name of readdirSync(dir)) {
		const full = join(dir, name);
		if (statSync(full).isDirectory()) {
			collectRouteFiles(full, acc);
		} else if (name === "route.ts") {
			acc.push(full);
		}
	}
	return acc;
}

describe("new implementation route access wraps", () => {
	it("wraps connector mutation routes with connector access/audit hooks", () => {
		const files = [
			"connectors/route.ts",
			"connectors/[id]/route.ts",
			"connectors/[id]/health/route.ts",
			"connectors/bindings/route.ts",
		];
		for (const rel of files) {
			const source = readFileSync(join(API_ROOT, rel), "utf8");
			expect(source).toMatch(/withConnectorAccess/);
			if (rel.includes("bindings") || rel.includes("[id]")) {
				expect(source).toMatch(/withConnectorAudit|withConnectorAccess/);
			}
		}
		// SHIELD: connector permissions — environments are checked as data sources.
		const environments = readFileSync(join(API_ROOT, "project/environment/route.ts"), "utf8");
		expect(environments).toMatch(/withRouteAccess\("db_config\.read"/);
		expect(environments).toMatch(/withAudit\(withRouteAccess\("db_config\.manage"/);
	});

	it("wraps memory routes with memory access/audit hooks", () => {
		const files = [
			"memory/route.ts",
			"memory/copy/route.ts",
			"memory/[id]/route.ts",
			"memory/[id]/feedback/route.ts",
		];
		for (const rel of files) {
			const source = readFileSync(join(API_ROOT, rel), "utf8");
			expect(source).toMatch(/withMemoryAccess/);
			expect(source).not.toMatch(/"[a-z_]+:[a-z_]+"/);
			if (rel.includes("[id]") || rel === "memory/route.ts" || rel === "memory/copy/route.ts") {
				expect(source).toMatch(/withMemoryAudit/);
			}
		}
	});

	it("wraps governance route with governance access/audit hooks", () => {
		const source = readFileSync(
			join(API_ROOT, "metrics/request/span/[id]/governance/route.ts"),
			"utf8"
		);
		expect(source).toMatch(/withGovernanceAccess/);
		expect(source).toMatch(/withGovernanceAudit/);
		expect(source).toMatch(/withRouteAccess/);
		expect(source).not.toMatch(/"[a-z_]+:[a-z_]+"/);
	});

	it("wraps governance export route with governance hooks", () => {
		const source = readFileSync(
			join(API_ROOT, "metrics/request/span/[id]/governance/export/route.ts"),
			"utf8"
		);
		expect(source).toMatch(/withGovernanceAccess/);
		expect(source).toMatch(/withGovernanceAudit/);
		expect(source).toMatch(/withRouteAccess/);
		expect(source).not.toMatch(/"[a-z_]+:[a-z_]+"/);
	});

	it("wraps telemetry query routes with withRouteAccess", () => {
		const roots = ["metrics", "telemetry", "observability"].map((d) =>
			join(API_ROOT, d)
		);
		const files = roots.flatMap((root) => collectRouteFiles(root));
		expect(files.length).toBeGreaterThan(20);
		for (const file of files) {
			const source = readFileSync(file, "utf8");
			// SHIELD: a route acting in the caller's current organization may use its permission wrapper instead
			// (telemetry/behavior/learned/anomalies/[id]/block: collector.manage, like a response rule's block).
			expect(source).toMatch(/withRouteAccess|withCurrentOrganisationPermission\("[a-z_.]+"/);
			expect(source).not.toMatch(/"[a-z_]+:[a-z_]+"/);
		}
	});

	it("wraps agents and coding-agents routes with neutral access keys", () => {
		const agentFiles = collectRouteFiles(join(API_ROOT, "agents")).filter(
			(f) => !f.includes("materialize")
		);
		const codingFiles = collectRouteFiles(join(API_ROOT, "coding-agents"));
		expect(agentFiles.length).toBeGreaterThan(0);
		expect(codingFiles.length).toBeGreaterThan(0);
		for (const file of [...agentFiles, ...codingFiles]) {
			// A cache namespace ("agents:tools") is a cache key, not a permission.
			const source = readFileSync(file, "utf8").replace(/scopedSwr\(\s*"[^"]*"/g, "scopedSwr(");
			expect(source).toMatch(/withRouteAccess/);
			expect(source).not.toMatch(/"[a-z_]+:[a-z_]+"/);
		}
	});
});
