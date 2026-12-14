"use client";

import { Suspense, useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ListOrdered } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import SecurityRules from "@/components/(playground)/security/rules/security-rules";
// SHIELD: one rules engine — the layers' defaults (Edge WAF, RASP, automatic responses, Defend, network, host).
import ProtectionSettings from "@/components/(playground)/security/rules/protection-settings";
import FeatureAccess from "@/components/rbac/feature-access";
import { useModuleAccess } from "@/features/module-access";
import getMessage from "@/constants/messages";
import { appNameOf } from "@/lib/security/app-identity";
import { ruleDraftAction } from "@/lib/security/rasp/rule-builder";
import { FOLDED_RULES_TABS, layerFilterOf, RULES_PAGE_TABS, rulesHubRedirect, rulesPageTabOf, settingsSectionOf, threatIntelFeedOf, threatIntelSectionOf, triggerFilterOf, type FoldedRulesTabId, type RulesPageTab } from "@/lib/security/rules/view";
// SHIELD: security consolidation — Detection rules, AI usage policy and OpenShell, folded in as tabs.
import FoldedRulesTab from "@/components/(playground)/security/rules/folded-tabs";
// SHIELD: AI Defense — ?draftRule= opens a suggested rule as a draft.
import { decodeDraftRule, DRAFT_RULE_PARAM } from "@/lib/security/waf-tuning/draft";
// SHIELD: Edge WAF sub-tabs — ?wafTab=.
import { WAF_TAB_PARAM, wafSettingsTabOf } from "@/lib/security/rules/waf-tabs";
// SHIELD: Protection settings sub-tabs — ?raspTab=, ?honeypotsTab=, ?layersTab=, and the leave prompt.
import { ALL_SECTION_TAB_PARAMS, defaultSectionTab, SECTION_TAB_PARAMS, sectionTabOf, type SectionTabs } from "@/lib/security/rules/settings-tabs";
import { UnsavedChangesProvider, useConfirmLeave } from "@/components/(playground)/security/rules/unsaved-changes";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: one rules engine — Security → Rules, the one place for rules:
//
//   Rules (?tab= absent)   every rule in one table, each acting every time or
//                          when something happens N times within a window
//                          (?trigger=every_time|threshold filters; ?rule=
//                          opens one; ?app= narrows to an app; ?draftExpr= and
//                          ?draftAction= open a draft RASP rule; ?draftRule= a
//                          suggested one; SHIELD: ?layer= starts the layer
//                          filter, ?layer=edge_firewall every Edge firewall rule)
//   Protection settings    the defaults rules override, per layer
//   (?tab=settings)        (?section=waf|rasp|edge_firewall|honeypots|responses|layers; ?app=,
//                          ?ruleRoute=, ?ruleAttack=, ?ruleAction= as the old
//                          RASP page took them; SHIELD: ?wafTab= picks the Edge
//                          WAF section's tab, absent: Overview; ?raspTab=,
//                          ?honeypotsTab=, ?layersTab= the other tabbed
//                          sections', absent: their default)
//   SHIELD: one Security command center — the AI Defense tab (?tab=defense) is now
//   the Security command center's AI containment tab; the address redirects there.
//   SHIELD: security consolidation — the pages folded in, each behind its old gate:
//   Detection rules        (?tab=detection; was /rule-engine)
//   AI usage policy        (?tab=policy; was /compliance/policies, #section kept)
//   OpenShell              (?tab=openshell; was /compliance/openshell)
//   SHIELD: threat intel in Rules —
//   Threat intel           (?tab=threat_intel; was /security/threat-intel; ?section=matches|feeds|indicators, ?feed=)
//
// The old Automatic responses tab (?tab=responses) and the WAF and RASP
// "Rules & setup" pages lead here. Each part reads its own routes, which
// authorize as before; this only shows and edits.
function RulesBody() {
	const m = getMessage();
	const params = useSearchParams();
	const router = useRouter();
	const pathname = usePathname() || "/security/rules";
	const search = params?.toString() ?? "";
	const moved = rulesHubRedirect(search);
	useEffect(() => {
		if (moved) router.replace(moved, { scroll: false });
	}, [moved, router]);
	// SHIELD: one rules engine — the free app-protection tool (no Security module) opens only the Edge WAF and RASP
	// settings here, as it opened their old pages; the rules and the rest need Security (their routes say so too).
	const narrowed = useModuleAccess().lockedModuleForApi("/api/security/rules", "GET") !== null;
	const tab = narrowed ? "settings" : rulesPageTabOf(params?.get("tab"));
	const app = appNameOf(params?.get("app")) || null;
	// A RASP detection's "create a rule" link starts a draft expression rule (nothing is saved until the person saves).
	const expression = params?.get("draftExpr")?.slice(0, 2048) ?? "";
	const action = params?.get("draftAction") === "block" ? "block" : "monitor";
	const suggested = decodeDraftRule(params?.get(DRAFT_RULE_PARAM));
	// SHIELD: Protection settings sub-tabs — two changes in one click (an app, then its tab) build on each other, not on the stale address.
	const pending = useRef<string | null>(null);
	useEffect(() => {
		pending.current = null;
	}, [search]);
	const replaceQuery = (change: (q: URLSearchParams) => void) => {
		const q = new URLSearchParams(pending.current ?? search);
		change(q);
		const rest = q.toString();
		pending.current = rest;
		router.replace(rest ? `${pathname}?${rest}` : pathname, { scroll: false });
	};
	// SHIELD: Protection settings sub-tabs — leaving Protection settings with unsaved edits asks first.
	const confirmLeave = useConfirmLeave();
	const open = (t: RulesPageTab) => {
		if (t !== tab && !confirmLeave()) return;
		replaceQuery((q) => {
			if (t === "rules") q.delete("tab");
			else q.set("tab", t);
			q.delete("section");
			q.delete("feed");
			for (const k of ALL_SECTION_TAB_PARAMS) q.delete(k);
		});
	};
	// The RASP tab a link opens without ?raspTab= depends on its app and rule draft (settings-tabs.ts).
	const raspContext = (q: URLSearchParams) => ({ app: appNameOf(q.get("app")) || null, draft: !!(q.get("ruleRoute") || q.get("ruleAttack")) });
	const sectionTabs: Partial<SectionTabs> = {
		rasp: sectionTabOf("rasp", params?.get(SECTION_TAB_PARAMS.rasp), raspContext(new URLSearchParams(search))),
		honeypots: sectionTabOf("honeypots", params?.get(SECTION_TAB_PARAMS.honeypots)),
		layers: sectionTabOf("layers", params?.get(SECTION_TAB_PARAMS.layers)),
	};
	if (moved) return null;
	return (
		<div className="flex flex-col gap-4">
			<div role="tablist" aria-label={m.SR_PAGE_TABS_LABEL} className="flex max-w-full flex-wrap gap-1 self-start rounded-lg bg-bg-secondary p-1">
				{RULES_PAGE_TABS.filter((t) => !narrowed || t === "settings").map((t) => (
					<button key={t} role="tab" aria-selected={tab === t} onClick={() => open(t)} className={`rounded-md px-3 py-1.5 text-sm font-medium ${tab === t ? "bg-bg-primary text-text-primary shadow-xs" : "text-tertiary hover:text-text-secondary"}`}>
						{m.SR_HUB_TAB_LABELS[t]}
					</button>
				))}
			</div>
			{FOLDED_RULES_TABS.includes(tab) ? (
				// SHIELD: threat intel in Rules — ?section= scrolls to a part of the Threat intel tab, ?feed= marks one feed.
				<FoldedRulesTab tab={tab as FoldedRulesTabId} threatIntel={{ section: threatIntelSectionOf(params?.get("section")), feed: threatIntelFeedOf(params?.get("feed")) }} />
			) : (
				// The rules engine's own tabs need collector.read, as the page did; the folded tabs keep their own pages' gates.
				<FeatureAccess access="collector.read" requireProject>
					{tab === "settings" ? (
						<ProtectionSettings
							narrowed={narrowed}
							section={settingsSectionOf(params?.get("section"))}
							app={app}
							ruleDraft={{ route: params?.get("ruleRoute") ?? undefined, attack: params?.get("ruleAttack") ?? undefined, action: ruleDraftAction(params?.get("ruleAction")) }}
							onSelectSection={(next) =>
								replaceQuery((q) => {
									q.set("section", next);
									for (const k of ALL_SECTION_TAB_PARAMS) q.delete(k);
								})
							}
							sectionTabs={sectionTabs}
							onSelectSectionTab={(s, next) =>
								replaceQuery((q) => {
									// The section's default tab is the address without its parameter.
									if (next === defaultSectionTab(s, raspContext(q))) q.delete(SECTION_TAB_PARAMS[s]);
									else q.set(SECTION_TAB_PARAMS[s], next);
								})
							}
							wafTab={wafSettingsTabOf(params?.get(WAF_TAB_PARAM))}
							onSelectWafTab={(next) =>
								replaceQuery((q) => {
									if (next === "overview") q.delete(WAF_TAB_PARAM);
									else q.set(WAF_TAB_PARAM, next);
								})
							}
							onSelectApp={(next) =>
								replaceQuery((q) => {
									if (next) q.set("app", next);
									else q.delete("app");
									for (const k of ["ruleRoute", "ruleAttack", "ruleAction"]) q.delete(k);
								})
							}
						/>
					) : (
						<SecurityRules
							initialApp={app}
							initialDraft={expression ? { expression, action } : null}
							initialRule={suggested}
							trigger={triggerFilterOf(params?.get("trigger"))}
							openRuleId={params?.get("rule")?.slice(0, 64) ?? null}
							initialLayer={layerFilterOf(params?.get("layer"))}
							onTrigger={(t) =>
								replaceQuery((q) => {
									if (t === "all") q.delete("trigger");
									else q.set("trigger", t);
								})
							}
						/>
					)}
				</FeatureAccess>
			)}
		</div>
	);
}

export default function SecurityRulesPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.WORKSPACE_SECTION_APP_SECURITY} title={m.SR_PAGE_TITLE} description={m.SR_HUB_DESCRIPTION} icon={<ListOrdered className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
				<Suspense fallback={null}>
					{/* SHIELD: Protection settings sub-tabs — one unsaved-changes registry for the page (Protection settings shares it). */}
					<UnsavedChangesProvider>
						<RulesBody />
					</UnsavedChangesProvider>
				</Suspense>
			</section>
		</div>
	);
}
