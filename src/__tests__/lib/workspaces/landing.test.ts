// SHIELD: landing — Home is gone: Shield360 opens on the Security command center,
// a role held to its own workspace on that workspace's home, and an
// organization without Security on the first workspace it holds.
import { LANDING_PATH, SECURITY_COMMAND_CENTER_PATH, landingPath, withSearch } from "@/lib/workspaces/landing";
import { DEFAULT_LOGGED_IN_ROUTE } from "@/constants/route";
import { MODULE_IDS } from "@/lib/modules/catalog";

describe("landingPath", () => {
	it("opens the Security command center where modules are not sold", () => {
		expect(SECURITY_COMMAND_CENTER_PATH).toBe("/security");
		expect(landingPath({ enforced: false, granted: [] })).toBe("/security");
	});

	it("opens the Security command center for an organization holding Security", () => {
		expect(landingPath({ enforced: true, granted: [...MODULE_IDS] })).toBe("/security");
		expect(landingPath({ enforced: true, granted: ["security"] })).toBe("/security");
	});

	it("opens an Auditor on Compliance and finance staff on Finance, as Home sent them", () => {
		// Auditor's role home is /compliance (role-views.ts). With the compliance module granted,
		// the auditor lands on /compliance even though the workspace is now Security & Compliance.
		expect(landingPath({ enforced: true, granted: ["compliance"], roleView: "auditor" })).toBe("/compliance");
		expect(landingPath({ enforced: true, granted: ["finance"], roleView: "finance" })).toBe("/finance");
	});

	it("does not send a role to a home its organization cannot open", () => {
		expect(landingPath({ enforced: true, granted: [], roleView: "auditor" })).toBe("/security");
	});

	it("opens an organization without Security on the first workspace it holds, never an upgrade panel", () => {
		expect(landingPath({ enforced: true, granted: ["developer", "observability"] })).toBe("/command");
		expect(landingPath({ enforced: true, granted: ["finance"] })).toBe("/finance");
		// Compliance module opens the Security & Compliance workspace now.
		expect(landingPath({ enforced: true, granted: ["compliance"] })).toBe("/security");
	});

	it("falls back to the Security command center when nothing is held (it explains the plan)", () => {
		expect(landingPath({ enforced: true, granted: [] })).toBe("/security");
	});

	it("is where sign-in sends people", () => {
		expect(DEFAULT_LOGGED_IN_ROUTE).toBe(LANDING_PATH);
	});
});

describe("withSearch", () => {
	it("keeps a request's query, repeated keys included", () => {
		expect(withSearch("/security", { window: "1h", tag: ["a", "b"], none: undefined })).toBe("/security?window=1h&tag=a&tag=b");
		expect(withSearch("/security", {})).toBe("/security");
		expect(withSearch("/security?x=1", { y: "2" })).toBe("/security?x=1&y=2");
	});
});
