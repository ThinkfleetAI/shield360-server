/** @jest-environment node */
// SHIELD: trust center — the served policy texts are the Markdown in docs/trust/policies.
import fs from "fs";
import { TRUST_POLICIES } from "@/lib/trust/catalog";

const { render, TARGET, POLICIES } = require("../../../../scripts/trust/policy-texts.js");

describe("policy texts", () => {
	it("is generated from docs/trust/policies (run node scripts/trust/policy-texts.js)", () => {
		expect(fs.readFileSync(TARGET, "utf8")).toBe(render());
	});

	it("has one Markdown file per catalog policy, and no others", () => {
		const files = fs.readdirSync(POLICIES).filter((f: string) => f.endsWith(".md")).sort();
		expect(files).toEqual(TRUST_POLICIES.map((p) => p.file).sort());
	});
});
