// SHIELD: central policy — the organisation's enforcement policy, its
// environment overrides, and the migration from per-environment rows.

import { AI_GUARD_KINDS, type AiGuardAction } from "@/lib/platform/collector/ai-guard";
import { type CollectorPolicy, DEFAULT_COLLECTOR_POLICY, collectorPolicyFromRow } from "@/lib/platform/collector/policy-model";
import {
	DEFAULT_ENFORCEMENT_SETTINGS,
	type EnforcementSettings,
	anyBlock,
	cellFallback,
	changedSettings,
	effectiveSettings,
	enforcementFingerprint,
	enforcementView,
	legacyChangeOverrides,
	legacyToSettings,
	overridesBetween,
	parseEnforcementSettings,
	planOrganisationPolicy,
	sensitiveAction,
	sensitiveSource,
	storedEnforcementSettings,
} from "@/lib/platform/collector/enforcement-settings";

const ORG: EnforcementSettings = {
	...DEFAULT_ENFORCEMENT_SETTINGS,
	"sensitive.all.default": "warn",
	"sensitive.all.private_key": "block",
	"sensitive.browser.email": "mask",
	"sensitive.coding_agents.default": "block",
	"aiTools.deepseek": "block",
	"aiTools.default": "warn",
};

/** The old view fields, which clients read, from a legacy policy. */
const legacyView = (p: CollectorPolicy) => ({
	agentGuard: p.agentGuard,
	agentGuardFiles: p.agentGuardFiles,
	guardFailClosed: p.guardFailClosed,
	editPolicy: p.editPolicy,
	injectionMode: p.injectionMode,
	gatewayInjectionMode: p.gatewayInjectionMode,
	injectionLlmCheck: p.injectionLlmCheck,
	aiGuard: p.aiGuard,
	aiGuardKinds: p.aiGuardKinds,
	aiTools: p.aiTools,
	aiWarnOverride: p.aiWarnOverride,
});

/** The old fields as a client applies them: each kind's action and each tool's. */
const resolvedLegacy = (v: ReturnType<typeof legacyView>) => ({
	...v,
	aiGuardKinds: Object.fromEntries(AI_GUARD_KINDS.map((k) => [k, v.aiGuardKinds[k] ?? v.aiGuard])),
	aiTools: Object.fromEntries(
		["default", "openai", "anthropic", "deepseek", ...Object.keys(v.aiTools)].map((t) => [t, v.aiTools[t] ?? v.aiTools.default ?? "allow"])
	),
});

const pickLegacy = (v: ReturnType<typeof enforcementView>) => {
	const { proxyGuard, proxyGuardKinds, agentGuardKinds, approvedModelsMode, customAiHosts, fileUploadScan, fileUploadUninspectable, personalAiAccounts, customDataKinds, ...rest } = v;
	void proxyGuard;
	void proxyGuardKinds;
	void agentGuardKinds;
	void approvedModelsMode;
	void customAiHosts;
	void fileUploadScan;
	void fileUploadUninspectable;
	void personalAiAccounts;
	void customDataKinds;
	return rest;
};

