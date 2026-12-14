"use client";

/**
 * SHIELD: WAF & RASP — the RASP tab. Runtime protection is set per app, and
 * custom rules per environment: this opens with what is on for which apps,
 * picks an app and shows its settings (the mode among them), with the
 * environment's rules below. The routes check every permission again.
 *
 * SHIELD: Protection settings sub-tabs — in tabs (?raspTab=,
 * lib/security/rules/settings-tabs.ts): Overview (setup steps, status, the app
 * picker), App settings (the chosen app's form), Defaults (the environment's
 * form) and Custom rules (read-only). Every tab stays mounted, hidden when not
 * shown, so switching tabs keeps every edit; the chosen app is ?app=, the
 * same on every tab.
 */

import Link from "next/link";
import { useState, type ReactNode } from "react";
import RaspCustomRules from "@/components/(playground)/agents/rasp-custom-rules";
import { RaspSettingsPanel } from "@/components/(playground)/agents/runtime-protection";
import RaspDefaultsPanel from "@/components/(playground)/waf-rasp/rasp-defaults";
// SHIELD: behavior profiles.
import BehaviorProfilePanel from "@/components/(playground)/security/rasp/behavior-profile";
import StatusLine from "@/components/(playground)/waf-rasp/status-line";
import { SettingsSubTabs } from "@/components/(playground)/security/rules/unsaved-changes";
import FeatureAccess from "@/components/rbac/feature-access";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { isValidAppName } from "@/lib/security/app-identity";
import type { ProtectionApp, ProtectionOverview, ProtectionRasp } from "@/lib/security/protection/shared";
import type { RuleDraftRequest } from "@/lib/security/rasp/rule-builder";
import { RASP_SETTINGS_TABS, type RaspSettingsTab } from "@/lib/security/rules/settings-tabs";

const HINT = "text-xs text-stone-500 dark:text-stone-400";
const SELECT = "h-8 rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const PANEL = "flex w-full flex-col gap-4";

const raspApps = (apps: ProtectionApp[]) => apps.filter((a) => a.rasp && a.rasp.effective !== "none");
const named = (apps: ProtectionApp[], status: ProtectionRasp["status"]) => apps.filter((a) => a.rasp?.status === status).map((a) => a.app);

