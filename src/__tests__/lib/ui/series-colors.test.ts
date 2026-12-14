import { seriesColor } from "@/lib/ui/series-colors";

describe("seriesColor", () => {
	// The bug this replaces: Tailwind class fragments ("violet-600") handed to an
	// SVG fill, which the browser draws as black.
	it("returns a real color an SVG fill understands", () => {
		for (const name of ["claude-code", "codex", "some-new-tool", ""]) {
			expect(seriesColor(name)).toMatch(/^#[0-9a-f]{6}$/);
		}
	});

	// The old palette shuffled on every render, so a tool changed colour each
	// time the page loaded.
	it("gives a series the same color every time", () => {
		expect(seriesColor("some-new-tool")).toBe(seriesColor("some-new-tool"));
		expect(seriesColor("Claude-Code")).toBe(seriesColor("claude-code"));
	});

	it("gives recognizable tools their recognizable colors", () => {
		expect(seriesColor("claude-code")).toBe("#d97757");
		expect(seriesColor("codex")).toBe("#10a37f");
	});

	it("tells the tools a fleet actually runs apart", () => {
		expect(seriesColor("claude-code")).not.toBe(seriesColor("codex"));
		expect(seriesColor("codex")).not.toBe(seriesColor("cursor"));
	});
});
