/**
 * @jest-environment node
 */
// SHIELD: custom AI hosts — what an organisation may add to the browser
// extension's coverage, and how it reaches devices.

import {
	BUILT_IN_AI_HOSTS,
	customVendorId,
	deviceAiHosts,
	MAX_CUSTOM_AI_HOSTS,
	normaliseCustomHost,
	parseCustomAiHosts,
	storedCustomAiHosts,
} from "@/lib/platform/collector/custom-ai-hosts";
import { AI_WEB_HOSTS } from "@/lib/platform/collector/ai-guard";
import {
	DEFAULT_ENFORCEMENT_SETTINGS,
	REQUIRED_KEYS,
	enforcementFingerprint,
	enforcementView,
	effectiveSettings,
	overridesBetween,
	parseEnforcementSettings,
	storedEnforcementSettings,
} from "@/lib/platform/collector/enforcement-settings";

const ok = (input: string) => {
	const r = normaliseCustomHost(input);
	return r.ok ? r.host : `!${r.reason}`;
};

describe("normaliseCustomHost", () => {
	it("accepts host names, wildcard subdomain patterns and IPv4 addresses, normalized", () => {
		expect(ok("ai.corp.example.com")).toBe("ai.corp.example.com");
		expect(ok("  AI.Corp.Example.COM. ")).toBe("ai.corp.example.com");
		expect(ok("*.corp.example.com")).toBe("*.corp.example.com");
		expect(ok("example.co.uk")).toBe("example.co.uk");
		expect(ok("10.20.30.40")).toBe("10.20.30.40");
		expect(ok("chat.internal-ai.corp")).toBe("chat.internal-ai.corp");
	});

	it("turns an internationalised name into punycode", () => {
		expect(ok("ki.bücher.example")).toBe("ki.xn--bcher-kva.example");
	});

	it.each([
		["", "empty"],
		["https://ai.example.com", "scheme"],
		["ftp://ai.example.com", "scheme"],
		["ai.example.com/chat", "path"],
		["ai.example.com?x=1", "path"],
		["ai.example.com#x", "path"],
		["ai.example.com:8443", "port"],
		["user@ai.example.com", "characters"],
		["ai .example.com", "characters"],
		["ai_x.example.com", "characters"],
		["-ai.example.com", "characters"],
		["ai.*.example.com", "wildcard"],
		["*ai.example.com", "wildcard"],
		["*.*.example.com", "wildcard"],
		["*.10.0.0.1", "wildcard"],
		["localhost", "single_label"],
		["*.com", "single_label"],
		["com", "single_label"],
		["1.2.3.4.5", "characters"],
		["*.co.uk", "too_broad"],
		["co.uk", "too_broad"],
		["*.github.io", "too_broad"],
		["vercel.app", "too_broad"],
		["*.amazonaws.com", "too_broad"],
		["chatgpt.com", "built_in"],
		["www.chatgpt.com", "built_in"],
		["*.openai.com", "built_in"],
		["google.com", "built_in"],
		["microsoft.com", "built_in"],
		[`${"a".repeat(64)}.example.com`, "characters"],
		[`${"a.".repeat(130)}com`, "too_long"],
	])("refuses %j (%s)", (input, reason) => {
		expect(ok(input)).toBe(`!${reason}`);
	});

	it("knows the built-in list", () => {
		for (const hosts of Object.values(AI_WEB_HOSTS)) for (const h of hosts) expect(BUILT_IN_AI_HOSTS).toContain(h);
		expect(BUILT_IN_AI_HOSTS).toContain("m365.cloud.microsoft");
	});
});

describe("parseCustomAiHosts", () => {
	it("accepts a list of { host, action }", () => {
		expect(parseCustomAiHosts([{ host: "AI.example.com", action: "warn" }])).toEqual({ ok: true, hosts: [{ host: "ai.example.com", action: "warn" }] });
		expect(parseCustomAiHosts([])).toEqual({ ok: true, hosts: [] });
	});

	it("says which entry is wrong and why", () => {
		expect(parseCustomAiHosts([{ host: "a.example.com", action: "allow" }, { host: "https://b.example.com", action: "allow" }])).toMatchObject({
			ok: false,
			error: "invalid_host",
			index: 1,
			reason: "scheme",
		});
		expect(parseCustomAiHosts([{ host: "a.example.com", action: "permit" }])).toMatchObject({ ok: false, error: "invalid_action", index: 0 });
		expect(parseCustomAiHosts(["a.example.com"])).toMatchObject({ ok: false, error: "invalid_entry", index: 0 });
		expect(parseCustomAiHosts({})).toMatchObject({ ok: false, error: "not_list" });
		expect(parseCustomAiHosts(Array.from({ length: MAX_CUSTOM_AI_HOSTS + 1 }, (_, i) => ({ host: `h${i}.example.com`, action: "allow" })))).toMatchObject({ ok: false, error: "too_many" });
		expect(parseCustomAiHosts([{ host: "a.example.com", action: "allow" }, { host: "*.a.example.com", action: "warn" }])).toMatchObject({ ok: false, reason: "duplicate" });
	});

	it("reads a stored list leniently: drops what no longer validates, an unknown action reads as block", () => {
		expect(storedCustomAiHosts([{ host: "a.example.com", action: "nope" }, { host: "chatgpt.com", action: "allow" }, "junk", null])).toEqual([{ host: "a.example.com", action: "block" }]);
		expect(storedCustomAiHosts("nope")).toEqual([]);
	});
});

