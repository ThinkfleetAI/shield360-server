// SHIELD: Protection settings sub-tabs — each tabbed section's tab from ?<section>Tab=, and its default without one.
import { ALL_SECTION_TAB_PARAMS, defaultSectionTab, SECTION_TAB_PARAMS, sectionTabOf } from "@/lib/security/rules/settings-tabs";

describe("Protection settings sub-tabs", () => {
	it("names one parameter per section, the Edge WAF one among them", () => {
		expect(SECTION_TAB_PARAMS).toEqual({ rasp: "raspTab", honeypots: "honeypotsTab", layers: "layersTab" });
		expect(ALL_SECTION_TAB_PARAMS).toEqual(["wafTab", "raspTab", "honeypotsTab", "layersTab"]);
	});

	it("opens RASP where its link points: a detection's rule, an app, else Overview", () => {
		expect(defaultSectionTab("rasp")).toBe("overview");
		expect(defaultSectionTab("rasp", { app: "shop", draft: false })).toBe("app");
		expect(defaultSectionTab("rasp", { app: "shop", draft: true })).toBe("rules");
		expect(defaultSectionTab("honeypots")).toBe("activity");
		expect(defaultSectionTab("layers")).toBe("defend");
	});

	it("takes a tab the section has, and its default for anything else", () => {
		expect(sectionTabOf("rasp", "defaults", { app: "shop", draft: false })).toBe("defaults");
		expect(sectionTabOf("rasp", "traps", { app: "shop", draft: false })).toBe("app");
		expect(sectionTabOf("honeypots", "settings")).toBe("settings");
		expect(sectionTabOf("honeypots", null)).toBe("activity");
		expect(sectionTabOf("layers", "network")).toBe("network");
		expect(sectionTabOf("layers", "__proto__")).toBe("defend");
	});
});
