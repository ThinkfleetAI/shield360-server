/**
 * @jest-environment node
 *
 * SHIELD: investigation template — edits are parsed strictly (a section from
 * the list, text, capped; control characters removed; empty clears), the
 * generated template stays underneath them, and the shared helpers drop
 * blanks, duplicates and links to other sites.
 */
import { applyEdits, editStartingText, hardenLines, internalPath, parseEditInput, timeSpan, uniqueEntities, uniqueSteps, type InvestigationTemplate, type TemplateEdits } from "@/lib/investigation/template";

const template: InvestigationTemplate = {
	what: { text: "Generated what" },
	where: { entities: [] },
	when: { firstSeen: null, lastSeen: null },
	why: { text: "Generated why", severity: "high" },
	how: { layer: "rasp", ruleId: "r1", ruleName: null, text: "Generated how" },
	next: { expected: [{ key: "maintenance_window", label: "x", href: "/alerts/maintenance" }], notExpected: [] },
	harden: { items: [{ text: "Generated harden", href: "/security/rules" }] },
};

const edit = (field: keyof TemplateEdits, value: string) => ({ field, value, editedByUserId: "u1", editedByName: "Ana", editedAt: "2026-12-01T00:00:00.000Z" });

describe("parseEditInput", () => {
	it.each([
		["not an object", null, "body"],
		["an array", [], "body"],
		["an unknown section", { field: "where", value: "x" }, "field"],
		["a section that is not editable", { field: "next", value: "x" }, "field"],
		["a value that is not text", { field: "what", value: 5 }, "value"],
		["text that is too long", { field: "what", value: "x".repeat(4001) }, "too_long"],
	])("refuses %s", (_what, body, code) => {
		expect(parseEditInput(body)[0]).toBe(code);
	});

	it("cleans the text and keeps new lines", () => {
		expect(parseEditInput({ field: "harden", value: "  one\r\ntwo\u0007  " })).toEqual([null, { field: "harden", value: "one\ntwo" }]);
	});

	it("reads an empty value as clearing the edit", () => {
		expect(parseEditInput({ field: "why", value: "   " })).toEqual([null, { field: "why", value: "" }]);
	});
});

describe("applyEdits", () => {
	it("leaves the generated template alone without edits", () => {
		const out = applyEdits(template, {});
		expect(out.what.text).toBe("Generated what");
		expect(out.notes).toEqual({ expected: null, notExpected: null });
	});

	it("puts edited text in place, turns harden lines into items and keeps the steps", () => {
		const out = applyEdits(template, { what: edit("what", "Analyst what"), harden: edit("harden", "- one\n* two\n\nthree"), expected: edit("expected", "Seen in the change window") });
		expect(out.what.text).toBe("Analyst what");
		expect(out.why.text).toBe("Generated why");
		expect(out.harden.items).toEqual([{ text: "one" }, { text: "two" }, { text: "three" }]);
		expect(out.next.expected).toEqual(template.next.expected);
		expect(out.notes.expected).toBe("Seen in the change window");
		expect(out.edited.what?.editedByName).toBe("Ana");
	});

	it("starts an edit form from the edit, else the generated text", () => {
		expect(editStartingText(template, {}, "how")).toBe("Generated how");
		expect(editStartingText(template, { how: edit("how", "Mine") }, "how")).toBe("Mine");
		expect(editStartingText(template, {}, "harden")).toBe("Generated harden");
		expect(editStartingText(template, {}, "expected")).toBe("");
	});
});

describe("helpers", () => {
	it("caps harden lines", () => {
		expect(hardenLines(Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n"))).toHaveLength(20);
	});

	it("drops blank and repeated entities", () => {
		expect(uniqueEntities([{ kind: "ip", value: "1.2.3.4" }, { kind: "ip", value: " 1.2.3.4 " }, null, { kind: "app", value: "" }, { kind: "app", value: "shop" }])).toEqual([
			{ kind: "ip", value: "1.2.3.4" },
			{ kind: "app", value: "shop" },
		]);
	});

	it("drops repeated steps", () => {
		const step = { key: "tune_alert_rule" as const, label: "x", href: "/alerts/rules" };
		expect(uniqueSteps([step, { ...step }, null, false])).toHaveLength(1);
	});

	it("spans the readable times", () => {
		expect(timeSpan(["2026-12-01T02:00:00Z", "nope", null, "2026-12-01T01:00:00Z"])).toEqual({ firstSeen: "2026-12-01T01:00:00.000Z", lastSeen: "2026-12-01T02:00:00.000Z" });
	});

	it.each([
		["/alerts", "/alerts"],
		["//evil.example/x", null],
		["https://evil.example", null],
		["/\\evil", null],
		["", null],
	])("keeps only same-site paths: %s", (link, expected) => {
		expect(internalPath(link)).toBe(expected);
	});
});
