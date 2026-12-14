import {
	advisorySource,
	fixedVersionFor,
	matchPackages,
	OsvClient,
	osvBaseUrl,
	parseOsvVuln,
	QUERY_BATCH,
	toOsvPackage,
	type Advisory,
	type OsvPackage,
	type VulnCacheStore,
} from "@/lib/security/code/osv";

function memoryStore(): VulnCacheStore & { queries: Map<string, { ids: string[]; at: Date }>; advisories: Map<string, Advisory> } {
	const queries = new Map<string, { ids: string[]; at: Date }>();
	const advisories = new Map<string, Advisory>();
	return {
		queries,
		advisories,
		async readQueries(packages: OsvPackage[], since: Date) {
			const out = new Map<string, string[]>();
			for (const p of packages) {
				const row = queries.get(p.key);
				if (row && row.at > since) out.set(p.key, row.ids);
			}
			return out;
		},
		async writeQueries(rows, at) {
			for (const r of rows) queries.set(r.pkg.key, { ids: r.advisoryIds, at });
		},
		async readAdvisories(ids) {
			return new Map(ids.filter((id) => advisories.has(id)).map((id) => [id, advisories.get(id)!]));
		},
		async writeAdvisories(list) {
			for (const a of list) advisories.set(a.id, a);
		},
	};
}

const LODASH_VULN = {
	id: "GHSA-35jh-r3h4-6jhm",
	modified: "2024-01-02T00:00:00Z",
	published: "2021-05-06T00:00:00Z",
	summary: "Command Injection in lodash",
	aliases: ["CVE-2021-23337"],
	severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H" }],
	database_specific: { severity: "HIGH", cwe_ids: ["CWE-77", "CWE-94"] },
	affected: [
		{ package: { ecosystem: "npm", name: "lodash" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.17.21" }] }] },
		{ package: { ecosystem: "npm", name: "lodash-es" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "4.17.21" }] }] },
	],
};

type Call = { url: string; body: unknown };

function fakeOsv(handlers: { batch?: (queries: Array<{ package: { name: string; ecosystem: string }; version: string }>) => unknown; vulns?: Record<string, unknown>; fail?: boolean }) {
	const calls: Call[] = [];
	const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
		const body = init?.body ? JSON.parse(String(init.body)) : undefined;
		calls.push({ url, body });
		if (handlers.fail) return new Response("down", { status: 503 });
		if (url.endsWith("/v1/querybatch")) return Response.json(handlers.batch!(body.queries));
		const id = decodeURIComponent(url.split("/v1/vulns/")[1]);
		const vuln = handlers.vulns?.[id];
		return vuln ? Response.json(vuln) : new Response("{}", { status: 404 });
	});
	return { calls, fetchImpl, client: new OsvClient(fetchImpl as unknown as typeof fetch, "https://osv.test") };
}

describe("toOsvPackage", () => {
	it("maps ecosystems and normalizes names and versions", () => {
		expect(toOsvPackage({ ecosystem: "pip", name: "Django_REST.framework", version: "3.1" })).toMatchObject({ ecosystem: "pypi", name: "django-rest-framework" });
		expect(toOsvPackage({ ecosystem: "gomod", name: "golang.org/x/net", version: "v0.17.0" })).toMatchObject({ ecosystem: "go", version: "0.17.0" });
		expect(toOsvPackage({ ecosystem: "runtime", name: "go", version: "go1.22.1" })).toMatchObject({ ecosystem: "go", name: "stdlib", version: "1.22.1" });
		expect(toOsvPackage({ ecosystem: "nuget", name: "Newtonsoft.Json", version: "12.0.1" })).toMatchObject({ name: "newtonsoft.json" });
		expect(toOsvPackage({ ecosystem: "runtime", name: "node", version: "20.1.0" })).toBeNull();
		expect(toOsvPackage({ ecosystem: "hackage", name: "aeson", version: "1" })).toBeNull();
		expect(toOsvPackage({ ecosystem: "npm", name: "a b", version: "1" })).toBeNull();
		expect(toOsvPackage({ ecosystem: "npm", name: "left-pad", version: "^1.0.0" })).toBeNull();
	});
});

