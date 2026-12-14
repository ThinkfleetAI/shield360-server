/**
 * @jest-environment node
 */
import { isDeclared, isOrganisationLevel, permission, SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { allows } from "@/lib/rbac/permissions";
import { isReadAccessKey } from "@/lib/licensing/enforcement";

const KEYS = ["ediscovery.view", "ediscovery.review", "ediscovery.manage", "ediscovery.export"];
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;

describe("eDiscovery permissions", () => {
	it("are declared, sensitive and scoped to the environment", () => {
		for (const key of KEYS) {
			expect([key, isDeclared(key), permission(key)?.sensitive, isOrganisationLevel(key)]).toEqual([key, true, true, false]);
		}
	});

	it("go to the compliance officer, administrators and owners, and to nobody else by default", () => {
		for (const key of KEYS) {
			expect(allows(role("compliance"), key)).toBe(true);
			expect(allows(role("admin"), key)).toBe(true);
			expect(allows(role("owner"), key)).toBe(true);
			for (const other of ["analyst", "member", "viewer", "auditor"]) expect([other, key, allows(role(other), key)]).toEqual([other, key, false]);
		}
	});

	it("treat viewing and exporting as reads, and review and management as changes", () => {
		expect(isReadAccessKey("ediscovery.view")).toBe(true);
		expect(isReadAccessKey("ediscovery.export")).toBe(true);
		expect(isReadAccessKey("ediscovery.review")).toBe(false);
		expect(isReadAccessKey("ediscovery.manage")).toBe(false);
	});
});
