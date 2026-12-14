const collector = jest.fn();
const saveCodeScan = jest.fn(async (_tenant: string, scan: { findings: unknown[] }) => ({ id: "scan-1", counts: { findings: scan.findings.length } }));
const findConfigs = jest.fn();
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...args: unknown[]) => collector(...args) }));
jest.mock("@/lib/security/code/scans", () => ({ saveCodeScan: (...args: unknown[]) => saveCodeScan(...(args as [string, { findings: unknown[] }])) }));
jest.mock("@/lib/security/code/vuln-cache", () => ({ prismaVulnCache: {}, pruneVulnCache: jest.fn(async () => ({ queries: 0, advisories: 0 })) }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findMany: (...a: unknown[]) => findConfigs(...a) } } }));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: async (_n: string, _t: number, task: () => Promise<unknown>) => ({ ran: true, result: await task() }) }));
jest.mock("@/lib/modules/jobs", () => ({ moduleJobGate: () => ({ allows: async () => true, skipped: () => 0 }) }));

import { dependencyScan, packageUrl } from "@/lib/security/code/dependency-scan";
import { OsvClient, parseOsvVuln, type Advisory, type OsvPackage, type VulnCacheStore } from "@/lib/security/code/osv";
import { runRuntimeSca, runRuntimeScaForAll, runtimeComponentsQuery } from "@/lib/security/code/runtime-sca";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

const TENANT = "cfg_0123456789abcdef";

function memoryStore(): VulnCacheStore {
	const q = new Map<string, string[]>();
	const a = new Map<string, Advisory>();
	return {
		readQueries: async (pkgs: OsvPackage[]) => new Map(pkgs.filter((p) => q.has(p.key)).map((p) => [p.key, q.get(p.key)!])),
		writeQueries: async (rows) => rows.forEach((r) => q.set(r.pkg.key, r.advisoryIds)),
		readAdvisories: async (ids) => new Map(ids.filter((id) => a.has(id)).map((id) => [id, a.get(id)!])),
		writeAdvisories: async (list) => list.forEach((x) => a.set(x.id, x)),
	};
}

const VULN = {
	id: "GHSA-35jh-r3h4-6jhm",
	modified: "2024-01-02T00:00:00Z",
	published: "2021-05-06T00:00:00Z",
	summary: "Command Injection in lodash",
	aliases: ["CVE-2021-23337"],
	severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H" }],
	affected: [{ package: { ecosystem: "npm", name: "lodash" }, ranges: [{ events: [{ introduced: "0" }, { fixed: "4.17.21" }] }] }],
};

function osv(fail = false) {
	const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
		if (fail) return new Response("", { status: 503 });
		if (url.endsWith("/v1/querybatch")) {
			const { queries } = JSON.parse(String(init!.body));
			return Response.json({ results: queries.map((x: { package: { name: string } }) => (x.package.name === "lodash" ? { vulns: [{ id: VULN.id, modified: VULN.modified }] } : {})) });
		}
		return Response.json(VULN);
	});
	return new OsvClient(fetchImpl as unknown as typeof fetch, "https://osv.test");
}

beforeEach(() => jest.clearAllMocks());

describe("runtimeComponentsQuery", () => {
	it("carries the tenant predicate, a lookback and a row cap, and skips the runtime itself", () => {
		const q = runtimeComponentsQuery(TENANT, new Date("2026-11-03T00:00:00Z"));
		expect(q).toContain(tenantPredicate(TENANT));
		expect(q).toContain("seen_at >= parseDateTimeBestEffort('2026-11-01 00:00:00");
		expect(q).toContain("ecosystem != 'runtime'");
		expect(q).toMatch(/LIMIT \d+$/);
	});
});

describe("packageUrl", () => {
	it("builds purls per ecosystem", () => {
		expect(packageUrl({ ecosystem: "npm", name: "@scope/pkg", version: "1.0.0" })).toBe("pkg:npm/%40scope/pkg@1.0.0");
		expect(packageUrl({ ecosystem: "maven", name: "org.apache:commons", version: "2" })).toBe("pkg:maven/org.apache/commons@2");
		expect(packageUrl({ ecosystem: "go", name: "golang.org/x/net", version: "v0.1.0" })).toBe("pkg:golang/golang.org/x/net@v0.1.0");
		expect(packageUrl({ ecosystem: "runtime", name: "node", version: "20" })).toBeNull();
	});
});

