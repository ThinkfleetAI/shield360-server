"use client";

// SHIELD: one rules engine — Security → Rules → Protection settings: what each
// layer does by default, before any rule. Rules override these (an exception
// above a block, a block where the WAF only monitors), so every section says
// so. The sections are the old WAF and RASP "Rules & setup" pages and the
// automatic-response settings, moved here whole (their components are reused
// as they were), and the layer settings the Rules page already had (Defend,
// Edge WAF and RASP defaults, network). Each reads and saves through its own
// routes, which authorize and validate; this only lays them out.
//
// SHIELD: Edge firewall rules — Edge firewall (Edge's listeners, the IP sets
// Edge firewall rules name, what each instance's firewall reports) and
// Honeypots (#1113's section), moved from the Edge screen; the firewall rules themselves are
// rows of the Rules table.
//
// SHIELD: Edge WAF sub-tabs — the Edge WAF section is tabbed (?wafTab=,
// lib/security/rules/waf-tabs.ts): Overview holds the setup steps, the route
// summary and the AI app prompt checks; the other tabs are one settings form.
//
// SHIELD: Protection settings sub-tabs — RASP (?raspTab=), Honeypots
// (?honeypotsTab=) and "Defend, defaults and network" (?layersTab=) are tabbed
// too (lib/security/rules/settings-tabs.ts). A section's tabs stay mounted, so
// switching them keeps every edit; one sticky bar per section saves (each form
// its own request, as before) or discards, and leaving a section, or switching
// the RASP app, with unsaved edits asks first (unsaved-changes.tsx).
// Automatic responses stays one page: three short parts read better together.

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/base/buttons/button";
import EdgeWafSettingsCard from "@/components/(playground)/collector/edge-waf-settings";
import ResponseRules from "@/components/(playground)/response-rules/response-rules";
import AiAppChecks from "@/components/(playground)/waf-rasp/ai-app-checks";
import RaspTab from "@/components/(playground)/waf-rasp/rasp-tab";
import { RaspSetupChecklist, WafSetupChecklist } from "@/components/(playground)/waf-rasp/setup-checklist";
import { useProtection } from "@/components/(playground)/waf-rasp/use-protection";
import WafStatus from "@/components/(playground)/waf-rasp/waf-status";
import getMessage from "@/constants/messages";
import type { RuleDraftRequest } from "@/lib/security/rasp/rule-builder";
import { SETTINGS_GROUPS, SETTINGS_SECTIONS, settingsSectionId, type RulesView, type SettingsSection } from "@/lib/security/rules/view";
import { WAF_SETTINGS_ANCHOR } from "@/lib/security/waf-rasp-links";
import type { WafSettingsTab } from "@/lib/security/rules/waf-tabs";
import DefendPanel from "./defend-panel";
import OurNetworks from "./our-networks";
import CrawlerSettingsCard from "@/components/(playground)/security/crawlers/crawler-settings";
import EdgeFirewallSettings from "@/components/(playground)/collector/edge-firewall-settings";
import EdgeIpSets from "./edge-ip-sets";
import HoneypotControlsCard from "./honeypot-controls";
import EdgeHoneypots from "@/components/(playground)/collector/edge-honeypots";
import { api } from "./rule-text";
import RulesSettings from "./rules-settings";
import { RASP_APP_FORM } from "@/components/(playground)/agents/runtime-protection";
import {
	defaultSectionTab,
	HONEYPOT_SETTINGS_TABS,
	LAYERS_SETTINGS_TABS,
	type SectionTabs,
	type TabbedSection,
} from "@/lib/security/rules/settings-tabs";
import { SettingsSubTabs, UnsavedChangesBar, UnsavedChangesProvider, useConfirmLeave, useUnsavedForm } from "./unsaved-changes";

const SECTION = "flex scroll-mt-4 flex-col gap-4";

