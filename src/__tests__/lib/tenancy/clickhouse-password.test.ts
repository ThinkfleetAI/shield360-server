/**
 * @jest-environment node
 *
 * Passwords for the platform's ClickHouse logins, which ClickHouse Cloud's
 * policy must accept.
 */
import { meetsClickHousePasswordPolicy, newClickHousePassword } from "@/lib/tenancy/clickhouse-password";

describe("newClickHousePassword", () => {
	it("is random, needs no quoting, and passes ClickHouse Cloud's policy", () => {
		const a = newClickHousePassword();
		expect(a).toMatch(/^Sh-[0-9a-f]{64}$/);
		expect(newClickHousePassword()).not.toBe(a);
		expect(meetsClickHousePasswordPolicy(a)).toBe(true);
	});
});

describe("meetsClickHousePasswordPolicy", () => {
	it("refuses the plain hex passwords made before the move", () => {
		expect(meetsClickHousePasswordPolicy("ab12".repeat(16))).toBe(false);
		expect(meetsClickHousePasswordPolicy("Sh-ab12")).toBe(false);
	});
});
