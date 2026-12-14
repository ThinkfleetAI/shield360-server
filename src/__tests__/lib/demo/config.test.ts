/** @jest-environment node */
import {
	demoEnabled,
	demoOrganisationId,
	demoSignUpUrl,
	demoUserId,
	isDemoOrganisationId,
	isDemoUserId,
} from "@/lib/demo/config";

const cloud = {
	SHIELD360_EDITION: "cloud",
	SHIELD360_DEMO_ORGANISATION_ID: "demoorg_northwind01",
	SHIELD360_DEMO_USER_ID: "demouser_northwind01",
};

describe("demo configuration", () => {
	it("is on only in the cloud edition with both ids set", () => {
		expect(demoEnabled(cloud)).toBe(true);
		expect(demoEnabled({ ...cloud, SHIELD360_EDITION: "enterprise" })).toBe(false);
		expect(demoEnabled({ ...cloud, SHIELD360_EDITION: undefined })).toBe(false);
		expect(demoEnabled({ ...cloud, SHIELD360_DEMO_USER_ID: "" })).toBe(false);
		expect(demoEnabled({ ...cloud, SHIELD360_DEMO_ORGANISATION_ID: undefined })).toBe(false);
	});

	it("ignores malformed ids rather than matching on them", () => {
		expect(demoEnabled({ ...cloud, SHIELD360_DEMO_ORGANISATION_ID: "x' OR 1=1" })).toBe(false);
		expect(demoEnabled({ ...cloud, SHIELD360_DEMO_USER_ID: "short" })).toBe(false);
	});

	it("names the demo organization and user, and nothing else", () => {
		expect(demoOrganisationId(cloud)).toBe("demoorg_northwind01");
		expect(demoUserId(cloud)).toBe("demouser_northwind01");
		expect(isDemoOrganisationId("demoorg_northwind01", cloud)).toBe(true);
		expect(isDemoOrganisationId("another-org-id", cloud)).toBe(false);
		expect(isDemoOrganisationId(undefined, cloud)).toBe(false);
		expect(isDemoUserId("demouser_northwind01", cloud)).toBe(true);
		expect(isDemoUserId("demouser_northwind01", { ...cloud, SHIELD360_EDITION: "oss" })).toBe(false);
	});

	it("only links the banner to https or a same-site path", () => {
		expect(demoSignUpUrl({})).toBe("/login");
		expect(demoSignUpUrl({ SHIELD360_DEMO_SIGNUP_URL: "https://shield360.example/start" })).toBe("https://shield360.example/start");
		expect(demoSignUpUrl({ SHIELD360_DEMO_SIGNUP_URL: "/register" })).toBe("/register");
		expect(demoSignUpUrl({ SHIELD360_DEMO_SIGNUP_URL: "javascript:alert(1)" })).toBe("/login");
		expect(demoSignUpUrl({ SHIELD360_DEMO_SIGNUP_URL: "//evil.example" })).toBe("/login");
		for (const unsafe of [
			"/\\evil.example",
			"/\\/evil.example",
			"\\\\evil.example",
			"/ /evil.example",
			"/\t/evil.example",
			"https://user:pass@shield360.example/",
			"https:evil.example",
			"http://shield360.example/start",
			"data:text/html,hi",
		]) {
			expect([unsafe, demoSignUpUrl({ SHIELD360_DEMO_SIGNUP_URL: unsafe })]).toEqual([unsafe, "/login"]);
		}
		expect(demoSignUpUrl({ SHIELD360_DEMO_SIGNUP_URL: "/register?from=demo" })).toBe("/register?from=demo");
	});

	// SHIELD: the demo's colleague accounts are nobody's, with the demo on or off.
	it("recognizes the demo's colleague accounts by their prefix alone, and refuses giving them access elsewhere", () => {
		const { isDemoAccountId, isDemoColleagueId } = jest.requireActual("@/lib/demo/config");
		expect(isDemoColleagueId("demo_colleague_007")).toBe(true);
		expect(isDemoColleagueId("demo_colleague_")).toBe(false);
		expect(isDemoColleagueId("user_demo_colleague_1")).toBe(false);
		expect(isDemoColleagueId(7)).toBe(false);
		expect(isDemoAccountId("demo_colleague_007", {})).toBe(true);
		expect(isDemoAccountId("demouser_northwind01", cloud)).toBe(true);
		expect(isDemoAccountId("real-user-1", cloud)).toBe(false);
		const { refusesDemoUserTarget } = jest.requireActual("@/lib/demo/membership");
		expect(refusesDemoUserTarget("demo_colleague_007", "test")).toBe(true);
		expect(refusesDemoUserTarget("real-user-1", "test")).toBe(false);
	});
});
