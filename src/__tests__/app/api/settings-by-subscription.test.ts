/**
 * @jest-environment node
 */

// SHIELD: Settings by subscription — the server half. Settings entries a
// hosted plan leaves out are refused by the routes behind them, through the
// plan's feature gate (withRouteAccess `feature`, lib/rbac/entitlements.ts
// entitled()) or the module gate. Where no plan provider is registered
// (self-hosted, community) the feature gate lets everything through.

import { readFileSync } from "fs";
import { join } from "path";

jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => ({ kind: "user", userId: "u1", organisationId: "org-1", roleKey: "owner", permissions: new Set(["*"]) })),
}));
jest.mock("@/lib/modules/enforcement", () => ({
	...jest.requireActual("@/lib/modules/enforcement"),
	refuseMissingModule: jest.fn(async () => null),
}));
jest.mock("@/lib/licensing/enforcement", () => ({
	...jest.requireActual("@/lib/licensing/enforcement"),
	refuseChangeForAccess: jest.fn(async () => null),
}));

import { withRouteAccess } from "@/lib/access/route-access";
import { useEntitlementProvider as setProvider } from "@/lib/rbac/entitlements";

const ok = () => jest.fn(async (_request: Request, _context: unknown) => Response.json({ ok: true }));
const req = (path: string, method = "GET") => new Request(`http://x${path}`, { method });

afterEach(() => setProvider(null));

describe("withRouteAccess `feature`", () => {
	it("refuses with 402 when the hosted plan leaves the feature out, before the handler runs", async () => {
		const includes = jest.fn(async () => false);
		setProvider({ includes });
		const handler = ok();
		const res = await withRouteAccess("organisation.members", handler, { organisationWide: true, feature: "single_sign_on" })(req("/api/organisation/sso", "PUT"), {});
		expect(res.status).toBe(402);
		expect(await res.json()).toMatchObject({ feature: "single_sign_on", upgrade: true });
		expect(includes).toHaveBeenCalledWith("single_sign_on", expect.any(Request));
		expect(handler).not.toHaveBeenCalled();
	});

	it("lets the request through when the plan includes it", async () => {
		setProvider({ includes: async () => true });
		const handler = ok();
		expect((await withRouteAccess("billing.read", handler, { organisationWide: true, feature: "usage_true_up" })(req("/api/usage/true-up"), {})).status).toBe(200);
		expect(handler).toHaveBeenCalled();
	});

	it("changes nothing where no plan provider is registered (self-hosted)", async () => {
		const handler = ok();
		expect((await withRouteAccess("managed_service.manage", handler, { organisationWide: true, feature: "managed_service" })(req("/api/managed/grants", "POST"), {})).status).toBe(200);
		expect(handler).toHaveBeenCalled();
	});
});

describe("the routes behind the Enterprise-only Settings entries", () => {
	const source = (file: string) => readFileSync(join(__dirname, "../../../app/api", file), "utf8");
	// SHIELD: Next.js 15 — a handler with path params is wrapped in withResolvedParams (lib/next/route-params.ts).
	const exportOf = (file: string, method: string) =>
		source(file).match(new RegExp(`export const ${method} = withResolvedParams\\(withRouteAccess\\(([^\\n]*)\\)\\);`))?.[1] ||
		source(file).match(new RegExp(`export const ${method} = withRouteAccess\\(([^\\n]*)\\);`))?.[1] ||
		"";

	it.each([
		["organisation/sso/route.ts", "PUT", "single_sign_on"],
		["organisation/sso/domains/route.ts", "POST", "single_sign_on"],
		["organisation/sso/domains/[id]/verify/route.ts", "POST", "single_sign_on"],
		["organisation/scim/tokens/route.ts", "POST", "single_sign_on"],
		["usage/true-up/route.ts", "GET", "usage_true_up"],
		["managed/grants/route.ts", "POST", "managed_service"],
		["managed/grants/[id]/route.ts", "PATCH", "managed_service"],
	])("%s %s needs %s", (file, method, feature) => {
		expect(exportOf(file, method)).toContain(`feature: "${feature}"`);
	});

	it.each([
		["organisation/sso/route.ts", "GET"],
		["organisation/sso/domains/[id]/route.ts", "DELETE"],
		["organisation/scim/tokens/route.ts", "GET"],
		["organisation/scim/tokens/[id]/route.ts", "DELETE"],
		["managed/grants/route.ts", "GET"],
		["managed/grants/[id]/route.ts", "DELETE"],
	])("%s %s stays open, so what was set up can always be seen and removed", (file, method) => {
		const declared = exportOf(file, method);
		expect(declared).not.toBe("");
		expect(declared).not.toContain("feature:");
	});
});