/** A section's name; the Crawlers section's lives with its other strings. */
function sectionLabel(s: SettingsSection): string {
	const m = getMessage();
	return s === "crawlers" ? m.CRAWL_SETTINGS_TITLE : s === "honeypots" ? m.HPC_TITLE : s === "networks" ? m.OURNET_SECTION : m.SR_SETTINGS_SECTION_LABELS[s];
}
const HEAD = "flex flex-col gap-1 border-b border-border-secondary pb-2";

type Props = {
	/** SHIELD: the free app-protection tool: only the Edge WAF and RASP sections (the rest needs Security). */
	narrowed?: boolean;
	section: SettingsSection | null;
	app: string | null;
	ruleDraft: RuleDraftRequest;
	onSelectApp: (app: string) => void;
	/** SHIELD: settings sub-menu — opens another section (the page keeps it in ?section=). */
	onSelectSection?: (section: SettingsSection) => void;
	/** SHIELD: Edge WAF sub-tabs — the Edge WAF section's tab (the page keeps it in ?wafTab=). */
	wafTab?: WafSettingsTab;
	onSelectWafTab?: (tab: WafSettingsTab) => void;
	/** SHIELD: Protection settings sub-tabs — the other tabbed sections' tabs (the page keeps them in ?<section>Tab=). Absent: kept here. */
	sectionTabs?: Partial<SectionTabs>;
	onSelectSectionTab?: <S extends TabbedSection>(section: S, tab: SectionTabs[S]) => void;
};

/** SHIELD: Protection settings sub-tabs — every section shares one unsaved-changes registry (the page's, when it has one). */
export default function ProtectionSettings(props: Props) {
	return (
		<UnsavedChangesProvider>
			<ProtectionSettingsBody {...props} />
		</UnsavedChangesProvider>
	);
}

