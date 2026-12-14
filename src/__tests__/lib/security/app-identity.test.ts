/**
 * @jest-environment node
 */
import { appNameOf, firstAppName, isValidAppName } from "@/lib/security/app-identity";

// SHIELD: security per app — what an app name may be.
describe("app names", () => {
	it("accepts service names as apps set them", () => {
		for (const name of ["checkout-api", "Checkout API", "svc.payments_v2", "team/app@eu:prod", "a"]) expect(isValidAppName(name)).toBe(true);
	});

	it("refuses anything that could break out of a query or is not a name", () => {
		for (const name of ["", " app", "app ", "x'y", 'x"y', "x\\y", "a\nb", "-lead", "x".repeat(129), 42, null, undefined]) {
			expect(isValidAppName(name)).toBe(false);
		}
	});

	it("trims, and falls back through candidates", () => {
		expect(appNameOf("  billing  ")).toBe("billing");
		expect(appNameOf("bad'name")).toBe("");
		expect(firstAppName(undefined, "bad'one", " good ", "later")).toBe("good");
		expect(firstAppName()).toBe("");
	});
});
