import type { EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import type { RaspCustomRule } from "@/lib/security/rasp/custom-rules";
import type { RaspSettings } from "@/lib/security/rasp/types";
import { applyEdge, applyRasp, compileEdge, compileRaspForApp } from "./compile";
import { refusedAtEdge } from "./guardrails";
import { getRuleSet, type StoredRuleSet } from "./store";
// SHIELD: virtual patching — Edge packs and SDK rules come from the effective catalog (bundled + CVE protection feed).
import { ensurePatchFeed } from "@/lib/security/patch-feed/catalog";
import { environmentEdgePacks, environmentSdkRulesFor } from "@/lib/security/patch-feed/org-patches";
// SHIELD: CVE function guards — the guards of the app's sdk_guard protections in force.
import { cveGuardsFor } from "@/lib/security/patch-feed/guard-delivery";

// SHIELD: security rules engine — where the rule set reaches the layers,
// through the paths they already read:
//
//   Edge  the platform policy's edgeWaf section (/api/collector/device/policy)
//         and the fast access version (/api/edge/decisions): the compiled
//         rules merged over the WAF settings, then the existing signing and
//         versioning, so Edge picks a change up within seconds (access lists)
//         or with its next policy read (everything else)
//   RASP  each app's signed config (/api/rasp/config): attack modes and
//         custom rules merged in before signing; the SDKs pick it up with
//         their next config read
//
// Compiled when served, from the version in force and each layer's settings
// as they are now, so a settings change and a rule change can never disagree.
//
// SHIELD: virtual patching — both paths bring the virtual-patch catalog up to
// date first (patch-feed/catalog.ts), so a pack or rule added by the CVE
// protection feed reaches Edge with its next policy read and SDKs with their
// next config read.

/** The rule set in force, or null when the environment has none (nothing to merge). */
async function inForce(databaseConfigId: string): Promise<StoredRuleSet | null> {
	const stored = await getRuleSet(databaseConfigId);
	return stored.version > 0 && (stored.set.rules.some((r) => r.enabled) || Object.keys(stored.set.groups.packs).length || Object.keys(stored.set.groups.packModes ?? {}).length || stored.set.groups.crawlerVerify !== null) ? stored : null;
}

/**
 * The WAF settings Edge is sent, with the rule set merged over them. Throws
 * when the rule set cannot be read: the policy route then fails, and Edge
 * keeps the policy it last had rather than lifting a block.
 */
export async function edgeWafWithRules(databaseConfigId: string, waf: EdgeWafSettings, stored?: StoredRuleSet | null): Promise<EdgeWafSettings> {
	await ensurePatchFeed();
	const current = stored === undefined ? await inForce(databaseConfigId) : stored;
	if (!current) return waf;
	let ourPeople: string[] = [];
	if (current.set.rules.some((r) => r.enabled && r.source.kind === "our_people")) {
		const { consoleAddresses, environmentOf } = await import("@/lib/platform/response-rules/store");
		const env = await environmentOf(databaseConfigId);
		ourPeople = env ? Array.from(await consoleAddresses(env.organisationId)) : [];
	}
	// SHIELD: virtual patching — the environment's own approved packs are known to the pack override and go to the policy (unreadable throws, as above).
	const envPacks = await environmentEdgePacks(databaseConfigId);
	const { edge } = compileEdge(current.set, { settings: waf, appRoutes: current.appRoutes, ourPeople, ...(envPacks.length ? { envPackIds: envPacks.map((p) => p.id) } : {}) });
	const applied = applyEdge(waf, edge, refusedAtEdge);
	return envPacks.length ? { ...applied, envPacks: envPacks.map((p) => ({ id: p.id, rules: p.rules })) } : applied;
}

/** The rule set in force, read once for many apps (the WAF & RASP page's versions). */
export const ruleSetInForce = inForce;

/** One app's RASP settings and custom rules with the rule set merged in, as its signed config carries them. */
export async function raspWithRules(
	databaseConfigId: string,
	settings: RaspSettings,
	customRules: RaspCustomRule[],
	stored?: StoredRuleSet | null
): Promise<{ settings: RaspSettings; customRules: RaspCustomRule[] }> {
	await ensurePatchFeed();
	// SHIELD: virtual patching — the environment's own approved SDK patches (unreadable throws: the config route answers 503 and the SDK keeps its config).
	const envRules = await environmentSdkRulesFor(databaseConfigId, settings.app);
	if (envRules.length) settings = { ...settings, envRules };
	// SHIELD: CVE function guards (unreadable throws, as above).
	const guards = await cveGuardsFor(databaseConfigId, settings.app);
	if (guards.length) settings = { ...settings, guards };
	const current = stored === undefined ? await inForce(databaseConfigId) : stored;
	if (!current) return { settings, customRules };
	const { rasp } = compileRaspForApp(current.set, {
		app: settings.app,
		mode: settings.mode,
		attacks: settings.attacks,
		enabled: settings.enabled,
		killSwitch: settings.killSwitch,
		active: true,
	});
	return applyRasp(settings, customRules, rasp);
}