describe("parseOsvVuln", () => {
	it("keeps what a finding needs, scored from the CVSS vector", () => {
		const a = parseOsvVuln(LODASH_VULN)!;
		expect(a).toMatchObject({ id: "GHSA-35jh-r3h4-6jhm", severity: "HIGH", cvss: 7.2, cwe: ["CWE-77", "CWE-94"], aliases: ["CVE-2021-23337"], source: "ghsa", withdrawn: null });
		expect(a.affected).toEqual([
			{ ecosystem: "npm", name: "lodash", fixed: ["4.17.21"] },
			{ ecosystem: "npm", name: "lodash-es", fixed: ["4.17.21"] },
		]);
	});

	it("falls back to the database's label, then the affected entry's, and refuses records without an id", () => {
		expect(parseOsvVuln({ id: "PYSEC-2024-1", modified: "2024-01-01T00:00:00Z", database_specific: { severity: "MODERATE" } })!.severity).toBe("MEDIUM");
		expect(parseOsvVuln({ id: "OSV-1", modified: "2024-01-01T00:00:00Z", affected: [{ package: { ecosystem: "npm", name: "x" }, ecosystem_specific: { severity: "low" } }] })!.severity).toBe("LOW");
		expect(parseOsvVuln({ id: "OSV-2", modified: "2024-01-01T00:00:00Z" })!.severity).toBe("UNKNOWN");
		expect(parseOsvVuln({ modified: "2024-01-01T00:00:00Z" })).toBeNull();
		expect(parseOsvVuln({ id: "x y", modified: "2024-01-01T00:00:00Z" })).toBeNull();
		expect(parseOsvVuln("nope")).toBeNull();
	});

	it("strips control characters from text", () => {
		expect(parseOsvVuln({ id: "GO-2024-1", modified: "2024-01-01T00:00:00Z", summary: "line\nbreak\u0007" })!.summary).toBe("line break");
	});

	it("names the source database", () => {
		expect(["GHSA-x", "PYSEC-1", "GO-1", "RUSTSEC-1", "MAL-1", "CVE-1"].map(advisorySource)).toEqual(["ghsa", "pysec", "go", "rustsec", "malicious", "osv"]);
	});
});

describe("fixedVersionFor", () => {
	it("joins the package's own fixed versions and ignores other packages", () => {
		const a = parseOsvVuln({ ...LODASH_VULN, affected: [...LODASH_VULN.affected, { package: { ecosystem: "npm", name: "lodash" }, ranges: [{ events: [{ introduced: "5.0.0" }, { fixed: "5.0.1" }] }] }] })!;
		expect(fixedVersionFor(a, toOsvPackage({ ecosystem: "npm", name: "lodash", version: "4.17.20" })!)).toBe("4.17.21, 5.0.1");
		expect(fixedVersionFor(a, toOsvPackage({ ecosystem: "npm", name: "underscore", version: "1" })!)).toBeNull();
	});

	it("writes Go module versions with their v", () => {
		const a = parseOsvVuln({ id: "GO-2023-1", modified: "2024-01-01T00:00:00Z", affected: [{ package: { ecosystem: "Go", name: "golang.org/x/net" }, ranges: [{ events: [{ introduced: "0" }, { fixed: "0.17.0" }] }] }] })!;
		expect(fixedVersionFor(a, toOsvPackage({ ecosystem: "go", name: "golang.org/x/net", version: "v0.10.0" })!)).toBe("v0.17.0");
	});
});

describe("osvBaseUrl", () => {
	it("accepts an https mirror only", () => {
		expect(osvBaseUrl({ SHIELD360_OSV_URL: "https://osv.internal/api/" } as unknown as NodeJS.ProcessEnv)).toBe("https://osv.internal/api");
		expect(osvBaseUrl({ SHIELD360_OSV_URL: "http://osv.internal" } as unknown as NodeJS.ProcessEnv)).toBe("https://api.osv.dev");
		expect(osvBaseUrl({} as unknown as NodeJS.ProcessEnv)).toBe("https://api.osv.dev");
	});
});