function RaspTabContent({ overview, loading, failed, retry, app, onSelectApp, onChanged, ruleDraft, tab, onSelectTab, setup }: Props) {
	const m = getMessage();
	const [typed, setTyped] = useState("");
	const [ownTab, setOwnTab] = useState<RaspSettingsTab>("overview");
	const active = tab ?? ownTab;
	const select = onSelectTab ?? setOwnTab;
	const apps = raspApps(overview?.apps ?? []);
	const open = () => {
		const name = typed.trim();
		if (!isValidAppName(name)) return;
		setTyped("");
		onSelectApp(name);
	};
	// The app picker, on Overview and App settings (one at a time: it is drawn on the tab shown).
	const picker = (withDecisions: boolean) => (
		<div className="flex w-full max-w-4xl flex-wrap items-center gap-2">
			{overview?.apps.length ? (
				<select
					aria-label={m.WAF_RASP_COL_APP}
					className={SELECT}
					value={app}
					onChange={(e) => {
						onSelectApp(e.target.value);
						// "Defaults for all apps" opens the Defaults tab.
						if (!e.target.value) select("defaults");
					}}
				>
					<option value="">{m.WAF_RASP_CHOOSE_APP_OPTION}</option>
					{overview.apps.map((a) => (
						<option key={a.app} value={a.app}>
							{a.app}
						</option>
					))}
				</select>
			) : null}
			<Input
				aria-label={m.WAF_RASP_OPEN_APP_INPUT}
				placeholder={m.WAF_RASP_OPEN_APP_INPUT}
				className="h-8 max-w-xs text-xs"
				value={typed}
				onChange={(e) => setTyped(e.target.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter") open();
				}}
			/>
			<Button size="sm" variant="outline" disabled={!isValidAppName(typed.trim())} onClick={open}>
				{m.WAF_RASP_OPEN_APP}
			</Button>
			{withDecisions ? (
				<Link href="/compliance/rasp-decisions" className="ml-auto text-xs text-sky-700 hover:underline dark:text-sky-400">
					{m.WAF_RASP_REVIEW_DECISIONS}
				</Link>
			) : null}
		</div>
	);
	return (
		<>
			<SettingsSubTabs label={m.SR_RASP_TABS_LABEL} tabs={RASP_SETTINGS_TABS} labels={m.SR_RASP_TAB_LABELS} active={active} onSelect={select} />

			<div role="tabpanel" aria-label={m.SR_RASP_TAB_LABELS.overview} hidden={active !== "overview"} className={PANEL}>
				{setup}
				<StatusLine loading={!overview && loading} failed={!overview && failed} retry={retry}>
					{apps.length === 0 ? (
						<p>{m.WAF_RASP_RASP_NONE}</p>
					) : (
						<p>
							{m.WAF_RASP_RASP_STATUS({
								blocking: named(apps, "blocking"),
								monitoring: named(apps, "monitoring"),
								off: named(apps, "off"),
								notReporting: named(apps, "not_reporting"),
							})}
						</p>
					)}
					<p className={HINT}>{m.WAF_RASP_RASP_NOTE}</p>
				</StatusLine>
				{active === "overview" ? picker(true) : null}
				<p className={`w-full max-w-4xl ${HINT}`}>
					{m.WAF_RASP_RETENTION_NOTE}{" "}
					<Link href="/settings/data-retention" className="text-sky-700 hover:underline dark:text-sky-400">
						{m.WAF_RASP_RETENTION_LINK}
					</Link>
				</p>
			</div>

			<div role="tabpanel" aria-label={m.SR_RASP_TAB_LABELS.app} hidden={active !== "app"} className={PANEL}>
				{active === "app" ? picker(false) : null}
				{app ? (
					<div className="flex w-full max-w-4xl flex-col gap-2">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.WAF_RASP_APP_HEADING(app)}</h2>
							<Button size="sm" variant="ghost" onClick={() => select("defaults")}>
								{m.RASP_EDIT_DEFAULTS}
							</Button>
						</div>
						<RaspSettingsPanel serviceName={app} onSaved={onChanged} />
					</div>
				) : (
					<p className="w-full max-w-4xl rounded-md border border-dashed border-stone-300 p-4 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.WAF_RASP_CHOOSE_APP}</p>
				)}
			</div>

			{/* SHIELD: behavior profiles — the chosen app's learned behavior, reviewed and changed here. */}
			<div role="tabpanel" aria-label={m.SR_RASP_TAB_LABELS.behavior} hidden={active !== "behavior"} className={PANEL}>
				{active === "behavior" ? picker(false) : null}
				<div className="w-full max-w-6xl">{active === "behavior" ? <BehaviorProfilePanel app={app} /> : null}</div>
			</div>

			{/* SHIELD: RASP environment defaults — what every app without settings of its own follows. */}
			<div role="tabpanel" aria-label={m.SR_RASP_TAB_LABELS.defaults} hidden={active !== "defaults"} className={PANEL}>
				<div className="w-full max-w-4xl">
					<RaspDefaultsPanel onChanged={onChanged} />
				</div>
			</div>

			<div role="tabpanel" aria-label={m.SR_RASP_TAB_LABELS.rules} hidden={active !== "rules"} className={PANEL}>
				<div className="w-full max-w-4xl">
					<RaspCustomRules serviceName={app} apps={(overview?.apps ?? []).map((a) => a.app)} ruleDraft={ruleDraft} />
				</div>
			</div>
		</>
	);
}

type Props = {
	overview: ProtectionOverview | null;
	loading: boolean;
	failed: boolean;
	retry: () => void;
	app: string;
	onSelectApp: (app: string) => void;
	/** A rule to start, from a detection's "create a rule" link. */
	ruleDraft?: RuleDraftRequest;
	onChanged: () => void;
	/** SHIELD: Protection settings sub-tabs — the tab shown (the page keeps it in ?raspTab=). Absent: the tab keeps its own, starting at Overview. */
	tab?: RaspSettingsTab;
	onSelectTab?: (tab: RaspSettingsTab) => void;
	/** The setup steps, at the top of Overview. */
	setup?: ReactNode;
};

export default function RaspTab(props: Props) {
	return (
		<FeatureAccess access="compliance.dataprotection.view" requireProject>
			<RaspTabContent {...props} />
		</FeatureAccess>
	);
}
