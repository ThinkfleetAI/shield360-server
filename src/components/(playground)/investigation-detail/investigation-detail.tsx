"use client";

/**
 * SHIELD: investigation detail pages — one record (an alert, incident, case,
 * detection event or managed finding) on three tabs:
 *
 *   Details    the key facts and the investigation template (what, where,
 *              when, why, how, next steps, harden), with the AI
 *              investigator's advisory view where the record type has one
 *   Timeline   everything the system and people did, newest first, filterable
 *   Evidence   the raw events behind it: searchable, columns, density, CSV
 *
 * `InvestigationDetail` loads the record from /api/investigation and keeps
 * the tab in the address (?tab=). `InvestigationTabs` is the same layout for
 * a page that already holds the bundle. Presentation only: the API decides
 * what the caller may read, and every edit and action checks again.
 */

import Link from "next/link";
import { useCallback, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Bot } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import EdgeBlockButton from "@/components/(playground)/detections/edge-block-button";
import { alertsApi, Failed, Forbidden, Loading, useAlertsData } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { DETAIL_TABS, detailTabOf, investigationApiPath, investigationEditsPath, type DetailTab, type InvestigationAdvisory, type InvestigationBundle } from "@/lib/investigation/shared";
import { applyEdits, type EditableField, type NextStep, type TemplateEdits } from "@/lib/investigation/template";
import type { TimelineEntry } from "@/lib/investigation/timeline";
import { mergeTimelines } from "@/lib/investigation/timeline";
import { cn } from "@/lib/utils";
import EvidenceGrid from "./evidence-grid";
import KeyFactsHeader from "./key-facts";
import { DualTime, HEADING, LINK, MUTED, SECTION } from "./parts";
import TemplateView from "./template-view";
import TimelineTab from "./timeline-tab";

export type InvestigationSlots = {
	/** Draws a step's existing control in place. Blocking an address is drawn by default; return undefined to keep that. */
	renderInline?: (step: NextStep, bundle: InvestigationBundle, reload: () => void) => React.ReactNode | undefined;
	/** Shown on the Details tab after the template (the detection replay, say). */
	renderDetails?: (bundle: InvestigationBundle) => React.ReactNode;
	/** SHIELD: attack evidence — shown on the Evidence tab above the raw events (a detection's payload and attempts, say). */
	renderEvidence?: (bundle: InvestigationBundle) => React.ReactNode;
	/** Entries a page adds to the record's timeline (conversation messages), and what goes above the list (a composer). */
	timeline?: { entries?: TimelineEntry[]; before?: React.ReactNode };
	/** Buttons in the header. */
	renderActions?: (bundle: InvestigationBundle) => React.ReactNode;
};

export type InvestigationTabsProps = InvestigationSlots & {
	bundle: InvestigationBundle;
	tab: DetailTab;
	onTab: (tab: DetailTab) => void;
	/** Saves one section's edit; resolves with the record's edits after it. */
	onSaveEdit: (field: EditableField, value: string) => Promise<TemplateEdits>;
	reload: () => void;
};

export type InvestigationDetailProps = InvestigationSlots & {
	source: InvestigationBundle["source"];
	id: string;
	/** Query the API needs besides the id (a detection's source, app and time). */
	query?: string;
	backHref: string;
	backLabel: string;
};

const TAB = "-mb-px border-b-2 px-3 py-2 text-sm font-medium outline-hidden focus-visible:ring-2 focus-visible:ring-sky-500";
const TAB_ON = "border-stone-900 text-stone-900 dark:border-stone-100 dark:text-stone-100";
const TAB_OFF = "border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200";

function Advisory({ advisory, reload }: { advisory: InvestigationAdvisory; reload: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const run = async () => {
		if (!advisory.runUrl) return;
		setBusy(true);
		try {
			await alertsApi(advisory.runUrl, { method: "POST", body: JSON.stringify({}) });
			toast.success(m.INVT_ADVISORY_QUEUED, { id: "investigation-ai" });
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.INVT_ADVISORY_FAILED, { id: "investigation-ai" });
		} finally {
			setBusy(false);
		}
	};
	const running = advisory.status === "pending" || advisory.status === "running" || advisory.status === "queued";
	return (
		<section className={cn(SECTION, "border-violet-200 dark:border-violet-900/60")} aria-label={m.INVT_ADVISORY_TITLE} data-testid="investigation-advisory">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className={cn(HEADING, "flex items-center gap-1.5")}>
					<Bot className="h-4 w-4" aria-hidden />
					{m.INVT_ADVISORY_TITLE}
				</h3>
				<div className="flex flex-wrap items-center gap-2">
					{advisory.href ? (
						<Link href={advisory.href} className={`${LINK} text-xs`}>
							{m.INVT_ADVISORY_OPEN}
						</Link>
					) : null}
					{advisory.runUrl ? (
						<Button size="sm" variant="outline" className="h-7 text-xs" disabled={busy || running} onClick={() => void run()}>
							{advisory.status === "none" ? m.INVT_ADVISORY_RUN : m.INVT_ADVISORY_RERUN}
						</Button>
					) : null}
				</div>
			</div>
			<p className={MUTED}>{m.INVT_ADVISORY_HINT}</p>
			{advisory.title || advisory.summary ? (
				<div className="flex flex-col gap-1 text-sm text-stone-800 dark:text-stone-200">
					{advisory.title ? <p className="font-medium">{advisory.title}</p> : null}
					{advisory.summary ? <p className="whitespace-pre-wrap">{advisory.summary}</p> : null}
					{advisory.finishedAt ? (
						<span className={MUTED}>
							<DualTime iso={advisory.finishedAt} compact />
						</span>
					) : null}
				</div>
			) : (
				<p className={MUTED}>{m.INVT_ADVISORY_STATUS[advisory.status] ?? m.INVT_ADVISORY_STATUS.none}</p>
			)}
		</section>
	);
}