describe("dependencyScan", () => {
	it("turns matches into vulnerability findings with stable fingerprints, components deduplicated", () => {
		const advisory = parseOsvVuln(VULN)!;
		const pkg = { ecosystem: "npm", name: "lodash", version: "4.17.20" };
		const osvPkg = { ecosystem: "npm" as const, name: "lodash", version: "4.17.20", key: "k" };
		const scan = dependencyScan(
			{ app: "orders-api", targetType: "runtime", targetName: "orders-api" },
			[pkg, pkg, { ecosystem: "npm", name: "openai", version: "4.0.0" }, { ecosystem: "runtime", name: "node", version: "20" }],
			{ matches: [{ pkg, osv: osvPkg, advisory, fixedVersion: "4.17.21" }, { pkg, osv: osvPkg, advisory, fixedVersion: "4.17.21" }], checked: 2, unsupported: 1, failed: 0, complete: true },
			{ components: 100, vulnerabilities: 100 }
		);
		expect(scan).toMatchObject({ targetType: "runtime", targetName: "orders-api", scanner: "osv", truncated: false });
		expect(scan.components.map((c) => [c.name, c.aiComponent])).toEqual([["lodash", false], ["openai", true]]);
		expect(scan.findings).toHaveLength(1);
		expect(scan.findings[0]).toMatchObject({ kind: "vulnerability", ruleId: VULN.id, aliases: ["CVE-2021-23337"], severity: "HIGH", cvss: 7.2, fixedVersion: "4.17.21", file: "", purl: "pkg:npm/lodash@4.17.20" });
		expect(scan.findings[0].fingerprint).toMatch(/^[0-9a-f]{32}$/);
	});

	it("marks a scan cut at the limits as truncated", () => {
		const scan = dependencyScan({ app: "a", targetType: "repository", targetName: "o/r@main" }, [1, 2, 3].map((i) => ({ ecosystem: "npm", name: `p${i}`, version: "1" })), { matches: [], checked: 3, unsupported: 0, failed: 0, complete: true }, { components: 2, vulnerabilities: 10 });
		expect(scan.components).toHaveLength(2);
		expect(scan.truncated).toBe(true);
	});
});

describe("runRuntimeSca", () => {
	it("matches each app's reported packages and stores a runtime target", async () => {
		collector.mockResolvedValue({
			data: [
				{ app: "orders-api", ecosystem: "npm", name: "lodash", version: "4.17.20" },
				{ app: "orders-api", ecosystem: "npm", name: "express", version: "4.21.2" },
				{ app: "billing", ecosystem: "pypi", name: "flask", version: "3.1.0" },
			],
		});
		const out = await runRuntimeSca(TENANT, { store: memoryStore(), client: osv() });
		expect(out).toMatchObject({ apps: 2, saved: 2, incomplete: 0, vulnerabilities: 1 });
		expect(collector.mock.calls[0][0].query).toContain(tenantPredicate(TENANT));
		const [tenant, scan, uploadedBy] = saveCodeScan.mock.calls[0] as unknown as [string, { app: string; targetType: string; findings: unknown[] }, string];
		expect([tenant, scan.app, scan.targetType, scan.findings.length, uploadedBy]).toEqual([TENANT, "orders-api", "runtime", 1, "runtime-sca"]);
	});

	it("stores nothing for an app whose match could not finish", async () => {
		collector.mockResolvedValue({ data: [{ app: "orders-api", ecosystem: "npm", name: "lodash", version: "4.17.20" }] });
		const out = await runRuntimeSca(TENANT, { store: memoryStore(), client: osv(true) });
		expect(out).toMatchObject({ apps: 1, saved: 0, incomplete: 1 });
		expect(saveCodeScan).not.toHaveBeenCalled();
	});

	it("does nothing before the components table exists", async () => {
		collector.mockResolvedValue({ err: "Code: 60. DB::Exception: Table shield360_rasp_components doesn't exist" });
		await expect(runRuntimeSca(TENANT, { store: memoryStore(), client: osv() })).resolves.toMatchObject({ apps: 0, saved: 0 });
	});
});

describe("runRuntimeScaForAll", () => {
	it("runs every project environment and survives one failing", async () => {
		findConfigs.mockResolvedValue([{ id: TENANT, project: { organisationId: "o1" } }, { id: "cfg_fedcba9876543210", project: { organisationId: "o2" } }]);
		collector.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ err: "boom" });
		const out = await runRuntimeScaForAll({ store: memoryStore(), client: osv() });
		expect(out).toMatchObject({ environments: 1, failed: 1 });
	});
});
