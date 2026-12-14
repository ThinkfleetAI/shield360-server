/**
 * @jest-environment node
 */
// SHIELD: change control — the pure rules: the human diff and what it masks,
// when a freeze stops someone, and when a comment is needed.

import { changedPaths, diffValues, looksSecret, storedDiff } from "@/lib/platform/change-control/diff";
import { checkComment, freezeInForce, freezeStops, type FreezeSettings } from "@/lib/platform/change-control/types";

// Obviously fake credential shapes, built so no literal looks like a secret.
const FAKE_AWS = "AKIA" + "ABCDEFGHIJKLMNOP";
const FAKE_PEM = "-----BEGIN " + "PRIVATE KEY-----\nabc";
const FAKE_TOKEN = "x".repeat(10) + "1234567890" + "y".repeat(20);

describe("diffValues", () => {
	it("lists changed leaves with before and after, sorted, and skips equal ones", () => {
		const diff = diffValues({ "sensitive.all.default": "warn", aiWarnOverride: true }, { "sensitive.all.default": "block", aiWarnOverride: true, injectionMode: "warn" });
		expect(diff).toEqual([
			{ path: "injectionMode", before: null, after: "warn" },
			{ path: "sensitive.all.default", before: "warn", after: "block" },
		]);
	});

	it("goes into arrays and objects, and shows a created or deleted rule", () => {
		expect(diffValues({ editRules: [{ paths: ["a/**"] }] }, { editRules: [{ paths: ["b/**"] }] })).toEqual([
			{ path: "editRules[0].paths[0]", before: "a/**", after: "b/**" },
		]);
		expect(diffValues(null, { name: "R" })).toEqual([{ path: "name", before: null, after: "R" }]);
		expect(diffValues({ name: "R" }, null)).toEqual([{ path: "name", before: "R", after: null }]);
	});

	it("shows no stray root row when an empty object fills or empties", () => {
		expect(diffValues({}, { mode: "block" })).toEqual([{ path: "mode", before: null, after: "block" }]);
		expect(diffValues({ mode: "block" }, {})).toEqual([{ path: "mode", before: "block", after: null }]);
		// An empty value appearing or going is still a change.
		expect(diffValues(null, {})).toEqual([{ path: "value", before: null, after: "{}" }]);
		expect(diffValues({ list: [] }, { list: ["a"] })).toEqual([
			{ path: "list", before: "[]", after: null },
			{ path: "list[0]", before: null, after: "a" },
		]);
	});

	it("masks values under secret-named keys and values shaped like credentials", () => {
		const diff = diffValues(
			{ actions: { webhook_url: "https://hooks.example/one" }, definition: { filters: [{ value: "plain" }] } },
			{ actions: { webhook_url: "https://hooks.example/two" }, definition: { filters: [{ value: FAKE_AWS }] } }
		);
		expect(diff).toEqual([
			{ path: "actions.webhook_url", before: null, after: null, redacted: true },
			{ path: "definition.filters[0].value", before: null, after: null, redacted: true },
		]);
		expect(JSON.stringify(diff)).not.toContain(FAKE_AWS);
		expect(JSON.stringify(diff)).not.toContain("hooks.example");
	});

	it("does not mask a setting that is about secrets rather than one", () => {
		expect(diffValues({ "sensitive.all.api_key": "warn" }, { "sensitive.all.api_key": "block" })).toEqual([
			{ path: "sensitive.all.api_key", before: "warn", after: "block" },
		]);
	});

	it("names paths only for the audit record", () => {
		expect(changedPaths([{ path: "a", before: "1", after: "2" }, { path: "b", before: null, after: null, redacted: true }])).toBe("a, b");
	});

	it("reads a stored diff defensively", () => {
		expect(storedDiff([{ path: "a", before: "1", after: 2 }, { nope: true }, { path: "s", before: "x", after: "y", redacted: true }])).toEqual([
			{ path: "a", before: "1", after: null },
			{ path: "s", before: null, after: null, redacted: true },
		]);
		expect(storedDiff("nope")).toEqual([]);
	});
});

describe("looksSecret", () => {
	it.each([FAKE_AWS, FAKE_PEM, FAKE_TOKEN])("recognizes a credential shape", (value) => expect(looksSecret(value)).toBe(true));
	it.each(["warn", "infra/**", "an ordinary sentence about policy", "src/**/generated/*.ts"])("leaves %s alone", (value) => expect(looksSecret(value)).toBe(false));
});

describe("freeze", () => {
	const base: FreezeSettings = { enabled: true, startsAt: null, endsAt: null, reason: "release", exceptionUserIds: ["u-ok"] };
	const at = (iso: string) => new Date(iso);

	it("is in force while enabled and inside its window", () => {
		expect(freezeInForce(base)).toBe(true);
		expect(freezeInForce({ ...base, enabled: false })).toBe(false);
		const windowed = { ...base, startsAt: "2026-10-20T00:00:00.000Z", endsAt: "2026-10-21T00:00:00.000Z" };
		expect(freezeInForce(windowed, at("2026-10-19T23:59:59Z"))).toBe(false);
		expect(freezeInForce(windowed, at("2026-10-20T12:00:00Z"))).toBe(true);
		expect(freezeInForce(windowed, at("2026-10-21T00:00:00Z"))).toBe(false);
	});

	it("does not stop its exceptions", () => {
		expect(freezeStops(base, "u-ok")).toBe(false);
		expect(freezeStops(base, "someone")).toBe(true);
		expect(freezeStops(base, null)).toBe(true);
	});
});

describe("checkComment", () => {
	it("needs one only when required, and bounds its length", () => {
		expect(checkComment(undefined, "off")).toEqual({ ok: true, comment: "" });
		expect(checkComment("  why  ", "optional")).toEqual({ ok: true, comment: "why" });
		expect(checkComment("   ", "required")).toEqual({ ok: false, error: "required" });
		expect(checkComment("x".repeat(1001), "optional")).toEqual({ ok: false, error: "too_long" });
		expect(checkComment(42, "optional")).toEqual({ ok: false, error: "invalid" });
	});
});
