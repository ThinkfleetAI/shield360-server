"use client";

import { Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Bug } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import IntermediateState from "@/components/(playground)/intermediate-state";
import RaspVulnerabilities from "@/components/(playground)/compliance/rasp-vulnerabilities";
import CodeSecurity from "@/components/(playground)/security/code/code-security";
import KnownCves from "@/components/(playground)/security/known-cves/known-cves";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import { CODE_VIEWS, codeViewOf, VULN_TABS, vulnTabOf, type CodeView, type VulnTab } from "@/lib/security/vulnerabilities/links";

const HEADER_TONE = "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300";
const TAB = "rounded-md px-3 py-1.5 text-sm font-medium";
const TAB_ON = "bg-bg-primary text-text-primary shadow-xs";
const TAB_OFF = "text-tertiary hover:text-text-secondary";

// SHIELD: security consolidation — Security → Vulnerabilities, one screen for
// what was Known CVEs (virtual patching), Code security and Vulnerabilities
// (passive IAST): lib/security/vulnerabilities/links.ts has the addresses.
// Each part keeps its old page's gate and reads its own routes, which
// authorize as before; this only picks what shows.
function VulnerabilitiesBody() {
	const m = getMessage();
	const params = useSearchParams();
	const router = useRouter();
	const pathname = usePathname() || "/security/vulnerabilities";
	const tab = vulnTabOf(params?.get("tab"));
	const view = codeViewOf(params?.get("view"));
	const go = (nextTab: VulnTab, nextView: CodeView = "scans") => {
		// Another tab drops the one record a link opened (a scan, a finding): it belongs to the tab it was opened on.
		const q = new URLSearchParams();
		if (nextTab !== "dependencies") q.set("tab", nextTab);
		if (nextTab === "code" && nextView === "runtime") q.set("view", "runtime");
		const rest = q.toString();
		router.replace(rest ? `${pathname}?${rest}` : pathname, { scroll: false });
	};
	return (
		<div className="flex flex-col gap-4">
			<div role="tablist" aria-label={m.VULN_TABS_LABEL} className="flex max-w-full flex-wrap gap-1 self-start rounded-lg bg-bg-secondary p-1">
				{VULN_TABS.map((t) => (
					<button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => t !== tab && go(t)} className={`${TAB} ${tab === t ? TAB_ON : TAB_OFF}`}>
						{m.VULN_TAB_LABELS[t]}
					</button>
				))}
			</div>
			<p className="text-sm text-tertiary">{tab === "code" ? m.VULN_CODE_VIEW_PURPOSE[view] : m.VULN_TAB_PURPOSE[tab]}</p>
			{tab === "code" ? (
				<>
					<div role="group" aria-label={m.VULN_CODE_VIEWS_LABEL} className="flex flex-wrap items-center gap-2">
						{CODE_VIEWS.map((v) => (
							<button key={v} type="button" aria-pressed={view === v} onClick={() => v !== view && go("code", v)} className={`rounded-full border px-2.5 py-1 text-xs font-medium ${view === v ? "border-stone-900 bg-stone-900 text-white dark:border-white dark:bg-white dark:text-stone-950" : "border-stone-200 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:text-stone-300 dark:hover:bg-stone-800"}`}>
								{m.VULN_CODE_VIEW_LABELS[v]}
							</button>
						))}
						{view === "runtime" ? (
							<div className="ml-auto">
								<Filter />
							</div>
						) : null}
					</div>
					{view === "runtime" ? (
						<FeatureAccess access="compliance.dataprotection.view" requireProject>
							<RaspVulnerabilities />
						</FeatureAccess>
					) : (
						<FeatureAccess access="ai_security.read" requireProject>
							<Suspense fallback={<IntermediateState type="loading" />}>
								<CodeSecurity />
							</Suspense>
						</FeatureAccess>
					)}
				</>
			) : (
				<FeatureAccess access="compliance.dataprotection.view" requireProject>
					{/* Keyed by tab: each scope reads and filters on its own. */}
					<KnownCves key={tab} scope={tab} />
				</FeatureAccess>
			)}
		</div>
	);
}

export default function VulnerabilitiesPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.WORKSPACE_SECTION_APP_PROTECTION} title={m.VULN_PAGE_TITLE} description={m.VULN_PAGE_DESCRIPTION} icon={<Bug className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
				<Suspense fallback={null}>
					<VulnerabilitiesBody />
				</Suspense>
			</section>
		</div>
	);
}
