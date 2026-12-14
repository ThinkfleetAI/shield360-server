jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
}));

import { connectorDataCollector } from "@/lib/platform/common";
import { authorCandidates, effortWindow, isEditorApp, MAX_EFFORT_WINDOW_MS, measuredEditorSeconds, shareMinutes } from "@/lib/platform/ai-code/effort";

const collector = connectorDataCollector as jest.Mock;

beforeEach(() => {
	jest.clearAllMocks();
});

describe("isEditorApp", () => {
	it("recognizes where code gets written or run, and nothing else", () => {
		for (const app of ["Visual Studio Code", "Code", "Cursor", "IntelliJ IDEA", "Xcode", "iTerm2", "Terminal", "Warp", "Claude", "GitHub Desktop"]) {
			expect(isEditorApp(app)).toBe(true);
		}
		for (const app of ["Slack", "Google Chrome", "Spotify", "Microsoft Teams", "Finder", ""]) {
			expect(isEditorApp(app)).toBe(false);
		}
	});
});

describe("authorCandidates", () => {
	it("tries the login, the email and the email's local part, once each, lower case", () => {
		expect(authorCandidates("Jo.Bloggs@Acme.test", "jobloggs")).toEqual(["jobloggs", "jo.bloggs@acme.test", "jo.bloggs"]);
		expect(authorCandidates("", "")).toEqual([]);
		expect(authorCandidates("ana@acme.test", "ana")).toEqual(["ana", "ana@acme.test"]);
	});
});

describe("effortWindow", () => {
	const at = new Date("2026-09-22T10:00:00Z");
	it("runs from the previous commit, capped at eight hours, never under five minutes", () => {
		expect(effortWindow(at, new Date("2026-09-22T08:00:00Z"))).toEqual({ from: new Date("2026-09-22T08:00:00Z"), to: at });
		expect(effortWindow(at, new Date("2026-09-10T08:00:00Z")).from.getTime()).toBe(at.getTime() - MAX_EFFORT_WINDOW_MS);
		expect(effortWindow(at, null).from.getTime()).toBe(at.getTime() - MAX_EFFORT_WINDOW_MS);
		expect(effortWindow(at, new Date("2026-09-22T09:59:00Z")).from).toEqual(new Date("2026-09-22T09:55:00Z"));
	});
});

describe("measuredEditorSeconds", () => {
	it("sums editor and terminal time for the author's names in the window, and names who it measured", async () => {
		collector.mockResolvedValue({
			err: null,
			data: [
				{ user_name: "jo", app_name: "Visual Studio Code", seconds: "1800" },
				{ user_name: "jo", app_name: "iTerm2", seconds: "600" },
				{ user_name: "jo", app_name: "Slack", seconds: "900" },
			],
		});
		const result = await measuredEditorSeconds({ tenantId: "db-1", candidates: ["jo", "jo@acme.test"], from: new Date("2026-09-22T08:00:00Z"), to: new Date("2026-09-22T10:00:00Z") });
		expect(result).toEqual({ seconds: 2400, userName: "jo" });
		const query = collector.mock.calls[0][0].query as string;
		expect(query).toContain("database_config_id = 'db-1'");
		expect(query).toContain("lower(user_name) IN ('jo', 'jo@acme.test')");
		expect(query).toContain("timestamp >= parseDateTimeBestEffort('2026-09-22 08:00:00')");
	});

	it("is null when nobody by those names reports, or the table does not exist yet", async () => {
		collector.mockResolvedValueOnce({ err: null, data: [] });
		expect(await measuredEditorSeconds({ tenantId: "db-1", candidates: ["x"], from: new Date(), to: new Date() })).toBeNull();
		collector.mockResolvedValueOnce({ err: new Error("Unknown table expression identifier 'shield360_collector_app_activity'"), data: null });
		expect(await measuredEditorSeconds({ tenantId: "db-1", candidates: ["x"], from: new Date(), to: new Date() })).toBeNull();
		expect(await measuredEditorSeconds({ tenantId: "db-1", candidates: [], from: new Date(), to: new Date() })).toBeNull();
	});
});

describe("shareMinutes", () => {
	it("splits a commit's minutes across its rows by agent lines changed", () => {
		expect(shareMinutes([{ ai_lines_changed: 30 }, { ai_lines_changed: 10 }], 40)).toEqual([30, 10]);
		expect(shareMinutes([{ ai_lines_changed: 0 }, { ai_lines_changed: 0 }], 10)).toEqual([5, 5]);
		expect(shareMinutes([{ ai_lines_changed: 5 }], 0)).toEqual([0]);
		expect(shareMinutes([], 10)).toEqual([]);
	});
});
