/**
 * @jest-environment node
 */

// SHIELD: product modules — list prices are for sales ("pricing on
// application" in public). The sales reference lives in docs/runbooks/, which
// the docs site never builds; nothing the docs site publishes (docs/latest/,
// docs.json's navigation) carries a module price or the sales coupons.

import fs from "fs";
import path from "path";

const REPO = path.join(__dirname, "..", "..", "..", "..", "..");
const DOCS = path.join(REPO, "docs");

function published(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return published(full);
		return /\.mdx?$/.test(entry.name) ? [full] : [];
	});
}

describe("module pricing stays out of the published docs", () => {
	it("keeps the sales reference in docs/runbooks, which the docs build does not read", () => {
		expect(fs.existsSync(path.join(DOCS, "runbooks", "sales-pricing.md"))).toBe(true);
		const build = fs.readFileSync(path.join(REPO, "docs-site", "scripts", "prepare-content.mjs"), "utf8");
		expect(build).toContain('mdxFiles(join(SOURCE, "latest"))');
		expect(build).not.toMatch(/runbooks/);
		expect(fs.readFileSync(path.join(DOCS, "docs.json"), "utf8")).not.toMatch(/sales-pricing|runbooks/);
	});

	it("names no module price, bundle discount or sales coupon in docs/latest", () => {
		const leaks = published(path.join(DOCS, "latest")).filter((file) => {
			const text = fs.readFileSync(file, "utf8");
			return /S360-(DESIGN-PARTNER|COMPLETE-DEVELOPERS)|catalogue-sync|\$20,000 per organisation|\$25 per developer|per monitored employee per month/.test(text);
		});
		expect(leaks).toEqual([]);
		const modules = fs.readFileSync(path.join(DOCS, "latest", "shield360", "modules-and-licensing.mdx"), "utf8");
		expect(modules).not.toMatch(/\$\s?\d/);
	});
});
