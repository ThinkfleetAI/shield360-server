/** @jest-environment node */
import { DEMO_PROVIDER_ID } from "@/lib/demo/provider";
import { DEMO_TOKEN_CLAIM, isRetiredDemoToken, markDemoSignIn } from "@/lib/demo/session";

const cloud = {
	SHIELD360_EDITION: "cloud",
	SHIELD360_DEMO_ORGANISATION_ID: "demo_org_northwind",
	SHIELD360_DEMO_USER_ID: "demo_user_northwind",
};

describe("demo session lifetime", () => {
	it("marks only tokens issued by the demo sign-in", () => {
		const demo: Record<string, unknown> = { id: "demo_user_northwind" };
		markDemoSignIn(demo, DEMO_PROVIDER_ID);
		expect(demo[DEMO_TOKEN_CLAIM]).toBe(true);

		for (const provider of ["base316", "credentials", "sso", undefined]) {
			const other: Record<string, unknown> = { id: "user_1" };
			markDemoSignIn(other, provider);
			expect(other[DEMO_TOKEN_CLAIM]).toBeUndefined();
		}
		expect(() => markDemoSignIn(null, DEMO_PROVIDER_ID)).not.toThrow();
	});

	it("keeps a demo session while the demo is on and names its user", () => {
		expect(isRetiredDemoToken({ id: "demo_user_northwind", demo: true }, cloud)).toBe(false);
	});

	it("ends a demo session once the demo is turned off", () => {
		const token = { id: "demo_user_northwind", demo: true };
		expect(isRetiredDemoToken(token, { ...cloud, SHIELD360_DEMO_USER_ID: undefined })).toBe(true);
		expect(isRetiredDemoToken(token, { ...cloud, SHIELD360_DEMO_ORGANISATION_ID: "" })).toBe(true);
		expect(isRetiredDemoToken(token, { ...cloud, SHIELD360_EDITION: "enterprise" })).toBe(true);
	});

	it("ends a demo session when the demo moves to another user", () => {
		expect(isRetiredDemoToken({ id: "demo_user_northwind", demo: true }, { ...cloud, SHIELD360_DEMO_USER_ID: "demo_user_contoso" })).toBe(true);
	});

	it("never touches sessions that did not come from the demo", () => {
		expect(isRetiredDemoToken({ id: "user_1" }, {})).toBe(false);
		expect(isRetiredDemoToken({ id: "user_1", demo: "true" }, {})).toBe(false);
		expect(isRetiredDemoToken(null, {})).toBe(false);
		expect(isRetiredDemoToken(undefined, cloud)).toBe(false);
	});
});