describe("device policy sites", () => {
	it("adds one vendor per custom host, with its action, and lists the ones prompt protection runs on", () => {
		const out = deviceAiHosts(AI_WEB_HOSTS, { default: "block", deepseek: "block" }, [
			{ host: "ai.corp.example.com", action: "allow" },
			{ host: "*.labs.example.org", action: "warn" },
			{ host: "blocked.example.net", action: "block" },
		]);
		const v = customVendorId("ai.corp.example.com");
		expect(v).toMatch(/^custom-[0-9a-f]{8}$/);
		expect(customVendorId("*.ai.corp.example.com")).toBe(v);
		expect(out.aiHosts[v]).toEqual(["ai.corp.example.com"]);
		expect(out.aiTools[v]).toBe("allow");
		expect(out.aiTools[customVendorId("labs.example.org")]).toBe("warn");
		expect(out.aiTools.deepseek).toBe("block");
		expect(out.customAiHosts).toEqual(["ai.corp.example.com", "labs.example.org"]);
		expect(out.aiHosts.openai).toEqual([...AI_WEB_HOSTS.openai]);
	});

	it("changes nothing without custom hosts", () => {
		expect(deviceAiHosts(AI_WEB_HOSTS, { openai: "warn" }, [])).toEqual({ aiHosts: AI_WEB_HOSTS, aiTools: { openai: "warn" }, customAiHosts: [] });
	});
});

describe("the new enforcement settings", () => {
	it("are optional in an organization policy, and default to: no custom hosts, files checked, unreadable files allowed", () => {
		for (const key of ["customAiHosts", "fileUploadScan", "fileUploadUninspectable"]) expect(REQUIRED_KEYS).not.toContain(key);
		expect(parseEnforcementSettings({ ...DEFAULT_ENFORCEMENT_SETTINGS }, { complete: true }).ok).toBe(true);
		const view = enforcementView(effectiveSettings(DEFAULT_ENFORCEMENT_SETTINGS));
		expect(view).toMatchObject({ customAiHosts: [], fileUploadScan: true, fileUploadUninspectable: "off" });
	});

	it("validate their values and name the refused entry", () => {
		const bad = parseEnforcementSettings({ customAiHosts: [{ host: "*.com", action: "allow" }] }, { complete: false });
		expect(bad).toMatchObject({ ok: false, error: "invalid_custom_hosts", key: "customAiHosts", detail: { index: 0, reason: "single_label" } });
		expect(parseEnforcementSettings({ fileUploadScan: "yes" }, { complete: false })).toMatchObject({ ok: false, error: "invalid_value" });
		expect(parseEnforcementSettings({ fileUploadUninspectable: "mask" }, { complete: false })).toMatchObject({ ok: false, error: "invalid_value" });
	});

	it("read a damaged stored list without dropping the rest of it, and a damaged level as block", () => {
		const stored = storedEnforcementSettings(
			JSON.stringify({ customAiHosts: [{ host: "a.example.com", action: "allow" }, { host: "https://x" }], fileUploadUninspectable: "??" })
		);
		expect(stored.customAiHosts).toEqual([{ host: "a.example.com", action: "allow" }]);
		expect(stored.fileUploadUninspectable).toBe("block");
	});

	it("change what an environment enforces, and overrides reproduce them", () => {
		const org = { ...DEFAULT_ENFORCEMENT_SETTINGS };
		const env = { ...org, customAiHosts: [{ host: "a.example.com", action: "warn" as const }], fileUploadScan: false };
		expect(enforcementFingerprint(env)).not.toBe(enforcementFingerprint(org));
		const back = overridesBetween(env, org);
		expect(back.customAiHosts).toEqual([]);
		expect(back.fileUploadScan).toBe(true);
		expect(enforcementFingerprint({ ...env, ...back })).toBe(enforcementFingerprint(org));
	});
});