describe("inheritance", () => {
	it("an environment with no overrides enforces the organization's policy", () => {
		const effective = effectiveSettings(ORG, {});
		expect(effective).toEqual(ORG);
		expect(sensitiveAction(effective, "browser", "private_key")).toBe("block");
		expect(sensitiveAction(effective, "browser", "email")).toBe("mask");
		expect(sensitiveAction(effective, "proxy", "email")).toBe("warn");
		expect(sensitiveAction(effective, "coding_agents", "email")).toBe("off");
		expect(sensitiveAction(effective, "coding_agents", "ssn")).toBe("block");
	});

	it("an override of one field changes that field only", () => {
		const effective = effectiveSettings(ORG, { "sensitive.proxy.payment_card": "block", aiWarnOverride: false });
		expect(sensitiveAction(effective, "proxy", "payment_card")).toBe("block");
		expect(sensitiveAction(effective, "browser", "payment_card")).toBe("warn");
		expect(effective.aiWarnOverride).toBe(false);
		expect(changedSettings(ORG, effective)).toEqual({
			aiWarnOverride: { before: true, after: false },
			"sensitive.proxy.payment_card": { before: null, after: "block" },
		});
	});

	it("resetting an override (deleting its key) inherits the organization's value again", () => {
		const overrides: EnforcementSettings = { "sensitive.all.default": "block" };
		expect(sensitiveAction(effectiveSettings(ORG, overrides), "proxy", "ssn")).toBe("block");
		delete overrides["sensitive.all.default"];
		expect(sensitiveAction(effectiveSettings(ORG, overrides), "proxy", "ssn")).toBe("warn");
	});

	it("an organization with no policy enforces the defaults: nothing", () => {
		const effective = effectiveSettings(null, null);
		for (const channel of ["browser", "proxy", "coding_agents"] as const) {
			for (const kind of AI_GUARD_KINDS) expect(sensitiveAction(effective, channel, kind)).toBe("off");
		}
		expect(effective.injectionMode).toBe("warn");
	});

	it("the most specific value wins: channel kind, channel default, kind, default", () => {
		const s: EnforcementSettings = {
			"sensitive.all.default": "warn",
			"sensitive.all.ssn": "mask",
			"sensitive.proxy.default": "block",
			"sensitive.proxy.email": "off",
		};
		expect(sensitiveAction(s, "proxy", "email")).toBe("off");
		expect(sensitiveSource(s, "proxy", "email")).toEqual({ layer: "proxy", cell: "email" });
		expect(sensitiveAction(s, "proxy", "ssn")).toBe("block");
		expect(sensitiveSource(s, "proxy", "ssn")).toEqual({ layer: "proxy", cell: "default" });
		expect(sensitiveAction(s, "browser", "ssn")).toBe("mask");
		expect(sensitiveSource(s, "browser", "ssn")).toEqual({ layer: "all", cell: "ssn" });
		expect(sensitiveAction(s, "browser", "phone")).toBe("warn");
		expect(cellFallback(s, "proxy", "iban")).toBe("block");
		expect(cellFallback(s, "browser", "ssn")).toBe("mask");
	});

	it("coding agents enforce an inherited mask as block", () => {
		const s: EnforcementSettings = { "sensitive.all.default": "mask" };
		expect(sensitiveAction(s, "browser", "ssn")).toBe("mask");
		expect(sensitiveAction(s, "coding_agents", "ssn")).toBe("block");
		expect(enforcementView(s).agentGuardKinds.ssn).toBe("block");
		expect(enforcementView(s).agentGuard).toBe("block");
	});
});

describe("validation", () => {
	it("accepts a complete organization policy", () => {
		expect(parseEnforcementSettings(ORG, { complete: true })).toEqual({ ok: true, settings: ORG });
	});

	it.each([
		["not an object", [], "not_object", undefined],
		["an unknown key", { nope: true }, "unknown_key", "nope"],
		["an unknown kind", { "sensitive.all.passport": "block" }, "unknown_key", "sensitive.all.passport"],
		["an unknown layer", { "sensitive.email.default": "block" }, "unknown_key", "sensitive.email.default"],
		["an unknown action", { "sensitive.all.ssn": "erase" }, "invalid_value", "sensitive.all.ssn"],
		["mask for coding agents", { "sensitive.coding_agents.ssn": "mask" }, "coding_mask", "sensitive.coding_agents.ssn"],
		["a bad vendor slug", { "aiTools.../etc": "block" }, "unknown_key", "aiTools.../etc"],
		["a bad tool action", { "aiTools.openai": "mask" }, "invalid_value", "aiTools.openai"],
		["a non-boolean toggle", { guardFailClosed: "yes" }, "invalid_value", "guardFailClosed"],
		["a bad level", { injectionMode: "loud" }, "invalid_value", "injectionMode"],
		["bad edit rules", { editRules: [{ paths: ["../x;rm"], action: "block" }] }, "invalid_edit_rules", "editRules"],
	])("refuses %s", (_label, input, error, key) => {
		expect(parseEnforcementSettings(input, { complete: false })).toEqual({ ok: false, error, key });
	});

	it("needs every required key in an organization policy, but not in overrides", () => {
		const partial = { "sensitive.all.default": "warn" };
		expect(parseEnforcementSettings(partial, { complete: true })).toMatchObject({ ok: false, error: "missing_required" });
		expect(parseEnforcementSettings(partial, { complete: false })).toEqual({ ok: true, settings: partial });
	});

	it("reads a damaged stored value as the strictest and drops unknown keys", () => {
		expect(
			storedEnforcementSettings(JSON.stringify({ "sensitive.all.ssn": "erase", "sensitive.coding_agents.email": "mask", "aiTools.openai": "maybe", injectionMode: "?", junk: 1 }))
		).toEqual({ "sensitive.all.ssn": "block", "sensitive.coding_agents.email": "block", "aiTools.openai": "block", injectionMode: "block" });
		expect(storedEnforcementSettings("{not json")).toEqual({});
	});
});

