const prismaMock = {
	vulnPackageQuery: { findMany: jest.fn(), upsert: jest.fn((args: unknown) => ({ op: "upsertQuery", args })), deleteMany: jest.fn() },
	vulnAdvisory: { findMany: jest.fn(), upsert: jest.fn((args: unknown) => ({ op: "upsertAdvisory", args })) },
	$transaction: jest.fn(async (ops: unknown[]) => ops),
	$executeRaw: jest.fn(async () => 3),
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return prismaMock; } }));

import { toOsvPackage } from "@/lib/security/code/osv";
import { pruneVulnCache, prismaVulnCache } from "@/lib/security/code/vuln-cache";

describe("prismaVulnCache", () => {
	beforeEach(() => jest.clearAllMocks());

	it("reads only fresh rows for the exact versions asked about", async () => {
		prismaMock.vulnPackageQuery.findMany.mockResolvedValue([
			{ ecosystem: "npm", name: "lodash", version: "4.17.20", advisoryIds: ["GHSA-1"] },
			{ ecosystem: "npm", name: "lodash", version: "4.17.21", advisoryIds: [] },
		]);
		const pkg = toOsvPackage({ ecosystem: "npm", name: "lodash", version: "4.17.20" })!;
		const since = new Date("2026-11-01T00:00:00Z");
		const out = await prismaVulnCache.readQueries([pkg], since);
		expect(Array.from(out.entries())).toEqual([[pkg.key, ["GHSA-1"]]]);
		expect(prismaMock.vulnPackageQuery.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { checkedAt: { gt: since }, name: { in: ["lodash"] } } }));
	});

	it("upserts package rows and advisories in transactions", async () => {
		const at = new Date("2026-11-03T00:00:00Z");
		const pkg = toOsvPackage({ ecosystem: "pypi", name: "Django", version: "4.2.0" })!;
		await prismaVulnCache.writeQueries([{ pkg, advisoryIds: ["PYSEC-1"] }], at);
		expect(prismaMock.vulnPackageQuery.upsert).toHaveBeenCalledWith({
			where: { ecosystem_name_version: { ecosystem: "pypi", name: "django", version: "4.2.0" } },
			create: { ecosystem: "pypi", name: "django", version: "4.2.0", advisoryIds: ["PYSEC-1"], checkedAt: at },
			update: { advisoryIds: ["PYSEC-1"], checkedAt: at },
		});
		expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
	});

	it("turns stored rows back into advisories, dropping malformed affected entries", async () => {
		prismaMock.vulnAdvisory.findMany.mockResolvedValue([
			{ id: "GHSA-1", modified: new Date(), published: null, withdrawn: null, summary: "s", aliases: [], severity: "BOGUS", cvss: null, cwe: [], source: "ghsa", affected: [{ ecosystem: "npm", name: "x", fixed: ["1"] }, { name: 3 }] },
		]);
		const out = await prismaVulnCache.readAdvisories(["GHSA-1", "GHSA-1"]);
		expect(out.get("GHSA-1")).toMatchObject({ severity: "UNKNOWN", source: "ghsa", affected: [{ ecosystem: "npm", name: "x", fixed: ["1"] }] });
	});

	it("prunes unchecked package rows and unreferenced advisories", async () => {
		prismaMock.vulnPackageQuery.deleteMany.mockResolvedValue({ count: 2 });
		const out = await pruneVulnCache(new Date("2026-11-03T00:00:00Z"));
		expect(out).toEqual({ queries: 2, advisories: 3 });
		expect(prismaMock.vulnPackageQuery.deleteMany).toHaveBeenCalledWith({ where: { checkedAt: { lt: new Date("2026-10-04T00:00:00Z") } } });
	});
});
