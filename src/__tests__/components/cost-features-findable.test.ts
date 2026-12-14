import { readFileSync } from "fs";
import { join } from "path";
import getMessage from "@/constants/messages";
import { navMatchScore } from "@/lib/navigation/nav-match";
import { SIDEBAR_GROUPS_V2 } from "@/constants/sidebar-v2";
import type { SidebarActionItem } from "@/types/sidebar";

// Compute and the costly code patterns shipped, and their owner could not find
// them: a tab inside a tab, and a panel at the foot of a slow report. These
// keep them reachable.

const source = (path: string) => readFileSync(join(process.cwd(), "src", path), "utf8");

describe("code cost features can be found", () => {
	const m = getMessage();

	// SHIELD: navigation v5 — Costs is a Cost row of its own; these tabs are found from the palette, on that entry.
	const shortcuts = () => {
		const cost = SIDEBAR_GROUPS_V2.find((section) => section.id === "cost")?.children ?? [];
		return cost.find((item) => item.link === "/costs")?.shortcuts ?? [];
	};

	it.each([
		["compute", m.NAV_V2_COMPUTE_COST],
		["code", m.COSTS_TAB_CODE],
	])("gives the %s tab a palette shortcut that wins over the Costs page", (tab, text) => {
		const shortcut = shortcuts().find((item) => item.link === `/costs?tab=${tab}`);
		expect(shortcut?.text).toBe(text);
		const page = { link: "/costs", type: "action" } as SidebarActionItem;
		const row = { link: shortcut?.link, type: "action" } as SidebarActionItem;
		expect(navMatchScore(row, "/costs", `?tab=${tab}`)).toBeGreaterThan(navMatchScore(page, "/costs", `?tab=${tab}`));
	});

	it("does not leave the costly patterns panel behind the slow report", () => {
		const page = source("app/(playground)/costs/page.tsx");
		expect(page.indexOf("<CostPatterns />")).toBeGreaterThan(-1);
		expect(page.indexOf("<CostPatterns />")).toBeLessThan(page.indexOf("<CostOfCode />"));
		expect(source("components/(playground)/costs/cost-of-code.tsx")).not.toContain("CostPatterns");
	});

	it("does not call an empty panel an all-clear when old scans could not have found anything", () => {
		expect(m.COST_PATTERNS_EMPTY).toContain("0.2.0");
	});
});
