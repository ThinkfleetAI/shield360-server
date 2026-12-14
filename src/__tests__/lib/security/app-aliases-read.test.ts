/**
 * @jest-environment node
 *
 * SHIELD: app identity — the environment's route → service index
 * (lib/security/app-aliases-read.ts).
 *
 * Covers: every read names the environment asked for (Edge instances by
 * databaseConfigId, traces and services through that environment's own
 * readers), so one environment's routes never alias another's apps; AI routes
 * are left out; a part that fails is left out and the rest still answer; the
 * index is cached per environment; a malformed app name resolves to nothing.
 */
const mockIntelligence = jest.fn();
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: unknown[]) => mockIntelligence(...a) }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { edgeInstance: { findMany: jest.fn() } } }));
jest.mock("@/lib/security/patch-feed/edge-links", () => ({ readEdgeServiceLinks: jest.fn(), readEdgeRouteApps: jest.fn(), readEdgeHostLinks: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import prisma from "@/lib/prisma";
import { readAppAliasIndex, resolveAppAliases } from "@/lib/security/app-aliases-read";
import { readEdgeHostLinks, readEdgeRouteApps, readEdgeServiceLinks } from "@/lib/security/patch-feed/edge-links";

const NOW = new Date("2026-12-02T12:00:00Z");
let seq = 0;
/** A fresh environment id per test: the index is cached per environment. */
const env = (name: string) => `cfg_${name}_${++seq}`;

/** Two environments' data, each returned only when that environment is asked for. */
function twoEnvironments(a: string, b: string) {
	(prisma.edgeInstance.findMany as jest.Mock).mockImplementation(async ({ where }: { where: { databaseConfigId: string } }) =>
		where.databaseConfigId === a
			? [{ routes: [{ name: "shop-web", ai: false, app: "shop", upstreamHost: "shop-frontend.shop-prod.svc" }, { name: "llm", ai: true, app: "shop", upstreamHost: "api.openai.com" }] }]
			: where.databaseConfigId === b
				? [{ routes: [{ name: "shop-web", ai: false, app: "shop", upstreamHost: "other-frontend.other.svc" }] }]
				: []
	);
	mockIntelligence.mockImplementation(async (_q: unknown, _kind: string, tenant: string) => ({ data: tenant === a ? [{ app: "shop-frontend" }] : tenant === b ? [{ app: "other-frontend" }] : [], err: null }));
	(readEdgeServiceLinks as jest.Mock).mockResolvedValue([]);
	(readEdgeRouteApps as jest.Mock).mockResolvedValue([]);
	(readEdgeHostLinks as jest.Mock).mockResolvedValue([]);
}

beforeEach(() => jest.clearAllMocks());

describe("readAppAliasIndex", () => {
	it("reads only the environment asked for, and keeps environments apart", async () => {
		const a = env("a");
		const b = env("b");
		twoEnvironments(a, b);
		const ia = await readAppAliasIndex(a, NOW);
		const ib = await readAppAliasIndex(b, NOW);
		expect(ia.routeServices).toEqual({ "shop-web": ["shop-frontend"] });
		expect(ib.routeServices).toEqual({ "shop-web": ["other-frontend"] });
		for (const call of (prisma.edgeInstance.findMany as jest.Mock).mock.calls) expect([a, b]).toContain(call[0].where.databaseConfigId);
		for (const reader of [readEdgeServiceLinks, readEdgeRouteApps, readEdgeHostLinks]) expect((reader as jest.Mock).mock.calls.map((c) => c[0]).sort()).toEqual([a, b].sort());
		expect(mockIntelligence.mock.calls.map((c) => c[2]).sort()).toEqual([a, b].sort());
		// A's apps never pick up B's routes.
		expect((await resolveAppAliases(a, "other-frontend", NOW))?.routes).toEqual([]);
		expect((await resolveAppAliases(a, "shop-frontend", NOW))?.routes).toEqual(["shop-web"]);
	});

	it("leaves out AI routes, which front a model vendor", async () => {
		const a = env("ai");
		twoEnvironments(a, "none");
		const index = await readAppAliasIndex(a, NOW);
		expect(Object.keys(index.routeEdgeApp)).toEqual(["shop-web"]);
	});

	it("answers from what could be read when a part fails, and caches per environment", async () => {
		const a = env("partial");
		twoEnvironments(a, "none");
		(prisma.edgeInstance.findMany as jest.Mock).mockRejectedValue(new Error("db down"));
		(readEdgeServiceLinks as jest.Mock).mockRejectedValue(new Error("traces down"));
		(readEdgeRouteApps as jest.Mock).mockResolvedValue([{ route: "shop-web", app: "shop" }]);
		(readEdgeHostLinks as jest.Mock).mockResolvedValue([{ route: "shop-web", service: "shop-frontend", traces: 9 }]);
		const index = await readAppAliasIndex(a, NOW);
		expect(index.routeServices).toEqual({ "shop-web": ["shop-frontend"] });
		expect(index.routeEdgeApp).toEqual({ "shop-web": "shop" });
		await readAppAliasIndex(a, NOW);
		expect(readEdgeRouteApps).toHaveBeenCalledTimes(1);
	});

	it("resolves a malformed name to nothing, and no environment to an empty index", async () => {
		const a = env("bad");
		twoEnvironments(a, "none");
		expect(await resolveAppAliases(a, "x' OR 1=1", NOW)).toBeNull();
		expect(await readAppAliasIndex("", NOW)).toEqual({ routeServices: {}, routeEdgeApp: {}, services: [] });
		expect(prisma.edgeInstance.findMany).not.toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ databaseConfigId: "" }) }));
	});
});