describe("matchPackages", () => {
	const now = new Date("2026-11-03T12:00:00Z");
	const lodashOnly = (queries: Array<{ package: { name: string }; version: string }>) => ({
		results: queries.map((q) => (q.package.name === "lodash" ? { vulns: [{ id: LODASH_VULN.id, modified: LODASH_VULN.modified }] } : {})),
	});

	it("asks OSV once, reads each advisory once, and answers the next call from the cache", async () => {
		const store = memoryStore();
		const osv = fakeOsv({ batch: lodashOnly, vulns: { [LODASH_VULN.id]: LODASH_VULN } });
		const pkgs = [
			{ ecosystem: "npm", name: "lodash", version: "4.17.20" },
			{ ecosystem: "npm", name: "express", version: "4.21.2" },
			{ ecosystem: "runtime", name: "node", version: "20.1.0" },
		];
		const first = await matchPackages(pkgs, { store, client: osv.client, now });
		expect(first).toMatchObject({ checked: 2, unsupported: 1, failed: 0, complete: true });
		expect(first.matches).toHaveLength(1);
		expect(first.matches[0]).toMatchObject({ pkg: pkgs[0], fixedVersion: "4.17.21", advisory: { id: LODASH_VULN.id, severity: "HIGH" } });
		const sent = osv.calls[0].body as { queries: unknown[] };
		// Only names and versions leave: no app, path or organization.
		expect(sent.queries).toEqual([
			{ package: { ecosystem: "npm", name: "lodash" }, version: "4.17.20" },
			{ package: { ecosystem: "npm", name: "express" }, version: "4.21.2" },
		]);
		expect(osv.calls).toHaveLength(2);

		const second = await matchPackages(pkgs, { store, client: osv.client, now: new Date(now.getTime() + 3600_000) });
		expect(second.matches).toHaveLength(1);
		expect(osv.calls).toHaveLength(2);
	});

	it("re-reads an advisory OSV reports as modified", async () => {
		const store = memoryStore();
		const osv = fakeOsv({ batch: lodashOnly, vulns: { [LODASH_VULN.id]: LODASH_VULN } });
		const pkgs = [{ ecosystem: "npm", name: "lodash", version: "4.17.20" }];
		await matchPackages(pkgs, { store, client: osv.client, now });
		const later = { ...LODASH_VULN, modified: "2026-11-01T00:00:00Z", database_specific: { severity: "CRITICAL" }, severity: [] };
		const osv2 = fakeOsv({ batch: (q) => ({ results: q.map(() => ({ vulns: [{ id: LODASH_VULN.id, modified: later.modified }] })) }), vulns: { [LODASH_VULN.id]: later } });
		const result = await matchPackages(pkgs, { store, client: osv2.client, now: new Date(now.getTime() + 21 * 3600_000) });
		expect(result.matches[0].advisory.severity).toBe("CRITICAL");
	});

	it("skips withdrawn advisories", async () => {
		const store = memoryStore();
		const osv = fakeOsv({ batch: lodashOnly, vulns: { [LODASH_VULN.id]: { ...LODASH_VULN, withdrawn: "2025-01-01T00:00:00Z" } } });
		const result = await matchPackages([{ ecosystem: "npm", name: "lodash", version: "4.17.20" }], { store, client: osv.client, now });
		expect(result.matches).toEqual([]);
		expect(result.complete).toBe(true);
	});

	it("reports an outage as failed packages, never as clean ones, and caches nothing", async () => {
		const store = memoryStore();
		const osv = fakeOsv({ fail: true });
		const result = await matchPackages([{ ecosystem: "npm", name: "lodash", version: "4.17.20" }], { store, client: osv.client, now });
		expect(result).toMatchObject({ matches: [], checked: 0, failed: 1, complete: false });
		expect(result.error).toMatch(/OSV returned 503/);
		expect(store.queries.size).toBe(0);
		// One retry, then give up.
		expect(osv.calls).toHaveLength(2);
	});

	it("does nothing when lookups are turned off", async () => {
		const osv = fakeOsv({ batch: lodashOnly });
		const result = await matchPackages([{ ecosystem: "npm", name: "lodash", version: "1" }], { store: memoryStore(), client: osv.client, now, env: { SHIELD360_OSV: "off" } as unknown as NodeJS.ProcessEnv });
		expect(result).toMatchObject({ complete: false, failed: 1 });
		expect(osv.calls).toHaveLength(0);
	});

	it("splits large lists into bounded requests", async () => {
		const osv = fakeOsv({ batch: (q) => ({ results: q.map(() => ({})) }) });
		const pkgs = Array.from({ length: QUERY_BATCH + 5 }, (_, i) => ({ ecosystem: "npm", name: `pkg-${i}`, version: "1.0.0" }));
		const result = await matchPackages(pkgs, { store: memoryStore(), client: osv.client, now });
		expect(result.checked).toBe(QUERY_BATCH + 5);
		expect(osv.calls.map((c) => (c.body as { queries: unknown[] }).queries.length)).toEqual([QUERY_BATCH, 5]);
	});

	it("follows OSV's page tokens", async () => {
		let page = 0;
		const osv = fakeOsv({
			batch: (q) => {
				page += 1;
				return page === 1 ? { results: q.map(() => ({ vulns: [{ id: "GHSA-a" }], next_page_token: "t1" })) } : { results: q.map(() => ({ vulns: [{ id: "GHSA-b" }] })) };
			},
			vulns: { "GHSA-a": { id: "GHSA-a", modified: "2024-01-01T00:00:00Z" }, "GHSA-b": { id: "GHSA-b", modified: "2024-01-01T00:00:00Z" } },
		});
		const result = await matchPackages([{ ecosystem: "npm", name: "x", version: "1.0.0" }], { store: memoryStore(), client: osv.client, now });
		expect(result.matches.map((m) => m.advisory.id).sort()).toEqual(["GHSA-a", "GHSA-b"]);
		expect((osv.calls[1].body as { queries: Array<{ page_token?: string }> }).queries[0].page_token).toBe("t1");
	});
});
