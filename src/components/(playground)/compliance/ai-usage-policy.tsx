"use client";

import { type ReactNode, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Loader2, ShieldOff, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Failed, Forbidden, Loading } from "@/components/(playground)/alerts/parts";
import SequencePolicies, { SequencePoliciesProvider, useSequencePolicies, type SequencePoliciesState } from "@/components/(playground)/compliance/sequence-policies";
import { EnforcementPolicyProvider } from "@/components/(playground)/compliance/enforcement";
import ScopeBar from "@/components/(playground)/compliance/enforcement/scope-bar";
import SensitiveDataTab from "@/components/(playground)/compliance/enforcement/sensitive-data-tab";
import AiToolsTab from "@/components/(playground)/compliance/enforcement/ai-tools-tab";
import CodingAgentsTab from "@/components/(playground)/compliance/enforcement/coding-agents-tab";
// SHIELD: policy targeting — the policy for directory groups and named people.
import TargetsSection from "@/components/(playground)/compliance/enforcement/targets-section";
// SHIELD: collector protection — collector rules and decoy credentials, saved on their own.
import CollectorProtectionSection from "@/components/(playground)/compliance/enforcement/collector-protection-section";
import { PolicyHelpText } from "@/components/(playground)/compliance/enforcement/controls";
import { type SaveResult, useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";
// SHIELD: an AI analyst policy suggestion, filled in for review (?suggestion=&option=).
import EnforcementSuggestion from "@/components/(playground)/compliance/enforcement/suggestion";
// SHIELD: change control — freeze and approval banner, the change comment, and the version history.
import { ChangeControlBanner, commentMissing } from "@/components/(playground)/compliance/change-control/parts";
import { commentModeOf, useChangeControl } from "@/components/(playground)/compliance/change-control/api";
import PolicyHistory from "@/components/(playground)/compliance/change-control/policy-history";
import getMessage from "@/constants/messages";
import { VIOLATIONS_PATH } from "@/lib/platform/collector/policy-links";
import { POLICY_TABS, type PolicySection, type PolicyTab, blockingSettings, enforcementChanges, policyTabOfHash, sectionLabel } from "@/lib/platform/collector/policy-overview";
import { scrollWithinPage } from "@/utils/scroll-within-page";

// SHIELD: security consolidation — the AI usage policy, the "AI usage policy"
// tab of Security → Rules (was Compliance → Policies, which now redirects
// there): what blocks right now, then SHIELD: AI usage policy sub-tabs — one
// tab each for Sensitive data, AI tools, Coding agents, Sequence policies,
// People and groups, Collector protection and Version history (#hash picks
// one), with one Save across them. Each part reads and
// saves through its own routes, which authorize as before.

const SECTION_HELP: Record<PolicySection, string> = {
	"sensitive-data": "sensitiveData",
	"ai-tools": "aiTools",
	"coding-agents": "codingAgents",
	"sequence-policies": "sequencePolicies",
};

/** Scrolls to an element on the page by id, if it is there. */
function jumpTo(id: string) {
	if (typeof document === "undefined") return;
	// The page scrolls in its own area; scrollIntoView also slid the app frame up.
	scrollWithinPage(document.getElementById(id), { behavior: "smooth", block: "start" });
	if (typeof window !== "undefined" && window.history?.replaceState) window.history.replaceState(null, "", `#${id}`);
}

/** "What can block right now": every saved setting whose effective mode is Block, with jump links. */
function BlockStrip({ onOpen }: { onOpen: (anchor: string) => void }) {
	const m = getMessage();
	const enforcement = useEnforcementPolicy();
	const sequence = useSequencePolicies() as SequencePoliciesState;
	const loading = enforcement.blocking?.state === "loading" || sequence.load.state === "loading";
	const items = loading ? [] : blockingSettings(enforcement.blocking ? {} : enforcement.savedEffective, sequence.saved);
	return (
		<section aria-labelledby="policies-blocks-title" className="rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-900" data-testid="policies-blocks">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h2 id="policies-blocks-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
					{m.POLICIES_BLOCKS_TITLE}
				</h2>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.POLICIES_BLOCKS_HINT}</p>
			</div>
			{loading ? (
				<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.POLICIES_BLOCKS_LOADING}</p>
			) : items.length === 0 ? (
				<p className="mt-2 flex items-center gap-1.5 text-sm text-stone-700 dark:text-stone-300">
					<ShieldOff className="size-4" aria-hidden />
					{m.POLICIES_BLOCKS_NONE}
				</p>
			) : (
				<ul className="mt-2 flex flex-wrap gap-2">
					{items.map((item) => (
						<li key={`${item.anchor}-${item.label}`}>
							<a
								href={`#${item.anchor}`}
								onClick={(e) => {
									e.preventDefault();
									onOpen(item.anchor);
								}}
								className="inline-flex rounded-md border border-red-200 bg-red-50 px-2 py-1 text-xs font-medium text-red-800 hover:bg-red-100 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
							>
								{item.label}
							</a>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

function SectionHeading({ section }: { section: PolicySection }) {
	return (
		<div className="space-y-1">
			<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{sectionLabel(section)}</h2>
			<PolicyHelpText id={SECTION_HELP[section]} />
		</div>
	);
}

type SectionResult = { section: string; result: SaveResult };

/** The page's one Save: a count of unsaved changes, and a review of them before anything is saved. */
function SaveBar() {
	const m = getMessage();
	const enforcement = useEnforcementPolicy();
	const sequence = useSequencePolicies() as SequencePoliciesState;
	const [control] = useChangeControl();
	const needsComment = commentMissing(commentModeOf(control), enforcement.comment);
	const [open, setOpen] = useState(false);
	const [saving, setSaving] = useState(false);
	const [results, setResults] = useState<SectionResult[] | null>(null);

	const enforcementLines = enforcement.dirty ? enforcementChanges(enforcement.savedMap, enforcement.ownMap, enforcement.scope) : [];
	const lines = [...enforcementLines, ...sequence.changes];
	const count = lines.length;
	const blockedByComment = enforcementLines.length > 0 && needsComment;

	const confirm = async () => {
		setSaving(true);
		const out: SectionResult[] = [];
		if (enforcementLines.length) out.push({ section: m.POLICIES_RESULT_ENFORCEMENT, result: await enforcement.save() });
		if (sequence.changes.length) out.push({ section: m.POLICIES_RESULT_SEQUENCE, result: await sequence.save() });
		setResults(out);
		setSaving(false);
	};

	return (
		<>
			<div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 bg-white/95 px-4 py-2 backdrop-blur-sm dark:border-stone-800 dark:bg-stone-950/95" data-testid="policies-save-bar">
				<span className={`text-xs font-medium ${count ? "text-amber-700 dark:text-amber-400" : "text-stone-500 dark:text-stone-400"}`}>
					{count ? m.POLICIES_UNSAVED_COUNT(count) : m.POLICIES_NO_CHANGES}
				</span>
				<div className="flex items-center gap-2">
					<Button
						size="sm"
						variant="outline"
						disabled={!count || saving}
						onClick={() => {
							enforcement.discard();
							sequence.discard();
						}}
					>
						{m.POLICIES_DISCARD}
					</Button>
					<Button
						size="sm"
						disabled={!count || saving}
						onClick={() => {
							setResults(null);
							setOpen(true);
						}}
					>
						{m.POLICIES_SAVE}
					</Button>
				</div>
			</div>
			<Dialog open={open} onOpenChange={(next) => !saving && setOpen(next)}>
				<DialogContent className="max-w-lg">
					<DialogHeader>
						<DialogTitle>{m.POLICIES_REVIEW_TITLE}</DialogTitle>
						<DialogDescription>{m.POLICIES_REVIEW_DESCRIPTION}</DialogDescription>
					</DialogHeader>
					{results ? (
						<ul className="space-y-2 text-sm" data-testid="policies-save-results">
							{results.map((r) => (
								<li key={r.section} className={`flex items-start gap-2 ${r.result.ok ? "text-stone-800 dark:text-stone-200" : "text-red-700 dark:text-red-400"}`}>
									{r.result.ok ? <CheckCircle2 className="mt-0.5 size-4 text-emerald-600" aria-hidden /> : <XCircle className="mt-0.5 size-4" aria-hidden />}
									<span>
										<span className="font-medium">{r.section}: </span>
										{r.result.ok
											? r.result.submitted
												? m.POLICIES_RESULT_SUBMITTED
												: m.POLICIES_RESULT_SAVED
											: m.POLICIES_RESULT_FAILED(r.result.message || m.OPERATION_FAILED)}
									</span>
								</li>
							))}
						</ul>
					) : (
						<ul className="max-h-72 list-disc space-y-1 overflow-y-auto pl-5 text-sm text-stone-800 dark:text-stone-200" data-testid="policies-change-summary">
							{lines.map((line, i) => (
								<li key={`${i}-${line}`}>{line}</li>
							))}
						</ul>
					)}
					{!results && blockedByComment ? (
						<p role="alert" className="text-xs text-amber-700 dark:text-amber-400">
							{m.POLICIES_REVIEW_NEEDS_COMMENT}
						</p>
					) : null}
					<DialogFooter className="gap-2">
						{results ? (
							<Button onClick={() => setOpen(false)}>{m.POLICIES_REVIEW_CLOSE}</Button>
						) : (
							<>
								<Button variant="outline" disabled={saving} onClick={() => setOpen(false)}>
									{m.POLICIES_REVIEW_CANCEL}
								</Button>
								<Button disabled={saving || blockedByComment || !count} onClick={() => void confirm()}>
									{saving ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
									{saving ? m.POLICIES_REVIEW_SAVING : m.POLICIES_REVIEW_CONFIRM}
								</Button>
							</>
						)}
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

/** The tab's label. */
function tabLabel(tab: PolicyTab): string {
	const m = getMessage();
	if (tab === "people-and-groups") return m.ENFORCEMENT_TARGETS_TITLE;
	if (tab === "collector-protection") return m.COLLECTOR_PROTECTION_TITLE;
	if (tab === "history") return m.POLICY_HISTORY_TITLE;
	return sectionLabel(tab);
}

/** The tabs the environment scope bar applies to: the settings it switches between organization default and override. */
const SCOPED_TABS: readonly PolicyTab[] = ["sensitive-data", "ai-tools", "coding-agents", "history"];

/** One tab's content. Every tab stays mounted (hidden when not shown), so edits on one survive opening another and the one Save covers them all. */
function TabPanel({ tab, active, children }: { tab: PolicyTab; active: boolean; children: ReactNode }) {
	return (
		<section id={tab} role="tabpanel" aria-labelledby={`policy-tab-${tab}`} hidden={!active} data-policy-tab={tab} className="scroll-mt-40 space-y-3">
			{children}
		</section>
	);
}

function PoliciesBody() {
	const m = getMessage();
	const { blocking, reload } = useEnforcementPolicy();
	const [tab, setTab] = useState<PolicyTab>("sensitive-data");
	const state = (
		<>
			{blocking?.state === "loading" ? <Loading /> : null}
			{blocking?.state === "forbidden" ? <Forbidden message={blocking.message} /> : null}
			{blocking?.state === "error" ? <Failed message={blocking.message || m.CENTRAL_POLICY_LOAD_FAILED} onRetry={reload} /> : null}
		</>
	);
	// A link with #tab, or #setting-… / #sequence-… for one row (an old ?tab= redirected to one), opens that tab and scrolls to the row.
	const go = useCallback((id: string) => {
		const next = policyTabOfHash(id);
		if (!next) return;
		setTab(next);
		if (typeof window !== "undefined" && window.history?.replaceState) window.history.replaceState(null, "", `#${id}`);
		if (id !== next) setTimeout(() => jumpTo(id), 0);
	}, []);
	useEffect(() => {
		const fromHash = () => {
			const id = typeof window !== "undefined" ? window.location.hash.slice(1) : "";
			if (id) go(id);
		};
		fromHash();
		window.addEventListener("hashchange", fromHash);
		return () => window.removeEventListener("hashchange", fromHash);
	}, [go]);
	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden">
			<div className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto w-full max-w-5xl space-y-4 p-4">
					<div className="empty:hidden">
						<EnforcementSuggestion />
					</div>
					<BlockStrip onOpen={go} />
					<ChangeControlBanner />
					<div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 dark:border-stone-800">
						<div role="tablist" aria-label={m.POLICIES_SECTIONS_NAV} className="-mb-px flex flex-wrap gap-1">
							{POLICY_TABS.map((t) => (
								<button
									key={t}
									id={`policy-tab-${t}`}
									role="tab"
									aria-selected={tab === t}
									aria-controls={t}
									onClick={() => go(t)}
									className={`border-b-2 px-3 py-2 text-sm font-medium ${tab === t ? "border-sky-600 text-stone-900 dark:border-sky-400 dark:text-stone-100" : "border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200"}`}
								>
									{tabLabel(t)}
								</button>
							))}
						</div>
						<Link href={VIOLATIONS_PATH} className="pb-2 text-xs text-sky-700 underline dark:text-sky-400">
							{m.POLICIES_VIOLATIONS_LINK}
						</Link>
					</div>
					{SCOPED_TABS.includes(tab) ? <ScopeBar actions={false} /> : null}
					<TabPanel tab="sensitive-data" active={tab === "sensitive-data"}>
						<SectionHeading section="sensitive-data" />
						{blocking ? state : <SensitiveDataTab />}
					</TabPanel>
					<TabPanel tab="ai-tools" active={tab === "ai-tools"}>
						<SectionHeading section="ai-tools" />
						{blocking ? state : <AiToolsTab />}
					</TabPanel>
					<TabPanel tab="coding-agents" active={tab === "coding-agents"}>
						<SectionHeading section="coding-agents" />
						{blocking ? state : <CodingAgentsTab />}
					</TabPanel>
					<TabPanel tab="sequence-policies" active={tab === "sequence-policies"}>
						<SectionHeading section="sequence-policies" />
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.POLICIES_SEQUENCE_SCOPE_NOTE}</p>
						<SequencePolicies />
					</TabPanel>
					{/* SHIELD: policy targeting — saved per group or person, not by the page's Save. */}
					<TabPanel tab="people-and-groups" active={tab === "people-and-groups"}>
						<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{m.ENFORCEMENT_TARGETS_TITLE}</h2>
						<TargetsSection />
					</TabPanel>
					<TabPanel tab="collector-protection" active={tab === "collector-protection"}>
						<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{m.COLLECTOR_PROTECTION_TITLE}</h2>
						<CollectorProtectionSection />
					</TabPanel>
					<TabPanel tab="history" active={tab === "history"}>
						{blocking ? state : <PolicyHistory />}
					</TabPanel>
				</div>
			</div>
			<SaveBar />
		</div>
	);
}

/** The AI usage policy, with the state its parts share. */
export default function AiUsagePolicy() {
	return (
		<EnforcementPolicyProvider>
			<SequencePoliciesProvider>
				<PoliciesBody />
			</SequencePoliciesProvider>
		</EnforcementPolicyProvider>
	);
}
