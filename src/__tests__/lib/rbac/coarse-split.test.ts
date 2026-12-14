/**
 * @jest-environment node
 *
 * SHIELD: permission splits — a route that still asks for the coarse
 * collector.manage passes for a role holding every finer permission it was
 * split into (Administrator, Security), and for nobody holding only some.
 */
import { allows } from "@/lib/rbac/permissions";
import { AUDITOR_PERMISSIONS, PERMISSION_ALIASES, PROVIDER_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";

const roleGrants = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;

describe("coarse permissions after a split", () => {
	it("passes when every finer permission is held", () => {
		expect(allows(["collector.enroll", "collector.policy"], "collector.manage")).toBe(true);
		expect(allows(["collector.*"], "collector.manage")).toBe(true);
	});

	it("refuses when only some are held", () => {
		expect(allows(["collector.enroll"], "collector.manage")).toBe(false);
		expect(allows(["collector.policy"], "collector.manage")).toBe(false);
		expect(allows([], "collector.manage")).toBe(false);
	});

	it("gives Administrator what the coarse grant allowed", () => {
		expect(allows(roleGrants("admin"), "collector.manage")).toBe(true);
	});

	it("does not widen Auditors or provider staff", () => {
		for (const [coarse, parts] of Object.entries(PERMISSION_ALIASES)) {
			for (const grants of [AUDITOR_PERMISSIONS, PROVIDER_PERMISSIONS]) {
				const direct = grants.some((g) => g === "*" || g === coarse);
				const allParts = parts.every((p) => allows(grants, p));
				expect(allows(grants, coarse)).toBe(direct || allParts);
			}
		}
	});
});