/** The default in-place controls: blocking an address uses Edge's own block button (it checks the permission and audits). */
function defaultInline(step: NextStep): React.ReactNode {
	if (step.inline?.kind === "block_address") return <EdgeBlockButton address={step.inline.address} compact />;
	return null;
}

export function InvestigationTabs(props: InvestigationTabsProps) {
	const m = getMessage();
	const { bundle, tab, onTab } = props;
	const template = useMemo(() => applyEdits(bundle.template, bundle.edits), [bundle.template, bundle.edits]);
	const timeline = useMemo(() => (props.timeline?.entries?.length ? mergeTimelines(bundle.timeline, props.timeline.entries) : bundle.timeline), [bundle.timeline, props.timeline?.entries]);
	const renderInline = (step: NextStep) => {
		const custom = props.renderInline?.(step, bundle, props.reload);
		return custom === undefined ? defaultInline(step) : custom;
	};
	const save = async (field: EditableField, value: string) => {
		await props.onSaveEdit(field, value);
	};
	return (
		<div className="flex flex-col gap-4" data-testid="investigation-detail">
			<KeyFactsHeader title={bundle.title} status={bundle.status} severity={bundle.severity} facts={bundle.facts} actions={props.renderActions?.(bundle)} />
			<div role="tablist" aria-label={m.INVT_TABS_LABEL} className="flex gap-1 border-b border-stone-200 dark:border-stone-800">
				{DETAIL_TABS.map((t) => (
					<button key={t} type="button" role="tab" id={`investigation-tab-${t}`} aria-selected={tab === t} aria-controls={`investigation-panel-${t}`} className={cn(TAB, tab === t ? TAB_ON : TAB_OFF)} onClick={() => onTab(t)}>
						{m.INVT_TAB_LABELS[t]}
						{t === "timeline" ? <span className="ml-1.5 tabular-nums text-xs opacity-70">{timeline.length}</span> : null}
						{t === "evidence" ? <span className="ml-1.5 tabular-nums text-xs opacity-70">{bundle.evidence.rows.length}</span> : null}
					</button>
				))}
			</div>
			<div role="tabpanel" id={`investigation-panel-${tab}`} aria-labelledby={`investigation-tab-${tab}`}>
				{tab === "details" ? (
					<div className="flex flex-col gap-4">
						{bundle.advisory ? <Advisory advisory={bundle.advisory} reload={props.reload} /> : null}
						{!bundle.canEdit ? <p className={MUTED}>{m.INVT_READ_ONLY}</p> : null}
						<TemplateView template={template} edits={bundle.edits} canEdit={bundle.canEdit} onSave={save} renderInline={renderInline} />
						{props.renderDetails?.(bundle)}
					</div>
				) : tab === "timeline" ? (
					<TimelineTab entries={timeline} before={props.timeline?.before} />
				) : (
					<div className="flex flex-col gap-4">
						{props.renderEvidence?.(bundle)}
						<EvidenceGrid evidence={bundle.evidence} allowExport={!bundle.viewer.provider} fileName={`${bundle.source}-${bundle.id}-evidence`} />
					</div>
				)}
			</div>
		</div>
	);
}

/** The tab in the address (?tab=), changed without losing the rest of the query. */
export function useDetailTab(): [DetailTab, (tab: DetailTab) => void] {
	const router = useRouter();
	const pathname = usePathname();
	const search = useSearchParams();
	const tab = detailTabOf(search?.get("tab"));
	const setTab = useCallback(
		(next: DetailTab) => {
			const q = new URLSearchParams(search?.toString() ?? "");
			if (next === "details") q.delete("tab");
			else q.set("tab", next);
			const rest = q.toString();
			router.replace(rest ? `${pathname}?${rest}` : pathname, { scroll: false });
		},
		[router, pathname, search]
	);
	return [tab, setTab];
}

export default function InvestigationDetail({ source, id, query = "", backHref, backLabel, ...slots }: InvestigationDetailProps) {
	const m = getMessage();
	const [load, reload, update] = useAlertsData<InvestigationBundle>(id ? investigationApiPath(source, id, query) : null);
	const [tab, setTab] = useDetailTab();
	const saveEdit = useCallback(
		async (field: EditableField, value: string) => {
			const data = await alertsApi<{ edits: TemplateEdits }>(investigationEditsPath(source, id, query), { method: "PUT", body: JSON.stringify({ field, value }) });
			update((current) => ({ ...current, edits: data.edits }));
			return data.edits;
		},
		[source, id, query, update]
	);
	return (
		<div className="flex flex-col gap-4">
			<Link href={backHref} className={`${LINK} inline-flex w-fit items-center gap-1 text-sm`}>
				<ArrowLeft className="h-3.5 w-3.5" aria-hidden />
				{backLabel}
			</Link>
			{!id ? (
				<Failed message={m.INVT_NOT_FOUND} onRetry={reload} />
			) : load.state === "loading" ? (
				<Loading />
			) : load.state === "forbidden" ? (
				<Forbidden message={load.message} />
			) : load.state === "error" ? (
				<Failed message={load.message} onRetry={reload} />
			) : (
				<InvestigationTabs bundle={load.data} tab={tab} onTab={setTab} onSaveEdit={saveEdit} reload={reload} {...slots} />
			)}
		</div>
	);
}
