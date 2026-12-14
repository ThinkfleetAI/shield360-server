// The flow module reads through the platform's database layer; these tests
// exercise only its pure attribution, so the layer is stubbed.
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));

import { NO_AI_REQUESTS, appHostsTool, splitAiTime } from "@/lib/platform/collector/flow";

const app = (app_id: string, app_name: string, hours: number, bucket = "2026-09-18 10:00:00", host = "mac") => ({ a: "ryan", host, bucket, app_id, app_name, hours });
const ai = (tool: string, model: string, requests: number, bucket = "2026-09-18 10:00:00", host = "mac") => ({ host, bucket, tool, model, requests });

describe("AI models inside apps", () => {
	it("knows which apps a tool can run in", () => {
		expect(appHostsTool("com.todesktop.230313mzl4w4u92", "claude-code")).toBe(true); // Cursor's terminal
		expect(appHostsTool("com.apple.Terminal", "codex")).toBe(true);
		expect(appHostsTool("com.openai.codex", "codex")).toBe(true);
		expect(appHostsTool("com.apple.Terminal", "claude-desktop")).toBe(false);
		expect(appHostsTool("com.google.Chrome", "claude-code")).toBe(false);
	});

	it("shares an AI app's time between the models called in the same window, by requests", () => {
		const { rows, rest } = splitAiTime(
			[app("com.todesktop.230313mzl4w4u92", "Cursor", 1), app("com.google.Chrome", "Google Chrome", 0.5)],
			[ai("claude-code", "claude-opus-5", 3), ai("codex", "gpt-5.5", 1)]
		);
		expect(rows).toEqual([
			{ values: ["ryan", "Cursor", "claude-opus-5"], value: 0.75 },
			{ values: ["ryan", "Cursor", "gpt-5.5"], value: 0.25 },
		]);
		expect(rest.map((r) => r.app_name)).toEqual(["Google Chrome"]);
	});

	it("keeps AI app time with no requests in that window as such", () => {
		const { rows } = splitAiTime([app("com.apple.Terminal", "Terminal", 0.2)], [ai("claude-code", "claude-opus-5", 5, "2026-09-18 11:00:00")]);
		expect(rows).toEqual([{ values: ["ryan", "Terminal", NO_AI_REQUESTS], value: 0.2 }]);
	});

	it("does not credit another computer's requests", () => {
		const { rows } = splitAiTime([app("com.apple.Terminal", "Terminal", 1)], [ai("claude-code", "claude-opus-5", 5, "2026-09-18 10:00:00", "other-pc")]);
		expect(rows[0].values[2]).toBe(NO_AI_REQUESTS);
	});
});
