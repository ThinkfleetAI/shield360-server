/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — the code-scan SBOM as a package source for
 * Known CVEs, the daily advisory import and CVE impact detection.
 *
 * Covers: lock-file and purl ecosystems mapped to advisory ecosystems,
 * component rows as sightings (scan times, sources, per-app dedupe), scoped
 * and bounded reads, code-scan sightings merged with runtime ones on the
 * Known CVEs screen (and not going stale with time), the "code_components"
 * unavailable part, and the import's per-environment package list (code-scan
 * packages queried at OSV and handed to detection; a failed read is not).
 */
const findMany = jest.fn();
const groupBy = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		codeScanComponent: { findMany: (...a: unknown[]) => findMany(...a), groupBy: (...a: unknown[]) => groupBy(...a) },
		raspSetting: { findMany: jest.fn(async () => []) },
		virtualPatchProtection: { findMany: jest.fn(async () => []) },
	},
}));
const collector = jest.fn();
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: unknown[]) => collector(...a) }));
jest.mock("@/lib/platform/edge/store", () => ({ getEdgeSettings: jest.fn(async () => null) }));
jest.mock("@/lib/security/rules/store", () => ({ getRuleSet: jest.fn(async () => null) }));
jest.mock("@/lib/security/rules/read", () => ({ appRoutesOf: jest.fn(() => ({})), readHits: jest.fn(), readInventory: jest.fn() }));
jest.mock("@/lib/security/rasp/defaults", () => ({ effectiveRaspSettings: (s: unknown) => s, getRaspDefaults: jest.fn(async () => ({ defaults: {} })) }));
jest.mock("@/lib/security/patch-feed/catalog", () => ({ ensurePatchFeed: jest.fn(async () => undefined) }));
jest.mock("@/lib/security/patch-feed/effective", () => ({
	activePatchFeed: () => null,
	BUNDLED_CATALOG: { edgePacks: [], advisories: [], sdkRules: [] },
	getAdvisories: () => [
		{ id: "GHSA-673q-mjm6-r5xr", aliases: [], ecosystem: "npm", packages: ["next"], severity: "critical", title: "Next.js flaw", ranges: [["16.0.0", "16.3.9"]], references: [] },
		{ id: "PYSEC-1", aliases: [], ecosystem: "pypi", packages: ["django"], severity: "high", title: "Django flaw", ranges: [["4.0", "4.2.20"]], references: [] },
	],
	getEdgeRulePacks: () => [],
	getSdkPatchRules: () => [],
}));
jest.mock("@/lib/security/patch-feed/import-store", () => ({
	latestImportRun: jest.fn(async () => null),
	readImportedFor: jest.fn(async () => []),
	readImportedPackages: jest.fn(async () => []),
	readSignals: jest.fn(async () => ({})),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: no Edge route → service links here (edge-links.test.ts covers them).
jest.mock("@/lib/security/patch-feed/edge-links", () => ({ ...jest.requireActual("@/lib/security/patch-feed/edge-links"), readEdgeServiceLinks: jest.fn(async () => []) }));

import { advisoryEcosystem, codePackageRefs, codeSightings, MAX_CODE_COMPONENT_ROWS, MAX_CODE_PACKAGES, readCodePackages, readCodeSightings } from "@/lib/security/patch-feed/code-components";
import { componentsUnavailable, readExposuresWithLayers } from "@/lib/security/patch-feed/exposure-read";
import { environmentRefs, runKnownCveImport, type ImportStore } from "@/lib/security/patch-feed/import-run";
import { OsvClient } from "@/lib/security/code/osv";

const ENV = "11111111-2222-3333-4444-555555555555";
const NOW = new Date("2026-11-22T12:00:00Z");
const DAY = 86_400_000;

const row = (app: string, name: string, version: string, ecosystem: string, purl: string | null, scannedAt: Date, targetType = "filesystem") => ({ app, name, version, ecosystem, purl, scan: { createdAt: scannedAt, targetType } });

beforeEach(() => {
	findMany.mockReset();
	groupBy.mockReset();
	collector.mockReset();
});

describe("advisoryEcosystem", () => {
	it("maps lock-file ecosystems to the advisory ecosystems the matcher uses", () => {
		for (const e of ["bun", "pnpm", "yarn", "npm"]) expect(advisoryEcosystem(e)).toBe("npm");
		for (const e of ["pip", "poetry", "uv", "pipenv"]) expect(advisoryEcosystem(e)).toBe("pypi");
		expect(advisoryEcosystem("cargo")).toBe("cargo");
		expect(advisoryEcosystem("gomod")).toBe("go");
		expect(advisoryEcosystem("composer")).toBe("packagist");
		expect(advisoryEcosystem("nuget")).toBe("nuget");
		expect(advisoryEcosystem("gradle")).toBe("maven");
	});

	it("prefers the purl type over the lock-file ecosystem", () => {
		expect(advisoryEcosystem("bun", "pkg:npm/next@16.3.8")).toBe("npm");
		expect(advisoryEcosystem("npm", "pkg:pypi/django@4.1")).toBe("pypi");
		expect(advisoryEcosystem("cargo", "pkg:cargo/serde@1.0.0")).toBe("cargo");
		expect(advisoryEcosystem("", "pkg:golang/golang.org/x/net@v0.1.0")).toBe("go");
		expect(advisoryEcosystem("", "pkg:composer/laravel/framework@10.0.0")).toBe("packagist");
	});

	it("answers null where no advisory applies", () => {
		expect(advisoryEcosystem("bundler")).toBeNull(); // RubyGems: no advisories imported for it
		expect(advisoryEcosystem("npm", "pkg:deb/debian/openssl@3.0")).toBeNull();
		expect(advisoryEcosystem("alpine")).toBeNull();
		expect(advisoryEcosystem(null, null)).toBeNull();
	});
});

describe("codeSightings", () => {
	it("dedupes per app and package version, with first and last seen from the scan times", () => {
		const a = new Date(NOW.getTime() - 3 * DAY);
		const b = new Date(NOW.getTime() - DAY);
		const out = codeSightings([
			row("fairlyfam-web", "next", "16.3.8", "bun", "pkg:npm/next@16.3.8", a),
			row("fairlyfam-web", "next", "16.3.8", "pnpm", null, b),
			row("fairlyfam-api", "next", "16.3.8", "bun", "pkg:npm/next@16.3.8", b),
			row("fairlyfam-api", "nokogiri", "1.0", "bundler", "pkg:gem/nokogiri@1.0", b),
			row("fairlyfam-api", "", "1.0", "npm", null, b),
		]);
		expect(out).toEqual([
			{ app: "fairlyfam-web", ecosystem: "npm", name: "next", version: "16.3.8", source: "code_scan", firstSeen: a.toISOString(), lastSeen: b.toISOString() },
			{ app: "fairlyfam-api", ecosystem: "npm", name: "next", version: "16.3.8", source: "code_scan", firstSeen: b.toISOString(), lastSeen: b.toISOString() },
		]);
	});

	it("keeps a runtime target's packages as runtime sightings", () => {
		expect(codeSightings([row("shop", "lodash", "4.17.20", "npm", null, NOW, "runtime")])[0].source).toBe("runtime");
	});

	it("dedupes package refs across apps", () => {
		expect(
			codePackageRefs([
				{ name: "next", version: "16.3.8", ecosystem: "bun", purl: "pkg:npm/next@16.3.8" },
				{ name: "next", version: "16.3.8", ecosystem: "yarn", purl: null },
				{ name: "serde", version: "1.0.0", ecosystem: "cargo", purl: null },
				{ name: "rails", version: "7.0", ecosystem: "bundler", purl: null },
			])
		).toEqual([
			{ ecosystem: "npm", name: "next", version: "16.3.8" },
			{ ecosystem: "cargo", name: "serde", version: "1.0.0" },
		]);
	});
});

describe("code-scan reads", () => {
	it("read only the environment's components, bounded", async () => {
		findMany.mockResolvedValue([]);
		groupBy.mockResolvedValue([]);
		await readCodeSightings(ENV);
		await readCodePackages(ENV);
		expect(findMany.mock.calls[0][0]).toMatchObject({ where: { databaseConfigId: ENV }, take: MAX_CODE_COMPONENT_ROWS });
		expect(groupBy.mock.calls[0][0]).toMatchObject({ where: { databaseConfigId: ENV }, take: MAX_CODE_PACKAGES });
	});

	it("read nothing without an environment", async () => {
		expect(await readCodeSightings("")).toEqual([]);
		expect(await readCodePackages("")).toEqual([]);
		expect(findMany).not.toHaveBeenCalled();
		expect(groupBy).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------- Known CVEs

describe("readExposuresWithLayers with code scans", () => {
	it("matches code-scan packages beside runtime ones and names the source", async () => {
		const scanned = new Date(NOW.getTime() - 30 * DAY); // older than the stale window: still the latest scan
		collector.mockResolvedValue({ data: [{ app: "shop", ecosystem: "pypi", name: "Django", version: "4.1", first_seen: "2026-11-20 00:00:00", last_seen: "2026-11-22 00:00:00" }] });
		findMany.mockResolvedValue([row("fairlyfam-web", "next", "16.3.8", "bun", "pkg:npm/next@16.3.8", scanned), row("shop", "django", "4.1", "pip", null, scanned)]);
		const { list } = await readExposuresWithLayers(ENV, NOW);
		expect(list.unavailable).toEqual([]);
		expect(findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: ENV });
		const next = list.exposures.find((e) => e.advisory === "GHSA-673q-mjm6-r5xr")!;
		expect(next.assets).toEqual([expect.objectContaining({ name: "fairlyfam-web", package: "next", version: "16.3.8", status: "affected", sources: ["code_scan"], lastSeen: scanned.toISOString() })]);
		expect(next.resolved).toBe(false);
		const django = list.exposures.find((e) => e.advisory === "PYSEC-1")!;
		expect(django.assets).toEqual([expect.objectContaining({ name: "shop", status: "affected", sources: ["code_scan", "runtime"] })]);
	});

	it("names code_components unavailable when the SBOM cannot be read, and still shows runtime exposures", async () => {
		collector.mockResolvedValue({ data: [{ app: "shop", ecosystem: "pypi", name: "django", version: "4.1", first_seen: "2026-11-20 00:00:00", last_seen: "2026-11-22 00:00:00" }] });
		findMany.mockRejectedValue(new Error("db down"));
		const { list } = await readExposuresWithLayers(ENV, NOW);
		expect(list.unavailable).toEqual(["code_components"]);
		expect(componentsUnavailable(list.unavailable)).toBe(true);
		expect(list.exposures.map((e) => e.advisory)).toEqual(["PYSEC-1"]);
	});

	it("keeps components meaning the runtime read", async () => {
		collector.mockResolvedValue({ err: "boom" });
		findMany.mockResolvedValue([row("fairlyfam-web", "next", "16.3.8", "bun", null, NOW)]);
		const { list } = await readExposuresWithLayers(ENV, NOW);
		// SHIELD: the same collector read tells which apps run the SDK, so it is named too.
		expect(list.unavailable).toEqual(["components", "sdk_apps"]);
		expect(list.exposures.map((e) => e.advisory)).toEqual(["GHSA-673q-mjm6-r5xr"]);
	});
});

// ---------------------------------------------------------------- import and detection inputs

function store(over: Partial<ImportStore> = {}): ImportStore {
	return {
		environments: async () => [ENV],
		readComponents: async () => [{ ecosystem: "npm", name: "lodash", version: "4.17.20" }],
		readCodeComponents: async () => [
			{ ecosystem: "npm", name: "next", version: "16.3.8" },
			{ ecosystem: "npm", name: "lodash", version: "4.17.20" },
		],
		queries: { readQueries: async () => new Map(), writeQueries: async () => undefined },
		storedModified: async () => new Map(),
		writeRecords: async () => undefined,
		heldCves: async () => [],
		writeSignals: async () => undefined,
		startRun: async () => "run",
		finishRun: async () => undefined,
		...over,
	};
}

describe("the import's package list", () => {
	it("merges runtime and code-scan packages, deduped", async () => {
		const out = await environmentRefs(store(), ENV, NOW);
		expect(out.failed).toBe(false);
		expect(out.refs).toEqual([
			{ ecosystem: "npm", name: "lodash", version: "4.17.20" },
			{ ecosystem: "npm", name: "next", version: "16.3.8" },
		]);
	});

	it("is failed, but keeps what it read, when either source fails", async () => {
		const code = await environmentRefs(store({ readCodeComponents: async () => Promise.reject(new Error("pg")) }), ENV, NOW);
		expect(code).toEqual({ refs: [{ ecosystem: "npm", name: "lodash", version: "4.17.20" }], failed: true });
		const runtime = await environmentRefs(store({ readComponents: async () => Promise.reject(new Error("ch")) }), ENV, NOW);
		expect(runtime.failed).toBe(true);
		expect(runtime.refs.map((r) => r.name)).toEqual(["next", "lodash"]);
	});

	it("asks OSV about code-scan packages and hands them to detection", async () => {
		const asked: string[] = [];
		const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
			if (url.endsWith("/v1/querybatch")) {
				const body = JSON.parse(String(init?.body)) as { queries: { package: { name: string }; version: string }[] };
				asked.push(...body.queries.map((q) => `${q.package.name}@${q.version}`));
				return Response.json({ results: body.queries.map(() => ({})) });
			}
			return new Response("unexpected", { status: 599 });
		});
		const seen = new Map<string, string[]>();
		const result = await runKnownCveImport({
			store: store(),
			client: new OsvClient(fetchImpl as unknown as typeof fetch, "https://api.osv.dev", 1000),
			now: NOW,
			env: { SHIELD360_KNOWN_CVE_IMPORT: "on" } as unknown as NodeJS.ProcessEnv,
			sleep: async () => undefined,
			onComponents: (tenant, refs) => seen.set(tenant, refs.map((r) => `${r.name}@${r.version}`)),
		});
		expect(result.packages).toBe(2);
		expect(asked.sort()).toEqual(["lodash@4.17.20", "next@16.3.8"]);
		expect(seen.get(ENV)?.sort()).toEqual(["lodash@4.17.20", "next@16.3.8"]);
	});

	it("does not hand detection an incomplete read (missing packages would look fixed)", async () => {
		const onComponents = jest.fn();
		const result = await runKnownCveImport({
			store: store({ readCodeComponents: async () => Promise.reject(new Error("pg")) }),
			client: new OsvClient((async () => Response.json({ results: [{}] })) as unknown as typeof fetch, "https://api.osv.dev", 1000),
			now: NOW,
			env: { SHIELD360_KNOWN_CVE_IMPORT: "on" } as unknown as NodeJS.ProcessEnv,
			sleep: async () => undefined,
			onComponents,
		});
		expect(result.failedEnvironments).toBe(1);
		expect(result.packages).toBe(1);
		expect(onComponents).not.toHaveBeenCalled();
	});
});
