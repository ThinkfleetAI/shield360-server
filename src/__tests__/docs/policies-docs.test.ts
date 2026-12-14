/**
 * @jest-environment node
 */

// SHIELD: one Policies page — every "Learn more" link on the page lands on a
// heading of docs/latest/shield360/policies.mdx, the page is in the docs
// navigation, and the related pages link to it.

import fs from "fs";
import path from "path";
import * as m from "@/constants/messages/en";

const REPO = path.join(__dirname, "..", "..", "..", "..", "..");
const DOCS = path.join(REPO, "docs");
const read = (page: string) => fs.readFileSync(path.join(DOCS, `${page}.mdx`), "utf8");

/** A heading's anchor, as the docs site makes it: lower case, punctuation dropped, spaces as hyphens. */
const slug = (heading: string) =>
	heading
		.toLowerCase()
		.replace(/[^a-z0-9 -]/g, "")
		.trim()
		.replace(/ +/g, "-");

const anchorsOf = (mdx: string) => new Set(Array.from(mdx.matchAll(/^#{2,4} +(.+)$/gm), (match) => slug(match[1])));

describe("Policies overview docs", () => {
	const overview = read("latest/shield360/policies");
	const anchors = anchorsOf(overview);

	it("has a heading for every policy the page explains", () => {
		const missing = Object.entries(m.POLICIES_HELP)
			.filter(([, help]) => !anchors.has(help.anchor))
			.map(([id, help]) => `${id} → #${help.anchor}`);
		expect(missing).toEqual([]);
	});

	it("explains every built-in sequence policy", () => {
		const builtins = JSON.parse(fs.readFileSync(path.join(REPO, "cli/internal/coding/sequence/sequence.json"), "utf8")).policies as { id: string }[];
		for (const { id } of builtins) {
			expect(m.POLICIES_HELP[id]).toBeDefined();
			expect(anchors.has(m.POLICIES_HELP[id].anchor)).toBe(true);
		}
	});

	it("tells developers how to get unblocked, including the per-machine override", () => {
		expect(anchors.has("getting-unblocked")).toBe(true);
		expect(overview).toContain("SHIELD360_AGENT_SEQUENCE");
	});

	it("is in the docs navigation", () => {
		expect(fs.readFileSync(path.join(DOCS, "docs.json"), "utf8")).toContain('"latest/shield360/policies"');
	});

	it.each(["latest/shield360/sequence-policies", "latest/shield360/enforcement-policy", "latest/shield360/prompt-injection"])("%s links to it", (page) => {
		expect(read(page)).toMatch(/\]\(\/latest\/shield360\/policies(#[a-z0-9-]+)?\)/);
	});

	it("links only to its own headings", () => {
		const own = Array.from(overview.matchAll(/\]\(#([a-z0-9-]+)\)/g), (match) => match[1]);
		expect(own.filter((a) => !anchors.has(a))).toEqual([]);
		const fromPrompt = Array.from(read("latest/shield360/prompt-injection").matchAll(/\/latest\/shield360\/policies#([a-z0-9-]+)/g), (match) => match[1]);
		expect(fromPrompt.filter((a) => !anchors.has(a))).toEqual([]);
	});
});