describe("device policy view", () => {
	it("keeps the old field names and meanings, and adds the proxy's and coding agents' per-kind actions", () => {
		const view = enforcementView(effectiveSettings(ORG, { "sensitive.proxy.default": "block" }));
		expect(view.aiGuard).toBe("warn");
		expect(view.aiGuardKinds).toEqual({ private_key: "block", email: "mask" });
		expect(view.proxyGuard).toBe("block");
		expect(view.proxyGuardKinds).toEqual({ private_key: "block" });
		expect(view.agentGuard).toBe("block");
		expect(view.agentGuardKinds.email).toBe("off");
		expect(view.agentGuardKinds.api_key).toBe("block");
		expect(view.aiTools).toEqual({ deepseek: "block", default: "warn" });
	});

	it("fails closed only where a channel blocks something", () => {
		const warnOnly = { ...DEFAULT_ENFORCEMENT_SETTINGS, "sensitive.all.default": "warn", guardFailClosed: true };
		expect(anyBlock(warnOnly)).toBe(false);
		expect(enforcementView(warnOnly).guardFailClosed).toBe(false);
		expect(enforcementView({ ...warnOnly, "sensitive.browser.ssn": "block" }).guardFailClosed).toBe(true);
	});
});

// A few legacy rows, as they are stored, covering every enforcement field.
const ROWS: Record<string, Parameters<typeof collectorPolicyFromRow>[0]> = {
	off: { browsingLevel: "off", netObserve: false, fingerprintKeys: false, agentGuard: "off", agentGuardFiles: true },
	strict: {
		browsingLevel: "domains",
		netObserve: true,
		fingerprintKeys: true,
		agentGuard: "block",
		agentGuardFiles: false,
		guardFailClosed: true,
		editRules: JSON.stringify([{ paths: ["infra/**"], action: "block", autoAcceptOnly: false, reason: "infra" }]),
		editCostPatterns: "warn",
		injectionMode: "block",
		gatewayInjectionMode: "off",
		injectionLlmCheck: true,
		aiGuard: "mask",
		aiGuardKinds: JSON.stringify({ private_key: "block", email: "mask", phone: "mask" }),
		aiTools: JSON.stringify({ deepseek: "block", default: "warn" }),
		aiWarnOverride: false,
	},
	warnEverywhere: {
		browsingLevel: "off",
		netObserve: false,
		fingerprintKeys: false,
		agentGuard: "warn",
		agentGuardFiles: true,
		aiGuard: "warn",
		aiGuardKinds: JSON.stringify({ ssn: "block" }),
		aiTools: JSON.stringify({ openai: "warn" }),
	},
	failClosedOnAiOnly: {
		browsingLevel: "off",
		netObserve: false,
		fingerprintKeys: false,
		agentGuard: "off",
		agentGuardFiles: true,
		guardFailClosed: true,
		aiGuard: "block",
	},
};

describe("the policy made from an environment's row", () => {
	it.each(Object.keys(ROWS))("gives back exactly the fields the row gave (%s)", (name) => {
		const legacy = collectorPolicyFromRow(ROWS[name]);
		const view = enforcementView(effectiveSettings(legacyToSettings(legacy)));
		expect(pickLegacy(view)).toEqual(legacyView(legacy));
	});

	it("keeps the coding-agent hooks' kinds: the level for the eight they checked, off for the rest", () => {
		const view = enforcementView(effectiveSettings(legacyToSettings(collectorPolicyFromRow(ROWS.warnEverywhere))));
		expect(view.agentGuardKinds).toEqual({
			api_key: "warn",
			private_key: "warn",
			password: "warn",
			connection_string: "warn",
			ssn: "warn",
			payment_card: "warn",
			token: "warn",
			cloud_credential: "warn",
			email: "off",
			phone: "off",
			iban: "off",
			ip_address: "off",
		});
		// And the proxy follows the extension, as the old fields covered both.
		expect(view.proxyGuard).toBe("warn");
		expect(view.proxyGuardKinds).toEqual({ ssn: "block" });
	});

	it("is the default policy for an environment with no row", () => {
		expect(legacyToSettings(DEFAULT_COLLECTOR_POLICY)).toEqual(DEFAULT_ENFORCEMENT_SETTINGS);
	});
});