function ProtectionSettingsBody({ narrowed = false, section, app, ruleDraft, onSelectApp, onSelectSection, wafTab = "overview", onSelectWafTab, sectionTabs, onSelectSectionTab }: Props) {
	const m = getMessage();
	const { overview, protection, loading, failed, loadProtection, refresh, onRouteChanged, reloadKey } = useProtection();

	// The layer settings the Rules page had: read with the rule set (who may change them, the Edge and RASP defaults).
	const [view, setView] = useState<RulesView | null>(null);
	const [viewError, setViewError] = useState<string | null>(null);
	const loadView = useCallback(async () => {
		const res = await api<RulesView>("GET", "/api/security/rules");
		if (res.ok) {
			setView(res.data);
			setViewError(null);
		} else setViewError(res.err);
	}, []);
	useEffect(() => {
		if (!narrowed) void loadView();
	}, [loadView, narrowed]);
	const sections: readonly SettingsSection[] = narrowed ? SETTINGS_SECTIONS.filter((s) => s === "waf" || s === "rasp") : SETTINGS_SECTIONS;

	// SHIELD: settings sub-menu — one section at a time (?section=, Edge WAF when absent); a change brings the panel's top into view.
	const active: SettingsSection = section && sections.includes(section) ? section : sections[0];
	useEffect(() => {
		if (!section) return;
		const t = setTimeout(() => document.getElementById(settingsSectionId(section))?.scrollIntoView?.({ block: "nearest" }), 50);
		return () => clearTimeout(t);
	}, [section]);

	const canEdit = !!view?.canManage && !view.changeControl.frozen;
	// SHIELD: Edge firewall rules — IP sets need what Edge's settings need (collector manage), as before.
	const canEditEdge = !!(view?.canManageThreshold ?? view?.canManage) && !view?.changeControl.frozen;
	// SHIELD: Edge WAF sub-tabs — read-only when the rule set says Edge cannot be managed (the PUT checks collector.manage
	// itself; a change freeze does not cover it). Until the rule set is read (never, in the free tool) nothing is disabled, as before.
	const wafReadOnly = view !== null && !(view.canManageThreshold ?? view.canManage);
	// Unsaved firewall edits would be lost by the reload a route's Block button causes, so Block waits for a save or discard.
	const [wafDirty, setWafDirty] = useState(false);

	// SHIELD: Protection settings sub-tabs — the Edge WAF form keeps its own save bar; it only counts for the leave prompt
	// (and only while its section is open: the form is gone once another opens).
	useUnsavedForm("waf", { label: m.SR_UNSAVED_FORM_LABELS.waf, dirty: active === "waf" && wafDirty });
	const confirmLeave = useConfirmLeave();
	const selectSection = (next: SettingsSection) => {
		if (next !== active && !confirmLeave()) return;
		if (next !== active) setWafDirty(false);
		onSelectSection?.(next);
	};
	// Another app's settings replace the chosen app's form, so its unsaved edits would go.
	const selectApp = (next: string) => {
		if (next !== (app ?? "") && !confirmLeave([RASP_APP_FORM])) return;
		onSelectApp(next);
	};
	// The tabbed sections' tabs: the page's (?<section>Tab=) or, without one, kept here.
	const [ownTabs, setOwnTabs] = useState<SectionTabs>(() => ({
		rasp: defaultSectionTab("rasp", { app, draft: !!(ruleDraft.route || ruleDraft.attack) }),
		honeypots: defaultSectionTab("honeypots"),
		layers: defaultSectionTab("layers"),
	}));
	const tabOf = <S extends TabbedSection>(s: S): SectionTabs[S] => (sectionTabs?.[s] ?? ownTabs[s]) as SectionTabs[S];
	const selectTab = <S extends TabbedSection>(s: S, t: SectionTabs[S]) => (onSelectSectionTab ? onSelectSectionTab(s, t) : setOwnTabs((prev) => ({ ...prev, [s]: t })));

	const renderSection = (s: SettingsSection) => {
		switch (s) {
			case "waf":
				return (
				<section id={settingsSectionId("waf")} aria-labelledby="settings-waf-title" className={SECTION}>
					<div className={HEAD}>
						<h2 id="settings-waf-title" className="text-base font-semibold text-text-primary">
							{m.SR_SETTINGS_SECTION_LABELS.waf}
						</h2>
						<p className="text-sm text-tertiary">{m.SR_SETTINGS_WAF_HINT}</p>
					</div>
					<div id={WAF_SETTINGS_ANCHOR} className="scroll-mt-4">
						<EdgeWafSettingsCard
							reloadKey={reloadKey}
							onSaved={refresh}
							tab={wafTab}
							onSelectTab={onSelectWafTab}
							readOnlyNote={wafReadOnly ? m.EDGE_WAF_READ_ONLY : null}
							onDirtyChange={setWafDirty}
							overview={
								<>
									<WafSetupChecklist protection={protection} instances={overview.instances} />
									<WafStatus overview={overview} onChanged={onRouteChanged} blockLocked={wafDirty} />
									{/* SHIELD: AI app prompt checks — every route they run on, wherever they were set. */}
									<AiAppChecks overview={overview} />
								</>
							}
						/>
					</div>
				</section>
				);
			case "edge_firewall":
				return (
				<section id={settingsSectionId("edge_firewall")} aria-labelledby="settings-edge-firewall-title" className={SECTION}>
					<div className={HEAD}>
						<h2 id="settings-edge-firewall-title" className="text-base font-semibold text-text-primary">
							{m.SR_SETTINGS_SECTION_LABELS.edge_firewall}
						</h2>
						<p className="text-sm text-tertiary">{m.SR_SETTINGS_EDGE_FIREWALL_HINT}</p>
					</div>
					<EdgeIpSets canEdit={canEditEdge} />
					<EdgeFirewallSettings reloadKey={reloadKey} />
				</section>
				);
			case "crawlers":
				return (
				<section id={settingsSectionId("crawlers")} aria-labelledby="settings-crawlers-title" className={SECTION}>
					<div className={HEAD}>
						<h2 id="settings-crawlers-title" className="text-base font-semibold text-text-primary">
							{m.CRAWL_SETTINGS_TITLE}
						</h2>
						<p className="text-sm text-tertiary">{m.CRAWL_SETTINGS_HINT}</p>
					</div>
					<CrawlerSettingsCard canEdit={canEdit} />
				</section>
				);
			case "honeypots":
				return (
				<section id={settingsSectionId("honeypots")} aria-labelledby="settings-honeypots-title" className={SECTION}>
					<div className={HEAD}>
						<h2 id="settings-honeypots-title" className="text-base font-semibold text-text-primary">
							{m.HPC_TITLE}
						</h2>
						<p className="text-sm text-tertiary">{m.HPC_HINT}</p>
					</div>
					{/* SHIELD: Protection settings sub-tabs — Activity (the Edge report, the test run), Traps, Settings. */}
					<SettingsSubTabs
						label={m.SR_HONEYPOTS_TABS_LABEL}
						tabs={HONEYPOT_SETTINGS_TABS}
						labels={m.SR_HONEYPOTS_TAB_LABELS}
						active={tabOf("honeypots")}
						onSelect={(t) => selectTab("honeypots", t)}
					/>
					<div role="tabpanel" aria-label={m.SR_HONEYPOTS_TAB_LABELS[tabOf("honeypots")]} className="flex flex-col gap-4">
						<div hidden={tabOf("honeypots") !== "activity"}>
							<EdgeHoneypots reloadKey="settings" />
						</div>
						<HoneypotControlsCard canEdit={canEdit} tab={tabOf("honeypots")} />
					</div>
				</section>
				);
			case "rasp":
				return (
				<section id={settingsSectionId("rasp")} aria-labelledby="settings-rasp-title" className={SECTION}>
					<div className={HEAD}>
						<h2 id="settings-rasp-title" className="text-base font-semibold text-text-primary">
							{m.SR_SETTINGS_SECTION_LABELS.rasp}
						</h2>
						<p className="text-sm text-tertiary">{m.SR_SETTINGS_RASP_HINT}</p>
					</div>
					{/* SHIELD: Protection settings sub-tabs — Overview (setup, status, app picker), App settings, Defaults, Custom rules. */}
					<RaspTab
						overview={protection}
						loading={loading}
						failed={failed}
						retry={loadProtection}
						app={app ?? ""}
						ruleDraft={ruleDraft}
						onSelectApp={selectApp}
						onChanged={refresh}
						tab={tabOf("rasp")}
						onSelectTab={(t) => selectTab("rasp", t)}
						setup={<RaspSetupChecklist protection={protection} />}
					/>
				</section>
				);
			case "responses":
				return (
				<section id={settingsSectionId("responses")} aria-labelledby="settings-responses-title" className={SECTION}>
					<div className={HEAD}>
						<h2 id="settings-responses-title" className="text-base font-semibold text-text-primary">
							{m.SR_SETTINGS_SECTION_LABELS.responses}
						</h2>
						<p className="text-sm text-tertiary">{m.SR_SETTINGS_RESPONSES_HINT}</p>
					</div>
					<ResponseRules sections={["safety", "allow", "ai"]} />
				</section>
				);
			case "layers":
				return (
				<section id={settingsSectionId("layers")} aria-labelledby="settings-layers-title" className={SECTION}>
					<div className={HEAD}>
						<h2 id="settings-layers-title" className="text-base font-semibold text-text-primary">
							{m.SR_SETTINGS_SECTION_LABELS.layers}
						</h2>
						<p className="text-sm text-tertiary">{m.SR_SETTINGS_LAYERS_HINT}</p>
					</div>
					{/* SHIELD: Protection settings sub-tabs — one tab per form: Defend, Edge WAF defaults, RASP defaults, and Network (read only). */}
					<SettingsSubTabs label={m.SR_LAYERS_TABS_LABEL} tabs={LAYERS_SETTINGS_TABS} labels={m.SR_LAYERS_TAB_LABELS} active={tabOf("layers")} onSelect={(t) => selectTab("layers", t)} />
					<div role="tabpanel" aria-label={m.SR_LAYERS_TAB_LABELS[tabOf("layers")]} className="flex flex-col gap-4">
						{viewError && !view ? (
							<div role="alert" className="flex flex-col items-start gap-3 rounded-xl p-4 ring-1 ring-border-secondary">
								<p className="text-sm text-error-primary">{viewError}</p>
								<Button size="sm" color="secondary" onPress={() => void loadView()}>
									{m.SR_RETRY}
								</Button>
							</div>
						) : !view ? (
							<p role="status" className="text-sm text-tertiary">
								{m.SR_LOADING}
							</p>
						) : (
							<>
								{!view.canManage ? <p className="text-sm text-tertiary">{m.SR_READ_ONLY}</p> : null}
								{view.changeControl.frozen ? <p className="rounded-lg bg-warning-secondary px-3 py-2 text-sm text-warning-primary">{m.SR_FROZEN}</p> : null}
								<div hidden={tabOf("layers") !== "defend"}>
									<DefendPanel canEdit={canEdit} />
								</div>
								<div hidden={tabOf("layers") === "defend"}>
									<RulesSettings view={view} app={app} canEdit={canEdit} onSaved={() => void loadView()} part={tabOf("layers") === "defend" ? "waf" : (tabOf("layers") as "waf" | "rasp" | "network")} />
								</div>
							</>
						)}
					</div>
				</section>
				);
			case "networks":
				return (
				<section id={settingsSectionId("networks")} aria-labelledby="settings-networks-title" className={SECTION}>
					<div className={HEAD}>
						<h2 id="settings-networks-title" className="text-base font-semibold text-text-primary">
							{m.OURNET_SECTION}
						</h2>
						<p className="text-sm text-tertiary">{m.OURNET_SECTION_HINT}</p>
					</div>
					<OurNetworks />
				</section>
				);
		}
	};

	return (
		<div className="flex flex-col gap-4">
			<p role="note" className="rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-secondary ring-1 ring-border-secondary">
				{m.SR_SETTINGS_DEFAULTS_NOTE}
			</p>
			<div className="flex flex-col gap-6 lg:flex-row lg:items-start">
				{/* SHIELD: settings sub-menu — grouped by layer; a row of chips on narrow screens, a side menu on wide ones. */}
				<nav aria-label={m.SR_SETTINGS_SECTIONS_LABEL} className="flex gap-4 overflow-x-auto pb-1 lg:sticky lg:top-0 lg:w-56 lg:shrink-0 lg:flex-col lg:overflow-visible lg:pb-0">
					{SETTINGS_GROUPS.map((g) => {
						const items = g.sections.filter((s) => sections.includes(s));
						if (!items.length) return null;
						return (
							<div key={g.key} className="flex shrink-0 flex-col gap-1">
								<p className="px-3 text-xs font-semibold tracking-wide text-quaternary uppercase">{m.SR_SETTINGS_GROUP_LABELS[g.key]}</p>
								<ul className="flex gap-1 lg:flex-col">
									{items.map((s) => (
										<li key={s}>
											<button
												type="button"
												aria-current={active === s ? "page" : undefined}
												onClick={() => selectSection(s)}
												className={`w-full rounded-md px-3 py-1.5 text-left text-sm font-medium whitespace-nowrap ${active === s ? "bg-bg-secondary text-text-primary ring-1 ring-border-primary" : "text-text-secondary hover:bg-bg-secondary"}`}
											>
												{sectionLabel(s)}
											</button>
										</li>
									))}
								</ul>
							</div>
						);
					})}
				</nav>
				<div className="flex min-w-0 flex-1 flex-col gap-4">
					{renderSection(active)}
					{/* SHIELD: Protection settings sub-tabs — the section's unsaved changes, whichever tab is shown. */}
					<UnsavedChangesBar />
				</div>
			</div>
		</div>
	);
}
