/**
 * @jest-environment node
 */
// SHIELD: custom data kinds — what an organisation may define, how it matches,
// and how it reaches the enforcement policy and devices.

import {
	MAX_CUSTOM_DATA_KINDS,
	MAX_KEYWORDS,
	customKindCell,
	customKindIdFrom,
	customKindsIn,
	findCustomKinds,
	isCustomKindCell,
	parseCustomDataKinds,
	parseMask,
	storedCustomDataKinds,
	type CustomDataKind,
} from "@/lib/platform/collector/custom-data-kinds";
import {
	DEFAULT_ENFORCEMENT_SETTINGS,
	type EnforcementSettings,
	REQUIRED_KEYS,
	anyBlock,
	effectiveSettings,
	enforcementFingerprint,
	enforcementView,
	keyInfo,
	overridesBetween,
	parseEnforcementSettings,
	sensitiveAction,
	sensitiveKey,
	sensitiveKindsOf,
	storedEnforcementSettings,
} from "@/lib/platform/collector/enforcement-settings";
import { strictestSettings } from "@/lib/platform/collector/enforcement-targets";
import { settingsErrorMessage } from "@/lib/platform/collector/enforcement-routes";

const employee: CustomDataKind = { id: "employee_id", name: "Employee ID", match: { type: "masks", masks: ["EMP-######"] } };
const codename: CustomDataKind = { id: "falcon", name: "Project codename", match: { type: "keywords", keywords: ["Project Falcon", "Falcon"] } };

const complete = (extra: Record<string, unknown> = {}): EnforcementSettings =>
	({
		...Object.fromEntries(REQUIRED_KEYS.map((key) => [key, DEFAULT_ENFORCEMENT_SETTINGS[key]])),
		...extra,
	}) as EnforcementSettings;

describe("parseCustomDataKinds", () => {
	it("accepts keywords and masks, trimming and dropping duplicates without regard to case", () => {
		const parsed = parseCustomDataKinds([
			{ id: "falcon", name: "  Project   codename ", match: { type: "keywords", keywords: [" Project  Falcon ", "project falcon", "", "Falcon"] } },
			employee,
		]);
		expect(parsed).toEqual({
			ok: true,
			kinds: [{ id: "falcon", name: "Project codename", match: { type: "keywords", keywords: ["Project Falcon", "Falcon"] } }, employee],
		});
	});

	it.each([
		["not a list", {}, "not_list"],
		["a bad id", [{ ...employee, id: "Employee ID" }], "invalid_id"],
		["a duplicate id", [employee, { ...codename, id: "employee_id" }], "duplicate_id"],
		["a duplicate name", [employee, { ...codename, name: "employee id" }], "duplicate_name"],
		["no name", [{ ...employee, name: "  " }], "invalid_name"],
		["a name of control characters", [{ ...employee, name: "Employee\u0007ID" }], "invalid_name"],
		["an unknown match type", [{ ...employee, match: { type: "regex", regex: ".*" } }], "invalid_match"],
		["no values", [{ ...employee, match: { type: "masks", masks: ["", " "] } }], "no_values"],
		["a one-character keyword", [{ ...codename, match: { type: "keywords", keywords: ["x"] } }], "keyword_too_short"],
		["a keyword of punctuation", [{ ...codename, match: { type: "keywords", keywords: ["--"] } }], "keyword_characters"],
		["a mask with too few placeholders", [{ ...employee, match: { type: "masks", masks: ["EMP-#"] } }], "mask_too_few_placeholders"],
		["a bare mask that matches any short number", [{ ...employee, match: { type: "masks", masks: ["####"] } }], "mask_too_broad"],
		["a mask ending in an escape", [{ ...employee, match: { type: "masks", masks: ["EMP-###\\"] } }], "mask_escape"],
		["a mask with a tab", [{ ...employee, match: { type: "masks", masks: ["EMP\t###"] } }], "mask_characters"],
	])("refuses %s", (_label, input, reason) => {
		const parsed = parseCustomDataKinds(input);
		expect(parsed.ok).toBe(false);
		if (!parsed.ok) expect(parsed.reason).toBe(reason);
	});

	it("folds a name or keyword typed across lines onto one line", () => {
		expect(parseCustomDataKinds([{ ...codename, name: "Project\ncodename", match: { type: "keywords", keywords: ["Project\n Falcon"] } }])).toMatchObject({
			ok: true,
			kinds: [{ name: "Project codename", match: { keywords: ["Project Falcon"] } }],
		});
	});

	it("names the value it refused", () => {
		const parsed = parseCustomDataKinds([{ ...employee, match: { type: "masks", masks: ["EMP-######", "EMP-##"] } }]);
		expect(parsed).toMatchObject({ ok: false, reason: "mask_too_few_placeholders", index: 0, name: "Employee ID", value: "EMP-##" });
	});

	it("caps the list and each kind's values", () => {
		const many = Array.from({ length: MAX_CUSTOM_DATA_KINDS + 1 }, (_, i) => ({ ...employee, id: `k${i}`, name: `Kind ${i}` }));
		expect(parseCustomDataKinds(many)).toMatchObject({ ok: false, reason: "too_many" });
		const words = Array.from({ length: MAX_KEYWORDS + 1 }, (_, i) => `word${i}`);
		expect(parseCustomDataKinds([{ ...codename, match: { type: "keywords", keywords: words } }])).toMatchObject({ ok: false, reason: "too_many_values" });
	});

	it("reads a damaged stored list by dropping the entries that no longer validate", () => {
		expect(storedCustomDataKinds([employee, { id: "bad id", name: "x", match: {} }, codename, { ...codename, id: "again" }])).toEqual([employee, codename]);
		expect(storedCustomDataKinds("nonsense")).toEqual([]);
	});
});

