const db = {
	connectorInstance: { findUnique: jest.fn(), update: jest.fn(), findMany: jest.fn() },
	codeScan: { findFirst: jest.fn(), deleteMany: jest.fn() },
	codeScanComponent: { findMany: jest.fn() },
};
const saveCodeScan = jest.fn(async (_t: string, scan: { findings: unknown[] }) => ({ id: "scan-1", counts: { n: scan.findings.length } }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return db; } }));
jest.mock("@/lib/security/code/scans", () => ({ saveCodeScan: (...a: unknown[]) => saveCodeScan(...(a as [string, { findings: unknown[] }])) }));
jest.mock("@/lib/security/code/vuln-cache", () => ({ prismaVulnCache: {} }));
jest.mock("@/lib/platform/coding-agents/source", () => ({ resolveCodingAgentsClickHouseDbConfigId: async () => "cfg_1" }));
jest.mock("@/lib/platform/connectors/datasource/http/secret", () => ({ resolveSourceSecret: async () => ({ credentials: { githubToken: "gh-read-only" } }) }));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: async (_n: string, _t: number, task: () => Promise<unknown>) => ({ ran: true, result: await task() }) }));
jest.mock("@/lib/platform/connectors/pull/secrets", () => ({
	parseObject: (v: unknown) => {
		try {
			const o = typeof v === "string" ? JSON.parse(v) : v;
			return o && typeof o === "object" && !Array.isArray(o) ? o : {};
		} catch {
			return {};
		}
	},
}));
jest.mock("@/lib/modules/jobs", () => ({ moduleJobGate: () => ({ allows: async () => true, skipped: () => 0 }) }));

import { OsvClient, type Advisory, type OsvPackage, type VulnCacheStore } from "@/lib/security/code/osv";
import { scanOptedInRepositories, scanRepository, scanRepositoryNow, setDependencyScan } from "@/lib/security/code/repo-scan";

const HEAD = "a".repeat(40);
const LOCK_SHA = "b".repeat(40);
const REQ_SHA = "c".repeat(40);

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

function osv() {
	const f = jest.fn(async (url: string, init?: RequestInit) => {
		if (url.endsWith("/v1/querybatch")) {
			const { queries } = JSON.parse(String(init!.body));
			return Response.json({ results: queries.map((x: { package: { name: string } }) => (x.package.name === "lodash" ? { vulns: [{ id: "GHSA-x", modified: "2024-01-01T00:00:00Z" }] } : {})) });
		}
		return Response.json({ id: "GHSA-x", modified: "2024-01-01T00:00:00Z", summary: "Bad", database_specific: { severity: "HIGH" } });
	});
	return new OsvClient(f as unknown as typeof fetch, "https://osv.test");
}

function github(overrides: Record<string, unknown> = {}) {
	const urls: string[] = [];
	const auth: string[] = [];
	const lock = JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { lodash: "^4" } }, "node_modules/lodash": { version: "4.17.20" } } });
	const routes: Record<string, unknown> = {
		"/repos/acme/shop": { default_branch: "main" },
		"/repos/acme/shop/branches/main": { commit: { sha: HEAD } },
		[`/repos/acme/shop/git/trees/${HEAD}?recursive=1`]: {
			tree: [
				{ path: "package-lock.json", type: "blob", sha: LOCK_SHA, size: lock.length },
				{ path: "api/requirements.txt", type: "blob", sha: REQ_SHA, size: 20 },
				{ path: "src/index.ts", type: "blob", sha: "d".repeat(40), size: 100 },
				{ path: ".env", type: "blob", sha: "e".repeat(40), size: 10 },
				{ path: "node_modules/x/package-lock.json", type: "blob", sha: "f".repeat(40), size: 10 },
			],
		},
		[`/repos/acme/shop/git/blobs/${LOCK_SHA}`]: { encoding: "base64", size: lock.length, content: Buffer.from(lock).toString("base64") },
		[`/repos/acme/shop/git/blobs/${REQ_SHA}`]: { encoding: "base64", size: 13, content: Buffer.from("flask==3.0.0\n").toString("base64") },
		...overrides,
	};
	const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
		const path = url.replace("https://api.github.com", "");
		urls.push(path);
		auth.push(String((init?.headers as Record<string, string>)?.Authorization));
		return path in routes ? Response.json(routes[path]) : new Response("{}", { status: 404 });
	});
	return { urls, auth, fetchImpl };
}

const row = (settings: Record<string, unknown> = { target: "https://github.com/acme/shop", dependencyScan: true }, metadata = "{}") => ({
	id: "conn_1",
	projectId: "proj_1",
	environment: "production",
	settings: JSON.stringify(settings),
	secretRef: "ref",
	metadata,
});

beforeEach(() => jest.clearAllMocks());

