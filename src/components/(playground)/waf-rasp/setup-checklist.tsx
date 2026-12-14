"use client";

/**
 * SHIELD: protection setup — the WAF and RASP setup checklists at the top of
 * each layer's Rules & setup page: put the layer in, watch it in monitor, then
 * block, each step ticked only when a report proves it. Once every step is
 * done the list folds to one line. It reads nothing itself: the page passes
 * what it already loaded.
 */

import Link from "next/link";
import { useState } from "react";
import { Check, Circle, HelpCircle } from "lucide-react";
import getMessage from "@/constants/messages";
import type { EdgeInstanceRow } from "@/lib/platform/edge/store";
import { raspSetup, setupDone, wafSetup, type SetupState } from "@/lib/security/protection/setup";
import type { ProtectionOverview } from "@/lib/security/protection/shared";
import { EDGE_DOCS_URL, EDGE_INSTANCES_PATH, RASP_ATTACKS_PATH, RASP_DOCS_URL, WAF_EVENTS_PATH, wafRaspAppLink } from "@/lib/security/waf-rasp-links";
// SHIELD: Edge WAF sub-tabs — "switch to block" opens the Defaults tab.
import { settingsHref } from "@/lib/security/rules/view";
import { WAF_TAB_PARAM } from "@/lib/security/rules/waf-tabs";

const HINT = "text-xs text-stone-500 dark:text-stone-400";
const LINK = "text-xs text-sky-700 hover:underline dark:text-sky-400";

type StepLink = { href: string; label: string; external?: boolean };
type Step = { key: string; state: SetupState; title: string; hint?: string; links?: StepLink[] };

function StateIcon({ state }: { state: SetupState }) {
	if (state === "done") return <Check className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />;
	if (state === "unknown") return <HelpCircle className="mt-0.5 size-4 shrink-0 text-stone-400" aria-hidden />;
	return <Circle className="mt-0.5 size-4 shrink-0 text-stone-400" aria-hidden />;
}

function Checklist({ title, complete, steps }: { title: string; complete: string; steps: Step[] }) {
	const m = getMessage();
	const done = setupDone(steps.map((s) => s.state));
	const allDone = done === steps.length;
	const [open, setOpen] = useState(false);
	const shown = !allDone || open;
	// The first step not done is the next one: only its help is shown.
	const next = steps.find((s) => s.state === "todo")?.key;
	return (
		<section aria-label={title} className="space-y-3 rounded-md border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-950">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 className="flex items-center gap-2 text-sm font-semibold text-stone-900 dark:text-stone-100">
					{allDone ? <Check className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden /> : null}
					{allDone ? complete : title}
				</h2>
				<div className="flex items-center gap-3">
					{allDone ? null : <span className={HINT}>{m.PROTECTION_SETUP_PROGRESS(done, steps.length)}</span>}
					{allDone ? (
						<button type="button" className={LINK} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
							{open ? m.PROTECTION_SETUP_HIDE_STEPS : m.PROTECTION_SETUP_SHOW_STEPS}
						</button>
					) : null}
				</div>
			</div>
			{shown ? (
				<ol className="space-y-3">
					{steps.map((step, i) => (
						<li key={step.key} className="flex items-start gap-2">
							<StateIcon state={step.state} />
							<div className="min-w-0 flex-1 space-y-1">
								<p className="text-sm font-medium text-stone-900 dark:text-stone-100">
									{i + 1}. {step.title}
									<span className="sr-only"> ({step.state === "done" ? m.PROTECTION_SETUP_DONE_LABEL : step.state === "todo" ? m.PROTECTION_SETUP_TODO_LABEL : m.PROTECTION_SETUP_UNKNOWN})</span>
								</p>
								{step.state === "unknown" ? <p className={HINT}>{m.PROTECTION_SETUP_UNKNOWN}</p> : null}
								{step.key === next ? (
									<>
										{step.hint ? <p className={HINT}>{step.hint}</p> : null}
										{step.links?.length ? (
											<div className="flex flex-wrap gap-3">
												{step.links.map((l) =>
													l.external ? (
														<a key={l.href} href={l.href} target="_blank" rel="noreferrer" className={LINK}>
															{l.label}
														</a>
													) : (
														<Link key={l.href} href={l.href} className={LINK}>
															{l.label}
														</Link>
													)
												)}
											</div>
										) : null}
									</>
								) : null}
							</div>
						</li>
					))}
				</ol>
			) : null}
		</section>
	);
}