describe("ids and cells", () => {
	it("makes an id from a name, unique among those taken", () => {
		expect(customKindIdFrom("Employee ID")).toBe("employee_id");
		expect(customKindIdFrom("Employee ID", ["employee_id"])).toBe("employee_id_2");
		expect(customKindIdFrom("Ünïcödé — ✓")).toBe("unicode");
		expect(customKindIdFrom("!!!")).toBe("kind");
	});

	it("knows a custom cell by its form", () => {
		expect(customKindCell("employee_id")).toBe("custom_employee_id");
		expect(isCustomKindCell("custom_employee_id")).toBe(true);
		expect(isCustomKindCell("custom_")).toBe(false);
		expect(isCustomKindCell("custom_Employee")).toBe(false);
		expect(isCustomKindCell("payment_card")).toBe(false);
	});
});

describe("matching", () => {
	it("matches a mask's positions, letters in either case, on word boundaries", () => {
		const text = "ids: EMP-004211, emp-123456; not EMP-12345 or EMP-0042117 or XEMP-123456.";
		expect(findCustomKinds(text, [employee]).map((f) => text.slice(f.start, f.end))).toEqual(["EMP-004211", "emp-123456"]);
	});

	it("reads @, * and escapes in a mask", () => {
		const kind: CustomDataKind = { id: "acct", name: "Account", match: { type: "masks", masks: ["ACCT-@@*###", "\\#AB###"] } };
		const text = "ACCT-qx9042 and ACCT-QX-042 and #AB123 and xAB123";
		expect(findCustomKinds(text, [kind]).map((f) => text.slice(f.start, f.end))).toEqual(["ACCT-qx9042", "#AB123"]);
	});

	it("treats regex characters in a mask or keyword as themselves", () => {
		const kind: CustomDataKind = { id: "lit", name: "Literal", match: { type: "masks", masks: ["a.b(###)"] } };
		expect(customKindsIn("a.b(123)", [kind])).toEqual(["lit"]);
		expect(customKindsIn("axb(123)", [kind])).toEqual([]);
		const words: CustomDataKind = { id: "w", name: "Words", match: { type: "keywords", keywords: ["C++ team", "a|b"] } };
		expect(customKindsIn("ask the C++   team", [words])).toEqual(["w"]);
		expect(customKindsIn("a or b", [words])).toEqual([]);
	});

	it("matches whole keywords in either case, spacing loosened, longest first", () => {
		const text = "The PROJECT   falcon plan, not falconry; Falcon alone too.";
		expect(findCustomKinds(text, [codename]).map((f) => text.slice(f.start, f.end))).toEqual(["PROJECT   falcon", "Falcon"]);
	});

	it("finds nothing in empty text or with no kinds", () => {
		expect(findCustomKinds("", [employee])).toEqual([]);
		expect(findCustomKinds("EMP-004211", [])).toEqual([]);
	});

	it("scans adversarial input in linear time", () => {
		const kind: CustomDataKind = { id: "x", name: "X", match: { type: "masks", masks: ["******************************"] } };
		const text = "a".repeat(200_000);
		const started = Date.now();
		findCustomKinds(text, [kind, codename, employee]);
		expect(Date.now() - started).toBeLessThan(2_000);
	});

	it("parses masks into positions", () => {
		expect(parseMask("#@*\\#x")).toEqual({
			ok: true,
			tokens: [{ kind: "digit" }, { kind: "letter" }, { kind: "alnum" }, { kind: "literal", char: "#" }, { kind: "literal", char: "x" }],
		});
	});
});