describe("scanRepository", () => {
	it("reads only lock and manifest files, by blob, and stores a repository target", async () => {
		const gh = github();
		const out = await scanRepository(row(), { fetchImpl: gh.fetchImpl, store: memoryStore(), osvClient: osv() });
		expect(out).toMatchObject({ ok: true, commit: HEAD, branch: "main", files: 2, packages: 2, vulnerabilities: 1 });
		expect(gh.urls).toEqual([
			"/repos/acme/shop",
			"/repos/acme/shop/branches/main",
			`/repos/acme/shop/git/trees/${HEAD}?recursive=1`,
			`/repos/acme/shop/git/blobs/${LOCK_SHA}`,
			`/repos/acme/shop/git/blobs/${REQ_SHA}`,
		]);
		expect(gh.auth.every((a) => a === "Bearer gh-read-only")).toBe(true);
		const [tenant, scan, by] = saveCodeScan.mock.calls[0] as unknown as [string, Record<string, unknown> & { findings: Array<Record<string, unknown>>; components: Array<Record<string, unknown>> }, string];
		expect([tenant, by]).toEqual(["cfg_1", "repository-scan"]);
		expect(scan).toMatchObject({ app: "acme/shop", targetType: "repository", targetName: "acme/shop@main", commit: HEAD, branch: "main", scanner: "osv" });
		expect(scan.components.map((c) => [c.name, c.file, c.direct])).toEqual([["lodash", "package-lock.json", true], ["flask", "api/requirements.txt", true]]);
		expect(scan.findings[0]).toMatchObject({ ruleId: "GHSA-x", packageName: "lodash", file: "package-lock.json", severity: "HIGH" });
	});

	it("re-matches the stored package list without reading files when the head has not moved", async () => {
		const gh = github();
		db.codeScan.findFirst.mockResolvedValue({ id: "old" });
		db.codeScanComponent.findMany.mockResolvedValue([{ ecosystem: "npm", name: "lodash", version: "4.17.20", direct: true, file: "package-lock.json" }]);
		const meta = JSON.stringify({ codeDependencies: { ok: true, commit: HEAD, branch: "main", files: 2 } });
		const out = await scanRepository(row(undefined, meta), { fetchImpl: gh.fetchImpl, store: memoryStore(), osvClient: osv() });
		expect(out).toMatchObject({ ok: true, vulnerabilities: 1 });
		expect(gh.urls).toEqual(["/repos/acme/shop", "/repos/acme/shop/branches/main"]);
	});

	it("does nothing for a repository that has not opted in", async () => {
		const gh = github();
		const out = await scanRepository(row({ target: "https://github.com/acme/shop" }), { fetchImpl: gh.fetchImpl });
		expect(out.ok).toBe(false);
		expect(gh.urls).toEqual([]);
	});

	it("uses the connector's branch and records a GitHub failure without throwing, keeping the last good commit", async () => {
		const gh = github({ "/repos/acme/shop/branches/release%2F1.0": undefined });
		db.connectorInstance.findUnique.mockResolvedValue({ metadata: "{}" });
		const meta = JSON.stringify({ codeDependencies: { ok: true, commit: HEAD, branch: "release/1.0" } });
		const out = await scanRepositoryNow(row({ target: "https://github.com/acme/shop", ref: "release/1.0", dependencyScan: true }, meta), { fetchImpl: gh.fetchImpl });
		expect(out.ok).toBe(false);
		expect(gh.urls).toEqual(["/repos/acme/shop/branches/release%2F1.0"]);
		const written = JSON.parse(db.connectorInstance.update.mock.calls[0][0].data.metadata).codeDependencies;
		expect(written).toMatchObject({ ok: false, commit: HEAD });
		expect(JSON.stringify(written)).not.toContain("gh-read-only");
	});
});

describe("scanOptedInRepositories", () => {
	it("scans opted-in GitHub connectors only", async () => {
		db.connectorInstance.findMany.mockResolvedValue([
			{ ...row(), organisationId: "o" },
			{ ...row({ target: "https://github.com/acme/other" }), id: "conn_2", organisationId: "o" },
			{ ...row({ target: "https://gitlab.com/x/y", dependencyScan: true }), id: "conn_3", organisationId: "o" },
		]);
		db.connectorInstance.findUnique.mockResolvedValue({ metadata: "{}" });
		const out = await scanOptedInRepositories({ fetchImpl: github().fetchImpl, store: memoryStore(), osvClient: osv() });
		expect(out).toMatchObject({ scanned: 1, ok: 1 });
	});
});

describe("setDependencyScan", () => {
	it("turns it on in the connector's settings", async () => {
		db.connectorInstance.findUnique.mockResolvedValue({ settings: JSON.stringify({ target: "https://github.com/acme/shop", ref: "main" }), metadata: "{}" });
		const out = await setDependencyScan(row({ target: "https://github.com/acme/shop" }), true);
		expect(out).toEqual({ before: false, after: true, removedScans: 0 });
		expect(JSON.parse(db.connectorInstance.update.mock.calls[0][0].data.settings)).toEqual({ target: "https://github.com/acme/shop", ref: "main", dependencyScan: true });
		expect(db.codeScan.deleteMany).not.toHaveBeenCalled();
	});

	it("turning it off deletes what the scans stored for the repository", async () => {
		db.connectorInstance.findUnique.mockResolvedValue({ settings: JSON.stringify({ target: "https://github.com/acme/shop", dependencyScan: true }), metadata: JSON.stringify({ codeDependencies: { ok: true }, aiCode: { at: "x" } }) });
		db.codeScan.deleteMany.mockResolvedValue({ count: 3 });
		const out = await setDependencyScan(row(), false);
		expect(out).toEqual({ before: true, after: false, removedScans: 3 });
		expect(db.codeScan.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg_1", app: "acme/shop", targetType: "repository" } });
		expect(JSON.parse(db.connectorInstance.update.mock.calls[1][0].data.metadata)).toEqual({ aiCode: { at: "x" } });
	});
});
