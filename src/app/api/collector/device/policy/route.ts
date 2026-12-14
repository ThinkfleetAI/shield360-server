import getMessage from "@/constants/messages";
import {
	authenticateCollector,
	COLLECTOR_TOKEN_HEADER,
} from "@/lib/platform/collector/enrollment";
import { getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import { effectivePolicyFor, namedUsers } from "@/lib/platform/collector/overrides";
import { devicePolicyPayload } from "@/lib/platform/sequence-policies/store";
import { AI_WEB_HOSTS } from "@/lib/platform/collector/ai-guard";
import { devicePolicyVersion, GUARD_POLICY_MAX_AGE_HOURS } from "@/lib/platform/collector/device-policy";
import { extensionPreflight, withExtensionCors } from "@/lib/platform/collector/extension-cors";
import { approvedModelsEnforcement, getApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";
import asaw from "@/utils/asaw";
import { contentPolicyFor } from "@/lib/platform/retention/store";
// SHIELD: AI account identity — whether collectors may send AI account emails.
import { accountEmailsAllowed } from "@/lib/platform/ai-accounts/policy";
// SHIELD: company AI accounts only — what clients classify an account by.
import { companyAccountsFor } from "@/lib/platform/ai-accounts/enforcement";
// SHIELD: custom AI hosts — the organisation's own AI sites.
import { deviceAiHosts } from "@/lib/platform/collector/custom-ai-hosts";
// SHIELD: AI catalog — what collectors match AI by.
import { buildDeviceAiCatalog, deviceCatalogAnswer, heldCatalogVersion } from "@/lib/platform/collector/device-catalog";
import { catalogOverrides } from "@/lib/platform/analyst/classify/overrides";
import { getAiEndpoints } from "@/lib/platform/collector/ai-endpoints-store";
// SHIELD: policy targeting — the enforcement policy for the people on this device.
import { targetedSettingsFor } from "@/lib/platform/collector/enforcement-target-store";
import { enforcementView, withEnforcement } from "@/lib/platform/collector/enforcement-settings";
import { strictestSettings } from "@/lib/platform/collector/enforcement-targets";
import { effectiveEnforcementPolicy } from "@/lib/platform/collector/enforcement-store";
// SHIELD: data policies — per-entity sensitive data compliance from cost guardrails.
import { dataPolicySettingsFor } from "@/lib/budgets/data-policy-service";
// SHIELD: Shield360 Edge — the per-key budget Edge instances read with the policy, and ETags.
import { createHash } from "crypto";
import { getEdgeSettings } from "@/lib/platform/edge/store";
// SHIELD: collector protection — collector rules and per-device decoy values.
import { getProtection } from "@/lib/platform/collector/protection-store";
import { deviceCollectorRules } from "@/lib/platform/collector/protection";
import { canaryWire } from "@/lib/platform/collector/canary-tokens";
import { edgeWafPolicy, WAF_PACK_MODES_CAPABILITY } from "@/lib/platform/edge/waf-policy";
import { withResponseDecisions } from "@/lib/platform/response-rules/policy";
import { activeDecisions } from "@/lib/platform/response-rules/store";
import { edgeDecisionsAdvert } from "@/lib/platform/response-rules/delivery";
// SHIELD: security rules engine — the rule set merged over the WAF settings.
import { edgeWafWithRules } from "@/lib/security/rules/serve";
import { importQuietly } from "@/lib/security/rules/import";
import { hasEdgeRules } from "@/lib/security/rules/legacy";
// SHIELD: content capture — what Edge may capture (absent while off).
import { capturePolicyFor } from "@/lib/platform/capture/store";
import { edgeCapturePolicy } from "@/lib/platform/capture/edge-policy";
// SHIELD: identity-aware access — Edge's sign-in rules, providers and keys (absent without sign-in rules).
import { consoleLog } from "@/utils/log";
import { edgeAuthPolicy } from "@/lib/security/rules/edge-auth";
import { edgePolicySignatureHeaders, edgePolicySigningEnabled } from "@/lib/platform/edge/policy-signing";
// SHIELD: red team — the signing keys of running red team runs (absent when none), so Edge recognizes the org's own red team.
import { activeRunKeys } from "@/lib/red-team/store";
// SHIELD: Edge firewall — listeners and port rules for Edge's TCP/UDP firewall.
import { edgeFirewallFor, edgeSignInCaFor } from "@/lib/platform/edge/firewall-store";
// SHIELD: protection triangle — the key for Edge's context header and app verdicts.
import { edgeContextSection } from "@/lib/platform/edge/context-keys";
// SHIELD: Edge network firewall — security-group style rules for Edge's stateful firewall.
import { edgeNetworkFirewallFor } from "@/lib/platform/edge/network-firewall-store";
import { NETWORK_FIREWALL_LOG_CAPABILITY } from "@/lib/platform/edge/network-firewall";
// SHIELD: dynamic honeypots — the switch, mode and crumb secret for Edge.
import { edgeHoneypotsFor } from "@/lib/platform/edge/honeypots-store";
// SHIELD: crawler handling — categories, route content and the operators' published ranges.
import { edgeCrawlersFor } from "@/lib/platform/edge/crawlers-store";
import { edgeInstanceReads } from "@/lib/platform/edge/store";
import { CRAWLER_RULES_CAPABILITY } from "@/lib/security/rules/compile";

export const dynamic = "force-dynamic";

// GET /api/collector/device/policy — what this machine may collect. Called by
// the collector with its own token; the collector treats any failure as
// "collect nothing optional".
//
// SHIELD: the collector names the people signed in on the machine
// (`?users=a,b`). Each gets the organisation's policy lowered by their own
// narrowing (`people`); the top-level policy is the strictest of them, for
// what the machine cannot attribute to one person. A collector that names
// nobody gets the organisation's policy, and ingest still applies each
// person's level to what it sends.
//
// SHIELD: the browser extension reads the same route with its device token.
// Per-person narrowing only lowers collection levels; the AI enforcement
// settings (aiGuard, aiGuardKinds, aiTools, aiWarnOverride) are the
// organisation's, so narrowing can never loosen them. `aiHosts` names the AI
// sites each vendor in `aiTools` covers, and `version` identifies this policy
// on the guard events it produces.
//
// SHIELD: central policy — the enforcement settings come from the
// organisation's enforcement policy with this environment's overrides
// (getCollectorPolicy -> effectiveEnforcementPolicy). Every field keeps its
// name and meaning; proxyGuard / proxyGuardKinds (the AI proxy's actions) and
// agentGuardKinds (coding agents' per-kind actions) are added.
//
// SHIELD: data retention — `dataRetention` is what the environment stores
// (lib/platform/retention/model.ts); `contentCapture` is lowered to it.
//
// SHIELD: custom AI hosts — the organisation's own AI sites join `aiHosts`
// as one `custom-…` vendor each, with their action in `aiTools`, and the
// ones not blocked are listed in `customAiHosts` for prompt protection and
// upload checks. `fileUploadScan` and `fileUploadUninspectable` say what the
// extension does with uploaded files.
//
// SHIELD: approved models — `approvedModels` carries the environment's
// approved list when the central policy warns or blocks outside it. A list
// that cannot be read is left out, which clients read as "check nothing",
// as for sequence policies.
//
// SHIELD: company AI accounts only — with `personalAiAccounts` warn or block,
// `companyAccounts` carries the organisation's approved AI organisations,
// workspaces, teams and email domains, the personal and organisation plan
// tiers, and (block only) the IDs for vendors' tenant restriction headers.
// Settings that cannot be read leave it out, and clients do nothing.
//
// SHIELD: AI catalog — `aiCatalog` is what collectors match AI by: provider
// and AI-product hosts, AI desktop apps, AI websites, this environment's
// approved additions and its own cloud AI endpoints (device-catalog.ts).
// Collectors send the version they hold (`?catalog=`) and get the version
// alone when it is unchanged. It stays out of `version`, which identifies the
// enforcement policy on guard events. When this environment's additions or
// endpoints cannot be read it is left out, so machines keep what they have
// rather than lose an endpoint for a pass.
//
// SHIELD: policy targeting — the enforcement settings are those of the
// people on the device when the organisation targets any of them (a
// directory group, or the person): a browser is the profile e-mail it
// enrolled with, recorded by the server, never a name in the request; a
// machine is the accounts it names in `?users=`, else the account it enrolled
// as. The AI proxy serves many people and keeps the environment's policy.
// A failure to read targets fails the request, as any other policy read
// does: clients keep the policy they last had.
//
// SHIELD: collector protection — `collectorRules` are the environment's
// enabled collector rules (sdk/rasp/README.md "Collector contexts"), part of
// `version`. A machine also gets `canaryTokens`: the decoy settings with
// values derived for this device from the guard fingerprint key, outside
// `version` (they differ per device). Settings that cannot be read fail the
// request; with decoys on but no key, `canaryTokens` is left out and the
// machine leaves what it planted as it is.

/** SHIELD: policy targeting — whose policy this device enforces (see above). */
function targetNamesOf(collector: { kind: string; username: string }, url: string): string[] {
	// SHIELD: a Shield360 Edge instance, like the AI proxy, serves many people.
	if (collector.kind === "proxy" || collector.kind === "edge") return [];
	if (collector.kind === "browser") return collector.username ? [collector.username] : [];
	const named = namedUsers(url);
	return named.length ? named : collector.username ? [collector.username] : [];
}

async function GETHandler(request: Request) {
	const collector = await authenticateCollector(
		request.headers.get(COLLECTOR_TOKEN_HEADER)
	);
	if (!collector) {
		return Response.json({ err: getMessage().COLLECTOR_TOKEN_REJECTED }, { status: 401 });
	}
	const [err, effective] = await asaw(effectivePolicyFor(collector.databaseConfigId, namedUsers(request.url)));
	if (err || !effective) {
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
	const names = targetNamesOf(collector, request.url);
	const [targetErr, targeted] = await asaw(targetedSettingsFor(collector.databaseConfigId, names));
	if (targetErr) {
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
	// SHIELD: data policies — per-entity sensitive data compliance from cost
	// guardrails. A matching policy can only make things stricter (strictestSettings).
	// Unreadable or missing table is not fatal: the device gets its standard enforcement.
	const [, dpSettings] = await asaw(dataPolicySettingsFor(collector.databaseConfigId, names));
	if (targeted || dpSettings) {
		let settings = targeted;
		if (dpSettings) {
			if (!settings) {
				const [baseErr, base] = await asaw(effectiveEnforcementPolicy(collector.databaseConfigId));
				if (baseErr || !base) return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
				settings = base.settings;
			}
			settings = strictestSettings([settings, dpSettings]);
		}
		effective.policy = withEnforcement(effective.policy, enforcementView(settings!));
	}
	const [protectionErr, protection] = await asaw(getProtection(collector.databaseConfigId));
	if (protectionErr || !protection) {
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
	// The fingerprint key rides with the policy: hooks fingerprint what they
	// find with it. Without it they still work, just without fingerprints.
	// A key that cannot be read or made must not cost the machine its policy.
	const [, guardFingerprintKey] = await asaw(
		Promise.resolve().then(() => getGuardFingerprintKey(collector.databaseConfigId))
	);
	// SHIELD: the sequence policies hooks enforce. A store that cannot be read
	// leaves them out, which the machine reads as "none" — never the policy.
	const [, sequencePolicies] = await asaw(devicePolicyPayload(collector.databaseConfigId));
	const [, approvedList] = await asaw(Promise.resolve().then(() => getApprovedModelsPolicy(collector.databaseConfigId)));
	// SHIELD: data retention — what this environment stores, so clients send no
	// more than that. contentCapture above is already lowered to it for clients
	// that predate this field; ingest enforces it whatever a client sends.
	const { settings: dataRetention } = await contentPolicyFor(collector.databaseConfigId);
	// SHIELD: AI account identity — with "Capture AI account emails" off, the
	// collector sends no email or login, only its domain and a keyed hash.
	// Unreadable reads as off.
	const [, aiAccountEmails] = await asaw(accountEmailsAllowed(collector.databaseConfigId));
	const [, companyAccounts] = await asaw(companyAccountsFor(collector.databaseConfigId, effective.policy.personalAiAccounts));
	const sites = deviceAiHosts(AI_WEB_HOSTS, effective.policy.aiTools || {}, effective.policy.customAiHosts || []);
	const [additionsErr, additions] = await asaw(catalogOverrides(collector.databaseConfigId));
	const [endpointsErr, endpoints] = await asaw(getAiEndpoints(collector.databaseConfigId));
	const aiCatalog =
		additionsErr || endpointsErr || !additions || !endpoints
			? undefined
			: deviceCatalogAnswer(buildDeviceAiCatalog({ additions, endpoints }), heldCatalogVersion(request.url));
	const view = {
		...effective.policy,
		aiTools: sites.aiTools,
		customAiHosts: sites.customAiHosts,
		dataRetention,
		people: effective.people,
		sequencePolicies: sequencePolicies || undefined,
		approvedModels: approvedList ? approvedModelsEnforcement(approvedList, effective.policy.approvedModelsMode) : undefined,
		aiHosts: sites.aiHosts,
		aiAccountEmails: aiAccountEmails === true,
		companyAccounts: companyAccounts || undefined,
		// SHIELD: Shield Protect — a fail-closed guard is managed enforcement on the machine: local overrides
		// may raise a level, never lower one, and a policy the collector has not refreshed within the
		// freshness window fails closed (cli/internal/coding/guard: Managed, MaxAgeHours). Part of the
		// version: a change here is a change the machine must fetch.
		guardManaged: effective.policy.guardFailClosed === true,
		guardMaxAgeHours: effective.policy.guardFailClosed === true ? GUARD_POLICY_MAX_AGE_HOURS : 0,
		// SHIELD: collector protection — the rules hooks and the AI proxy judge.
		collectorRules: deviceCollectorRules(protection.rules),
	};
	// SHIELD: collector protection — decoys are planted by a machine's collector only.
	let canaryTokens: unknown;
	if (collector.kind === "machine") {
		if (!protection.canary.enabled) canaryTokens = { enabled: false };
		else if (guardFingerprintKey) canaryTokens = canaryWire(protection.canary, guardFingerprintKey, collector.id);
	}
	// SHIELD: Shield360 Edge — an Edge instance also gets the environment's
	// per-key budget (WAF & RASP → Edge instances). Settings that cannot be
	// read fail the request, as targets do, so the instance keeps the policy
	// and budget it last had: an answer without the budget would lift it.
	let edgeBudget: unknown;
	let edgeWaf: unknown;
	let edgeCapture: unknown;
	let edgeDecisions: unknown;
	let edgeAuth: unknown;
	let edgeRedTeam: unknown;
	let edgeFirewall: unknown;
	let edgeSignInCa: unknown;
	let edgeContext: unknown;
	let edgeNetworkFirewall: unknown;
	let edgeHoneypots: unknown;
	let edgeCrawlers: unknown;
	if (collector.kind === "edge") {
		const [edgeErr, readSettings] = await asaw(getEdgeSettings(collector.databaseConfigId));
		if (edgeErr || !readSettings) {
			return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
		}
		// SHIELD: security rules engine — the WAF settings' old lists move into the rule set the first time they are served.
		const edgeSettings = hasEdgeRules(readSettings.waf) && (await importQuietly(collector.databaseConfigId))?.imported ? await getEdgeSettings(collector.databaseConfigId).catch(() => readSettings) : readSettings;
		edgeBudget = edgeSettings.budget;
		// SHIELD: the console's WAF settings (cli/internal/edge/platform_waf.go).
		// SHIELD: response rules — active challenges and blocks join the lists as
		// they are served. Unreadable fails the request like the settings, so the
		// instance keeps the lists it last had rather than lifting a block.
		const [responseErr, decisions] = await asaw(activeDecisions(collector.databaseConfigId));
		if (responseErr || !decisions) {
			return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
		}
		// SHIELD: security rules engine — compiled rules join as served; unreadable fails like the settings.
		const [rulesErr, withRules] = await asaw(edgeWafWithRules(collector.databaseConfigId, withResponseDecisions(edgeSettings.waf, decisions)));
		if (rulesErr || !withRules) {
			return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
		}
		// SHIELD: virtual patching — pack modes only for an instance that reported it reads them (monitor packs are left out otherwise).
		const packModes = await Promise.resolve().then(() => edgeInstanceReads(collector.id, WAF_PACK_MODES_CAPABILITY)).catch(() => false);
		const waf = edgeWafPolicy(withRules, { packModes });
		edgeWaf = waf;
		// SHIELD: fast delivery — the version of these access lists and how often
		// Edge may check it (GET /api/edge/decisions, response-rules/delivery.ts).
		// Edge versions that predate it ignore the field and keep the slow refresh.
		edgeDecisions = edgeDecisionsAdvert(waf);
		// SHIELD: content capture — never throws; an unreadable setting captures nothing.
		edgeCapture = edgeCapturePolicy((await capturePolicyFor(collector.databaseConfigId)).settings);
		// SHIELD: identity-aware access — unreadable fails the request like the rules, so Edge keeps the
		// sign-in rules it last had rather than open an app (cli/internal/edge/auth.go).
		const [authErr, auth] = await asaw(edgeAuthPolicy(collector.databaseConfigId, edgeSettings.waf));
		if (authErr) {
			return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
		}
		edgeAuth = auth;
		// SHIELD: red team — unreadable leaves it out: red team traffic is then treated as anyone's.
		edgeRedTeam = await activeRunKeys(collector.databaseConfigId).catch(() => undefined);
		// SHIELD: Edge firewall — unreadable fails the request, so Edge keeps the firewall rules it last had (cli/internal/edge/l4).
		const [firewallErr, firewall] = await asaw(edgeFirewallFor(collector.databaseConfigId));
		if (firewallErr) {
			return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
		}
		edgeFirewall = firewall;
		// SHIELD: L4 sign-in — CA rotation and revocations; unreadable fails the request, so no revocation is dropped.
		const [signInErr, signInCa] = await asaw(edgeSignInCaFor(collector.databaseConfigId));
		if (signInErr) {
			return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
		}
		edgeSignInCa = signInCa;
		// SHIELD: protection triangle — without a readable key Edge sends no context and the app acts alone.
		edgeContext = await edgeContextSection(collector.databaseConfigId).catch(() => undefined);
		// SHIELD: Edge network firewall — unreadable fails the request, so Edge keeps the rules it last had (cli/internal/edge/netfw).
		// SHIELD: Edge firewall rules — built from the rule set for this instance (a rule may name the instances it is for).
		// SHIELD: Edge firewall log rules — only for an instance that reported it reads them (older Edges refuse the section for them).
		const nfLog = await Promise.resolve().then(() => edgeInstanceReads(collector.id, NETWORK_FIREWALL_LOG_CAPABILITY)).catch(() => false);
		const [netErr, netFirewall] = await asaw(edgeNetworkFirewallFor(collector.databaseConfigId, collector.id, nfLog));
		if (netErr) {
			return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
		}
		edgeNetworkFirewall = netFirewall;
		// SHIELD: dynamic honeypots — unreadable fails the request, so Edge keeps what it had.
		// SHIELD: honeypot controls — schema 2 only for an instance that reported it reads it.
		const hpV2 = await Promise.resolve().then(() => edgeInstanceReads(collector.id, "honeypots.v2")).catch(() => false);
		const [hpErr, honeypots] = await asaw(edgeHoneypotsFor(collector.databaseConfigId, hpV2));
		if (hpErr) {
			return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
		}
		edgeHoneypots = honeypots;
		// SHIELD: crawler handling — unreadable fails the request, so Edge keeps what it had.
		// SHIELD: crawler rules — the rules engine's crawler rules only for an instance that reported it reads them.
		const crawlerRules = await Promise.resolve().then(() => edgeInstanceReads(collector.id, CRAWLER_RULES_CAPABILITY)).catch(() => false);
		const [crawlErr, crawlers] = await asaw(edgeCrawlersFor(collector.databaseConfigId, crawlerRules));
		if (crawlErr) {
			return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
		}
		edgeCrawlers = crawlers;
	}
	const body = {
		...view,
		guardFingerprintKey: guardFingerprintKey || undefined,
		// Hashed without the fingerprint key: a version is not a secret.
		version: devicePolicyVersion(view),
		aiCatalog,
		edgeBudget,
		edgeWaf,
		edgeCapture,
		edgeDecisions,
		edgeAuth,
		edgeRedTeam,
		edgeFirewall,
		edgeSignInCa,
		edgeNetworkFirewall,
		edgeHoneypots,
		edgeCrawlers,
		edgeContext,
		canaryTokens,
	};
	// SHIELD: an ETag over the whole answer, so a client polling with
	// If-None-Match (Shield360 Edge) gets 304 while nothing changed.
	const text = JSON.stringify(body);
	const etag = `"${createHash("sha256").update(text).digest("hex").slice(0, 32)}"`;
	const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
	const held = request.headers.get("if-none-match");
	if (held && held.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
		return new Response(null, { status: 304, headers });
	}
	// SHIELD: security — an Edge instance gets the answer signed: the SHA-256
	// of these exact bytes, for this instance (lib/platform/edge/policy-signing.ts).
	if (collector.kind === "edge" && edgePolicySigningEnabled()) {
		const { getAttestationKey } = await import("@/lib/platform/ai-code/attestation");
		const [keyErr, key] = await asaw(getAttestationKey(collector.databaseConfigId));
		if (!keyErr && key) {
			return new Response(text, { headers: { ...headers, "Content-Type": "application/json", ...edgePolicySignatureHeaders(text, collector.id, key) } });
		}
		consoleLog("Edge policy signing unavailable; answering unsigned");
	}
	return Response.json(body, { headers });
}

export const GET = withExtensionCors(GETHandler);

export function OPTIONS(request: Request) {
	return extensionPreflight(request);
}