describe("in the enforcement policy", () => {
	const settings = complete({
		customDataKinds: [employee, codename],
		[sensitiveKey("all", customKindCell("employee_id"))]: "warn",
		[sensitiveKey("coding_agents", customKindCell("employee_id"))]: "block",
	});

	it("accepts the definitions and their cells, and refuses a bad definition with its name", () => {
		const parsed = parseEnforcementSettings(settings, { complete: true });
		expect(parsed.ok).toBe(true);
		expect(keyInfo(sensitiveKey("browser", customKindCell("falcon")))).toEqual({ type: "sensitive", layer: "browser", cell: "custom_falcon" });
		const bad = parseEnforcementSettings(complete({ customDataKinds: [{ ...employee, match: { type: "masks", masks: ["EMP-##"] } }] }), { complete: true });
		expect(bad.ok).toBe(false);
		if (!bad.ok) {
			expect(bad.error).toBe("invalid_custom_kinds");
			expect(settingsErrorMessage(bad.error, bad.key, bad.detail)).toBe(
				'The kind of data "Employee ID" cannot be saved: "EMP-##": a format needs at least 3 of #, @ or *; for fixed text, use keywords.'
			);
		}
	});

	it("leaves the list optional for policies saved before it existed", () => {
		expect(parseEnforcementSettings(complete(), { complete: true }).ok).toBe(true);
		expect(sensitiveKindsOf(complete())).not.toContain("custom_employee_id");
	});

	it("resolves a custom kind like a built-in one, and blocking it counts for failing closed", () => {
		expect(sensitiveAction(settings, "browser", "custom_employee_id")).toBe("warn");
		expect(sensitiveAction(settings, "coding_agents", "custom_employee_id")).toBe("block");
		// No cell of its own: the defaults apply, as for any kind.
		expect(sensitiveAction(settings, "proxy", "custom_falcon")).toBe(sensitiveAction(settings, "proxy", "payment_card"));
		expect(anyBlock(complete())).toBe(false);
		expect(anyBlock(settings)).toBe(true);
	});

	it("sends each kind with every channel's action to devices, without changing the built-in fields", () => {
		const view = enforcementView(settings);
		expect(view.customDataKinds).toEqual([
			{ ...employee, actions: { browser: "warn", proxy: "warn", coding_agents: "block" } },
			{ ...codename, actions: { browser: "off", proxy: "off", coding_agents: "off" } },
		]);
		const before = enforcementView(complete());
		expect(view.agentGuard).toBe(before.agentGuard);
		expect(view.aiGuardKinds).toEqual(before.aiGuardKinds);
		expect(before.customDataKinds).toEqual([]);
	});

	it("changes the fingerprint when a definition or a custom cell changes", () => {
		const base = enforcementFingerprint(settings);
		expect(enforcementFingerprint({ ...settings, customDataKinds: [employee] })).not.toBe(base);
		expect(enforcementFingerprint({ ...settings, [sensitiveKey("browser", "custom_falcon")]: "block" })).not.toBe(base);
	});

	it("reads a stored policy, dropping a damaged definition and reading a damaged custom cell as block", () => {
		const stored = storedEnforcementSettings(
			JSON.stringify({ ...settings, customDataKinds: [employee, { id: "!", name: "", match: null }], [sensitiveKey("browser", "custom_falcon")]: "explode" })
		);
		expect(stored.customDataKinds).toEqual([employee]);
		expect(stored[sensitiveKey("browser", "custom_falcon")]).toBe("block");
	});

	it("diffs environments over custom kinds so overrides reproduce the target exactly", () => {
		const org = effectiveSettings(settings);
		const target = effectiveSettings({ ...settings, [sensitiveKey("browser", "default")]: "block" }, {});
		delete (target as Record<string, unknown>)[sensitiveKey("coding_agents", "custom_employee_id")];
		const overrides = overridesBetween(org, target);
		expect(enforcementFingerprint({ ...org, ...overrides })).toBe(enforcementFingerprint(target));
	});

	it("takes the strictest custom-kind action across a person's groups", () => {
		const env = effectiveSettings(settings);
		const merged = strictestSettings([
			{ ...env, [sensitiveKey("browser", "custom_falcon")]: "warn" },
			{ ...env, [sensitiveKey("browser", "custom_falcon")]: "block" },
		]);
		expect(sensitiveAction(merged, "browser", "custom_falcon")).toBe("block");
	});
});