/** WAF → Rules & setup: Edge installed, reporting in monitor, blocking. */
export function WafSetupChecklist({ protection, instances }: { protection: ProtectionOverview | null; instances: EdgeInstanceRow[] | null }) {
	const m = getMessage();
	if (!protection && !instances) return null;
	const setup = wafSetup(protection, instances);
	const steps: Step[] = [
		{
			key: "install",
			state: setup.install,
			title: m.WAF_SETUP_INSTALL,
			hint: setup.unenrolled.length ? `${m.WAF_RASP_UNENROLLED(setup.unenrolled)} ${m.WAF_RASP_UNENROLLED_FIX}` : m.WAF_SETUP_INSTALL_HINT,
			links: [
				{ href: EDGE_INSTANCES_PATH, label: m.WAF_RASP_STEP_EDGE_LINK },
				{ href: EDGE_DOCS_URL, label: m.WAF_SETUP_INSTALL_DOCS, external: true },
			],
		},
		{ key: "monitor", state: setup.monitor, title: m.WAF_SETUP_MONITOR, hint: m.WAF_SETUP_MONITOR_HINT, links: [{ href: WAF_EVENTS_PATH, label: m.WAF_SETUP_MONITOR_LINK }] },
		{ key: "block", state: setup.block, title: m.WAF_SETUP_BLOCK, hint: m.WAF_SETUP_BLOCK_HINT, links: [{ href: settingsHref("waf", { [WAF_TAB_PARAM]: "defaults" }), label: m.WAF_SETUP_BLOCK_LINK }] },
	];
	return <Checklist title={m.WAF_SETUP_TITLE} complete={m.WAF_SETUP_COMPLETE} steps={steps} />;
}

/** RASP → Rules & setup: the SDK reporting, on in monitor, blocking. */
export function RaspSetupChecklist({ protection }: { protection: ProtectionOverview | null }) {
	const m = getMessage();
	if (!protection) return null;
	const setup = raspSetup(protection);
	const steps: Step[] = [
		{
			key: "sdk",
			state: setup.sdk,
			title: m.RASP_SETUP_SDK,
			hint: m.WAF_RASP_STEP_RASP_HINT,
			links: [
				{ href: "/connect", label: m.WAF_RASP_STEP_RASP_CONNECT },
				{ href: RASP_DOCS_URL, label: m.WAF_RASP_STEP_RASP_DOCS, external: true },
			],
		},
		{
			key: "monitor",
			state: setup.monitor,
			title: m.RASP_SETUP_MONITOR,
			hint: setup.sdk === "done" ? m.RASP_SETUP_MONITOR_OFF : m.RASP_SETUP_MONITOR_HINT,
			links: [{ href: RASP_ATTACKS_PATH, label: m.RASP_SETUP_MONITOR_LINK }],
		},
		{
			key: "block",
			state: setup.block,
			title: m.RASP_SETUP_BLOCK,
			hint: m.RASP_SETUP_BLOCK_HINT,
			links: [
				{ href: `${RASP_ATTACKS_PATH}?decision=monitored`, label: m.RASP_SETUP_BLOCK_ATTACKS },
				...(setup.blockApp ? [{ href: wafRaspAppLink(setup.blockApp), label: m.RASP_SETUP_BLOCK_APP(setup.blockApp) }] : []),
			],
		},
	];
	return <Checklist title={m.RASP_SETUP_TITLE} complete={m.RASP_SETUP_COMPLETE} steps={steps} />;
}
