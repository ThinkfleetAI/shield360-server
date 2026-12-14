/**
 * @jest-environment node
 *
 * SHIELD: RASP environment defaults — set once for every app instead of app
 * by app. A following app gets the defaults' mode, attack modes and IAST,
 * with its own attack-type choices (such as a block from RASP decisions)
 * winning; an app on its own settings ignores them; bad input is refused.
 */
import { BUILT_IN_RASP_DEFAULTS, defaultModeOf, defaultsOfRow, effectiveRaspSettings, followsDefaults, parseRaspDefaultsInput } from "@/lib/security/rasp/defaults-shared";
import { defaultRaspSettings } from "@/lib/security/rasp/types";

const DEFAULTS = { mode: "block" as const, attacks: { xss: "monitor" as const, ssrf: "off" as const }, iast: true };

describe("effectiveRaspSettings", () => {
	it("gives an app with nothing saved the defaults", () => {
		expect(effectiveRaspSettings(defaultRaspSettings("orders"), DEFAULTS)).toMatchObject({ mode: "block", attacks: { xss: "monitor", ssrf: "off" }, iast: true });
	});

	it("keeps a following app's own attack-type choice over the defaults'", () => {
		const own = { ...defaultRaspSettings("orders"), followDefaults: true, mode: "monitor" as const, attacks: { ssrf: "block" as const }, iast: false };
		expect(effectiveRaspSettings(own, DEFAULTS)).toMatchObject({ mode: "block", attacks: { xss: "monitor", ssrf: "block" }, iast: true });
	});

	it("leaves an app on its own settings alone", () => {
		const own = { ...defaultRaspSettings("orders"), followDefaults: false, mode: "monitor" as const, attacks: {} };
		expect(effectiveRaspSettings(own, DEFAULTS)).toBe(own);
	});

	it("keeps everything that is not a mode or IAST per app", () => {
		const own = { ...defaultRaspSettings("orders"), enabled: false, killSwitch: true, snippets: true, allow: { commands: ["git"], outboundHosts: [], fileRoots: [] } };
		expect(effectiveRaspSettings(own, DEFAULTS)).toMatchObject({ enabled: false, killSwitch: true, snippets: true, allow: { commands: ["git"] } });
	});
});

describe("parsing and reading the defaults", () => {
	it("accepts modes and IAST, and refuses what is not one", () => {
		expect(parseRaspDefaultsInput({ mode: "block", attacks: { sql_injection: "off" }, iast: true })).toEqual({ ok: true, defaults: { mode: "block", attacks: { sql_injection: "off" }, iast: true } });
		expect(parseRaspDefaultsInput({ mode: "off" }).ok).toBe(false);
		expect(parseRaspDefaultsInput({ attacks: { sql_injection: "maybe" } }).ok).toBe(false);
		expect(parseRaspDefaultsInput({ attacks: { xss: "block" } }).ok).toBe(false);
		expect(parseRaspDefaultsInput({ iast: "yes" }).ok).toBe(false);
		expect(parseRaspDefaultsInput([]).ok).toBe(false);
	});

	it("falls back to the built-in defaults for a stored value that is no longer valid", () => {
		expect(defaultsOfRow(null)).toBe(BUILT_IN_RASP_DEFAULTS);
		expect(defaultsOfRow({ mode: "loud", attacks: { sql_injection: "block", nope: "block", xss: "block" }, iast: true })).toEqual({ mode: "monitor", attacks: { sql_injection: "block" }, iast: true });
	});

	it("says which apps follow and what an attack type ends up in", () => {
		expect(followsDefaults({})).toBe(true);
		expect(followsDefaults({ followDefaults: false })).toBe(false);
		expect(defaultModeOf(DEFAULTS, "ssrf")).toBe("off");
		expect(defaultModeOf(DEFAULTS, "sql_injection")).toBe("block");
	});
});
