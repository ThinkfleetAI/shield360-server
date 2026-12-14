import { existsSync } from "fs";
import { join } from "path";
import { SIDEBAR_ITEMS } from "@/constants/sidebar";

// The navigation against the pages that exist.
//
// The sidebar test beside this one mocks `SIDEBAR_ITEMS` to exercise the rail's
// behaviour, so nothing checked the real list. A feature with a page and no
// menu entry is a feature nobody finds, and a menu entry with no page is a dead
// link; both are easy to do and neither shows up in a type check.

type Item = {
	text?: string;
	link?: string;
	title?: string;
	type?: string;
	/** A section holds groups, and a group holds the items. */
	groups?: Item[];
	children?: Item[];
};

function flatten(items: Item[]): Item[] {
	return items.flatMap((item) => [
		item,
		...flatten(item.groups || []),
		...flatten(item.children || []),
	]);
}

const items = flatten(SIDEBAR_ITEMS as Item[]);
const links = items
	.map((item) => item.link)
	.filter((link): link is string => typeof link === "string" && link.startsWith("/"));

const playground = join(__dirname, "../../app/(playground)");

describe("sidebar navigation", () => {
	it("has links", () => {
		expect(links.length).toBeGreaterThan(10);
	});

	it.each(links)("%s resolves to a page", (link) => {
		// Only the first segment is a directory; deeper links are dynamic
		// routes inside it.
		const segment = link.split("?")[0].split("/").filter(Boolean)[0];
		expect(existsSync(join(playground, segment))).toBe(true);
	});

	it("gives every item a label", () => {
		for (const item of items) {
			if (item.link) expect(item.text).toBeTruthy();
		}
	});

	it("points each link at one place only", () => {
		expect(new Set(links).size).toBe(links.length);
	});

	// The capabilities that have a designated area rather than living inside
	// another screen. Sensitive Data belongs with them: a scanner for content,
	// beside the scanner for code.
	it.each([
		["/memory", "Memory"],
		["/scanner", "Scanner"],
		["/rule-engine", "Rule Engine"],
		["/sensitive-data", "Sensitive Data"],
	])("offers %s in the navigation", (link, label) => {
		const entry = items.find((item) => item.link === link);
		expect(entry).toBeDefined();
		expect(entry?.text).toBe(label);
	});
});
