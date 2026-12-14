import { readFileSync } from "fs";
import { join } from "path";
import * as en from "@/constants/messages/en";
import { SIDEBAR_ITEMS } from "@/constants/sidebar";
import { getActiveApp } from "@/utils/active-app";
import { generatePageHeader } from "@/utils/breadcrumbs";

// AGENTS.md: user-facing strings live in constants/messages/en.ts. The sidebar
// is the most-read text in the product, so check it stays that way.

type Item = { text?: string; title?: string; link?: string; target?: string; children?: Item[]; groups?: Item[] };

const flatten = (items: Item[]): Item[] =>
	items.flatMap((item) => [item, ...flatten(item.groups || []), ...flatten(item.children || [])]);

const messages = new Set<string>(
	(Object.values(en) as unknown[]).filter((value): value is string => typeof value === "string")
);

describe("sidebar copy", () => {
	const items = flatten(SIDEBAR_ITEMS as Item[]);

	it("takes every label and section title from the messages file", () => {
		const labels = items.flatMap((item) => [item.text, item.title]).filter((label): label is string => Boolean(label));
		expect(labels.length).toBeGreaterThan(20);
		expect(labels.filter((label) => !messages.has(label))).toEqual([]);
	});

	it("has no string literals for labels in the sidebar source", () => {
		const source = readFileSync(join(__dirname, "../../constants/sidebar.tsx"), "utf8");
		expect(source).not.toMatch(/\b(text|title):\s*["'`]/);
	});

	it("names each sidebar app the same way in the header", () => {
		// Apps are the top-level items and the direct children of a section;
		// deeper items (People under Visibility) are pages within an app.
		const apps = (SIDEBAR_ITEMS as Item[]).flatMap((item) => (item.title ? item.children || [] : [item]));
		for (const item of apps) {
			if (!item.link || item.target || !item.text) continue;
			expect(getActiveApp(item.link)?.title).toBe(item.text);
		}
	});

	it("calls the prompt library Prompt Hub everywhere", () => {
		expect(getActiveApp("/prompt-hub")?.title).toBe(en.SIDEBAR_PROMPT_HUB);
		expect(generatePageHeader("/prompt-hub").title).toBe(en.SIDEBAR_PROMPT_HUB);
	});
});
