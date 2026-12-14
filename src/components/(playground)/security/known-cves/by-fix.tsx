"use client";

/**
 * SHIELD: Known CVEs by fix — the open CVEs of the list as shown (its filters
 * and facets apply) grouped by the upgrade that clears them, riskiest first
 * (lib/security/patch-feed/fix-groups.ts). Each group opens to its CVEs, and
 * for each app what protects it now (virtual patch, function guard, Edge
 * limits, generic protection) and whether the patch was verified. A CVE id
 * opens that CVE in the By CVE view. Presentation only.
 */

import { Fragment, useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import IndicatorLinks from "@/components/common/indicator-links";
import getMessage from "@/constants/messages";
import { osEcosystemLabel } from "@/lib/security/os-packages/ecosystems";
import type { Exposure } from "@/lib/security/patch-feed/exposure";
import { groupByFix, verificationLookup, type FixCve, type FixGroup, type FixVerification } from "@/lib/security/patch-feed/fix-groups";
import type { ReachState } from "@/lib/security/patch-feed/guard-reach";

const MUTED = "text-stone-500 dark:text-stone-400";
const BADGE = "inline-flex rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset";
const NEUTRAL = "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700";
const KEV_TONE = "bg-red-600 text-white ring-red-700 dark:bg-red-700 dark:ring-red-600";
const SEVERITY_TONE: Record<string, string> = {
	critical: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	high: "bg-orange-50 text-orange-700 ring-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-900",
	medium: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
};
const PROTECTION_TONE = {
	monitor: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	block: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	off: NEUTRAL,
};
const VERIFY_TONE: Record<FixVerification, string> = {
	verified: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	failed: "bg-red-600 text-white ring-red-700 dark:bg-red-700 dark:ring-red-600",
	unverified: NEUTRAL,
};
const REACH_TONE: Partial<Record<ReachState, string>> = {
	reached: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	called: "bg-orange-50 text-orange-700 ring-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-900",
};

type VerificationRows = { advisory: string; asset: string; state: string }[] | null | undefined;

/** The group's headline: "Upgrade lodash to 4.17.21", or that no release fixes these. */
export function fixHeadline(g: Pick<FixGroup, "package" | "target" | "ecosystem">): string {
	const m = getMessage();
	const os = osEcosystemLabel(g.ecosystem);
	if (g.target === null) return m.KCVE_FIX_NO_RELEASE(g.package);
	return os ? m.KCVE_FIX_UPDATE_OS(g.package, g.target, os) : m.KCVE_FIX_UPGRADE(g.package, g.target);
}

function CveRows({ cve, onOpenCve }: { cve: FixCve; onOpenCve: (advisory: string) => void }) {
	const m = getMessage();
	return (
		<>
			{cve.apps.map((a, i) => (
				<tr key={`${cve.advisory}-${a.app}`} className="border-t border-stone-100 align-top dark:border-stone-800/60" data-testid="kcve-fix-cve-row">
					<td className="px-3 py-1.5">
						{i === 0 ? (
							<div className="flex flex-col gap-0.5">
								<div className="flex flex-wrap items-center gap-1.5">
									<button type="button" className="font-mono font-medium text-sky-700 hover:underline dark:text-sky-400" onClick={() => onOpenCve(cve.advisory)} aria-label={m.KCVE_FIX_OPEN_CVE(cve.advisory)}>
										{cve.advisory}
									</button>
									<IndicatorLinks value={cve.advisory} kinds={["cve", "ghsa"]} />
								</div>
								<span className={`max-w-72 ${MUTED}`}>{cve.title}</span>
								<div className="flex flex-wrap gap-1">
									<span className={`${BADGE} ${SEVERITY_TONE[cve.severity] ?? NEUTRAL}`}>{m.KCVE_SEVERITY_LABEL[cve.severity] ?? cve.severity}</span>
									{cve.kev ? <span className={`${BADGE} ${KEV_TONE}`}>{m.KCVE_KEV_BADGE}</span> : null}
									{cve.epss !== null ? <span className={`${BADGE} ${NEUTRAL}`}>{m.KCVE_EPSS(cve.epss)}</span> : null}
								</div>
							</div>
						) : null}
					</td>
					<td className="px-3 py-1.5">
						<div className="font-medium">{a.app}</div>
						<div className="font-mono">{m.KCVE_FIX_VERSION(a.version, a.fixed)}</div>
					</td>
					<td className="px-3 py-1.5">
						{a.reach ? (
							<span className={`${BADGE} ${REACH_TONE[a.reach] ?? NEUTRAL}`} title={m.KCVE_REACH_HINT[a.reach]}>
								{m.KCVE_REACH_LABEL[a.reach]}
							</span>
						) : (
							<span className={MUTED}>—</span>
						)}
					</td>
					<td className="px-3 py-1.5">
						{a.protections.length ? (
							<div className="flex flex-wrap gap-1" data-testid="kcve-fix-protections">
								{a.protections.map((p) => (
									<span key={p.kind} className={`${BADGE} ${PROTECTION_TONE[p.mode]}`}>
										{m.KCVE_FIX_PROTECTION(m.KCVE_FIX_PROTECTION_LABEL[p.kind], m.KCVE_MODE_LABEL[p.mode])}
									</span>
								))}
							</div>
						) : (
							<span className={MUTED}>{m.KCVE_FIX_UNPROTECTED}</span>
						)}
					</td>
					<td className="px-3 py-1.5">{a.verification ? <span className={`${BADGE} ${VERIFY_TONE[a.verification]}`}>{m.VPV_STATE_LABEL[a.verification]}</span> : <span className={MUTED}>—</span>}</td>
				</tr>
			))}
		</>
	);
}

function Group({ group, open, onToggle, onOpenCve }: { group: FixGroup; open: boolean; onToggle: () => void; onOpenCve: (advisory: string) => void }) {
	const m = getMessage();
	const Chevron = open ? ChevronDown : ChevronRight;
	return (
		<li className="rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900" data-testid="kcve-fix-group">
			<button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-start gap-2 p-3 text-left hover:bg-stone-50 dark:hover:bg-stone-800/40">
				<Chevron className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<div className="text-sm font-medium">
						{fixHeadline(group)}
						<span className={`font-normal ${MUTED}`}> — {group.target === null ? m.KCVE_FIX_NO_RELEASE_COUNT(group.cveCount, group.apps.length) : m.KCVE_FIX_CLEARS(group.cveCount, group.kevCount, group.apps.length)}</span>
					</div>
					<div className="flex flex-wrap items-center gap-1 text-xs">
						<span className={`${BADGE} ${SEVERITY_TONE[group.worstSeverity] ?? NEUTRAL}`}>{m.KCVE_SEVERITY_LABEL[group.worstSeverity] ?? group.worstSeverity}</span>
						{group.kevCount ? <span className={`${BADGE} ${KEV_TONE}`}>{m.KCVE_FIX_KEV_COUNT(group.kevCount)}</span> : null}
						{group.reachableCount ? <span className={`${BADGE} ${REACH_TONE.reached}`}>{m.KCVE_FIX_REACHABLE(group.reachableCount)}</span> : null}
						{group.epssSum > 0 ? <span className={`${BADGE} ${NEUTRAL}`}>{m.KCVE_FIX_EPSS_SUM(group.epssSum)}</span> : null}
						<span className={MUTED}>{m.KCVE_FIX_APPS(group.apps.map((a) => `${a.app} (${a.versions.join(", ")})`).join(" · "))}</span>
					</div>
				</div>
			</button>
			{open ? (
				<div className="overflow-x-auto border-t border-stone-200 dark:border-stone-800">
					<table className="w-full text-left text-xs">
						<thead className={MUTED}>
							<tr>
								<th className="px-3 py-1.5 font-medium">{m.KCVE_COL_CVE}</th>
								<th className="px-3 py-1.5 font-medium">{m.KCVE_COL_AFFECTED}</th>
								<th className="px-3 py-1.5 font-medium">{m.KCVE_FIX_COL_REACH}</th>
								<th className="px-3 py-1.5 font-medium">{m.KCVE_FIX_COL_PROTECTION}</th>
								<th className="px-3 py-1.5 font-medium">{m.KCVE_FIX_COL_VERIFIED}</th>
							</tr>
						</thead>
						<tbody>
							{group.cves.map((c) => (
								<Fragment key={c.advisory}>
									<CveRows cve={c} onOpenCve={onOpenCve} />
								</Fragment>
							))}
						</tbody>
					</table>
				</div>
			) : null}
		</li>
	);
}

export default function KnownCvesByFix({ exposures, verifications, onOpenCve }: { exposures: Exposure[]; verifications?: VerificationRows; onOpenCve: (advisory: string) => void }) {
	const m = getMessage();
	const groups = useMemo(() => groupByFix(exposures, verificationLookup(verifications)), [exposures, verifications]);
	const [open, setOpen] = useState<Set<string>>(() => new Set());
	if (!groups.length) {
		return (
			<p className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400" data-testid="kcve-fix-empty">
				{m.KCVE_FIX_EMPTY}
			</p>
		);
	}
	const toggle = (id: string) =>
		setOpen((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	return (
		<div className="flex flex-col gap-2" data-testid="kcve-by-fix">
			<p className={`text-xs ${MUTED}`}>{m.KCVE_FIX_HINT}</p>
			<ul className="flex flex-col gap-2">
				{groups.map((g) => (
					<Group key={g.id} group={g} open={open.has(g.id)} onToggle={() => toggle(g.id)} onOpenCve={onOpenCve} />
				))}
			</ul>
		</div>
	);
}
