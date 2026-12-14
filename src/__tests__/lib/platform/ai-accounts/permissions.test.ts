/**
 * @jest-environment node
 *
 * SHIELD: AI account identity — who may manage the settings and reveal a full
 * personal email, and that existing roles receive the permissions.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { AUDITOR_PERMISSIONS, isOrganisationLevel, PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { allows } from "@/lib/rbac/permissions";
import { isReadAccessKey } from "@/lib/licensing/enforcement";

const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;

describe("AI account permissions", () => {
	it("declares both as sensitive", () => {
		for (const key of ["ai_accounts.manage", "ai_accounts.reveal"]) {
			expect(PERMISSIONS.find((p) => p.key === key)).toMatchObject({ sensitive: true });
		}
	});

	it("grants them to owners, administrators and compliance officers only", () => {
		for (const key of ["owner", "admin", "compliance"]) {
			expect(allows(role(key), "ai_accounts.reveal")).toBe(true);
			expect(allows(role(key), "ai_accounts.manage")).toBe(true);
		}
		for (const key of ["analyst", "member", "viewer", "auditor"]) {
			expect(allows(role(key), "ai_accounts.reveal")).toBe(false);
			expect(allows(role(key), "ai_accounts.manage")).toBe(false);
		}
		expect(AUDITOR_PERMISSIONS).not.toContain("ai_accounts.reveal");
	});

	it("treats a reveal as a read, and the settings as the organization's", () => {
		expect(isReadAccessKey("ai_accounts.reveal")).toBe(true);
		expect(isReadAccessKey("ai_accounts.manage")).toBe(false);
		expect(isOrganisationLevel("ai_accounts.manage")).toBe(true);
	});

	it("adds both to the existing administrator and compliance officer roles in the migration", () => {
		const sql = readFileSync(join(__dirname, "../../../../../prisma/migrations/20261019090000_ai_account_identity/migration.sql"), "utf8");
		for (const key of ["ai_accounts.manage", "ai_accounts.reveal"]) {
			expect(sql).toContain(`array_append("permissions", '${key}')`);
			expect(sql).toContain(`NOT ('${key}' = ANY("permissions"))`);
		}
		expect(sql).toContain(`"key" IN ('admin', 'compliance')`);
	});
});