describe("migration plan", () => {
	const env = (id: string, row: keyof typeof ROWS, environment = "production", createdAt = 0) => ({
		databaseConfigId: id,
		environment,
		createdAt: new Date(createdAt),
		settings: legacyToSettings(collectorPolicyFromRow(ROWS[row])),
	});
	const effectiveOf = (plan: ReturnType<typeof planOrganisationPolicy>, id: string) =>
		enforcementFingerprint(effectiveSettings(plan.organisation, plan.overrides[id]));

	it("environments that agree become the organization's policy with no overrides", () => {
		const plan = planOrganisationPolicy([env("a", "strict"), env("b", "strict", "staging", 1)]);
		expect(plan.organisation).toEqual(legacyToSettings(collectorPolicyFromRow(ROWS.strict)));
		expect(plan.overrides).toEqual({});
	});

	it("the most common settings win, and every other environment keeps what it enforced", () => {
		const envs = [env("a", "warnEverywhere", "dev", 0), env("b", "strict", "production", 1), env("c", "warnEverywhere", "staging", 2), env("d", "off", "qa", 3)];
		const plan = planOrganisationPolicy(envs);
		expect(plan.organisation).toEqual(envs[0].settings);
		expect(Object.keys(plan.overrides).sort()).toEqual(["b", "d"]);
		for (const e of envs) expect(effectiveOf(plan, e.databaseConfigId)).toBe(enforcementFingerprint(e.settings));
		// What each environment's clients act on is unchanged: field for field
		// where nothing is overridden; where something is, an override may
		// name a kind or tool explicitly with the value it already had.
		const rowOf: Record<string, keyof typeof ROWS> = { a: "warnEverywhere", b: "strict", c: "warnEverywhere", d: "off" };
		for (const e of envs) {
			const before = legacyView(collectorPolicyFromRow(ROWS[rowOf[e.databaseConfigId]]));
			const after = pickLegacy(enforcementView(effectiveSettings(plan.organisation, plan.overrides[e.databaseConfigId])));
			if (!plan.overrides[e.databaseConfigId]) expect(after).toEqual(before);
			expect(resolvedLegacy(after)).toEqual(resolvedLegacy(before));
		}
	});

	it("a tie goes to the production environment's settings, then the oldest", () => {
		expect(planOrganisationPolicy([env("a", "off", "staging", 0), env("b", "strict", "production", 5)]).organisation).toEqual(env("b", "strict").settings);
		expect(planOrganisationPolicy([env("a", "off", "dev", 9), env("b", "strict", "qa", 5)]).organisation).toEqual(env("b", "strict").settings);
	});

	it("an organization with no environments starts from the defaults", () => {
		expect(planOrganisationPolicy([])).toEqual({ organisation: DEFAULT_ENFORCEMENT_SETTINGS, overrides: {} });
	});
});

describe("overridesBetween", () => {
	// Every combination of a few cells, so a key only one side sets is covered in each layer.
	const actions: (AiGuardAction | undefined)[] = [undefined, "off", "warn", "mask", "block"];
	const codingActions = actions.filter((a) => a !== "mask");
	const variants: EnforcementSettings[] = [];
	for (const allSsn of actions)
		for (const browserDefault of actions)
			for (const codingDefault of codingActions)
				for (const tool of [undefined, "block"] as const) {
					const s: EnforcementSettings = { ...DEFAULT_ENFORCEMENT_SETTINGS, "sensitive.all.default": "warn" };
					if (allSsn) s["sensitive.all.ssn"] = allSsn;
					if (browserDefault) s["sensitive.browser.default"] = browserDefault;
					if (codingDefault) s["sensitive.coding_agents.default"] = codingDefault;
					else delete s["sensitive.coding_agents.default"];
					if (tool) s["aiTools.openai"] = tool;
					variants.push(s);
				}

	it("makes any base enforce exactly what any target enforces", () => {
		const bases = variants.filter((_, i) => i % 7 === 0);
		for (const base of bases) {
			for (const target of variants) {
				const effective = effectiveSettings(base, overridesBetween(base, target));
				expect(enforcementFingerprint(effective)).toBe(enforcementFingerprint(target));
			}
		}
	});

	it("is empty when nothing differs", () => {
		expect(overridesBetween(ORG, { ...ORG })).toEqual({});
	});
});

describe("an older client changing the old fields", () => {
	const current = effectiveSettings(ORG, {});
	const before = { ...DEFAULT_COLLECTOR_POLICY, ...enforcementView(current) } as CollectorPolicy;

	it("sets the extension's and proxy's default and keeps the kinds it named", () => {
		const next = { ...before, aiGuard: "block" as const };
		const patch = legacyChangeOverrides(before, next, current);
		const view = enforcementView(effectiveSettings(ORG, patch));
		expect(view.aiGuard).toBe("block");
		expect(view.proxyGuard).toBe("block");
		expect(view.aiGuardKinds).toEqual(before.aiGuardKinds);
	});

	it("sets the coding agents' level for the kinds the old hooks checked, and leaves the rest", () => {
		const next = { ...before, agentGuard: "warn" as const };
		const view = enforcementView(effectiveSettings(ORG, legacyChangeOverrides(before, next, current)));
		expect(view.agentGuard).toBe("warn");
		expect(view.agentGuardKinds.ssn).toBe("warn");
		expect(view.agentGuardKinds.email).toBe("off");
	});

	it("maps scalar and tool changes one to one", () => {
		const next = { ...before, aiWarnOverride: false, injectionMode: "block" as const, aiTools: { default: "warn", openai: "block" } as CollectorPolicy["aiTools"] };
		expect(legacyChangeOverrides(before, next, current)).toEqual({
			aiWarnOverride: false,
			injectionMode: "block",
			"aiTools.deepseek": "warn",
			"aiTools.openai": "block",
		});
	});
});
