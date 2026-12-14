"use client";

/**
 * SHIELD: feature flags — every flag of the current environment, with search
 * and filters (app, state), switching a flag on or off (confirmed), editing,
 * history and archiving. A tab of the Telemetry hub.
 *
 * What the screen offers is presentation; every change is authorised on the
 * server and goes through the organisation's change control. A read-only
 * caller sees everything and changes nothing.
 */

import { useMemo, useState } from "react";
// SHIELD: a link from an app's Flags tab names the flag (?flag=<key>).
import { useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Archive, ArchiveRestore, BarChart3, History, Pencil, Plus, ToggleRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Empty, Failed, Forbidden, Loading, ReadOnlyNote } from "@/components/(playground)/alerts/parts";
import { ChangeControlBanner } from "@/components/(playground)/compliance/change-control/parts";
import { commentModeOf, notifyChangeControl, useChangeControl } from "@/components/(playground)/compliance/change-control/api";
import getMessage from "@/constants/messages";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import type { FlagList, FlagView } from "@/lib/platform/flags/types";
import { FLAGS_URL, flagChange, flagUrl, useFlagData, when } from "./api";
import ConfirmChange, { type PendingConfirm } from "./confirm-change";
import FlagEditor from "./flag-editor";
import FlagHistory from "./flag-history";
// SHIELD: feature flags — segments, schedules, automations, experiments and per-variant numbers.
import AutomationsPanel from "./automations-panel";
import ExperimentsPanel from "./experiments-panel";
import SchedulesPanel from "./schedules-panel";
import SegmentsPanel from "./segments-panel";
import VariantsDialog from "./variants-dialog";

export const FLAG_SECTIONS = ["flags", "segments", "schedules", "automations", "experiments"] as const;
type Section = (typeof FLAG_SECTIONS)[number];

type StateFilter = "active" | "on" | "off" | "archived" | "all";
/** "" is every app; ANY_APP is the flags scoped to no app (an app name is trimmed, so it never starts with a space). */
const ANY_APP = " any";

const TH = "px-3 py-2 text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400";
const TD = "px-3 py-2 align-top text-stone-700 dark:text-stone-300";
const FILTER = "h-8 rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100";

const withComment = (body: Record<string, unknown>, comment: string) => (comment ? { ...body, [CHANGE_COMMENT_FIELD]: comment } : body);

export default function FeatureFlagsPage() {
	const m = getMessage();
	const [load, reload] = useFlagData<FlagList>(FLAGS_URL);
	const [control] = useChangeControl();
	const commentMode = commentModeOf(control);
	const linked = useSearchParams()?.get("flag")?.trim().slice(0, 128) || "";
	const [search, setSearch] = useState(linked);
	const [app, setApp] = useState("");
	const [state, setState] = useState<StateFilter>("active");
	const [editing, setEditing] = useState<{ flag: FlagView | null } | null>(null);
	const [history, setHistory] = useState<FlagView | null>(null);
	const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
	const [section, setSection] = useState<Section>("flags");
	const createFlag = () => {
		setSection("flags");
		setEditing({ flag: null });
	};
	const [variants, setVariants] = useState<FlagView | null>(null);

	const flags = load.state === "ready" ? load.data.flags : [];
	const canManage = load.state === "ready" && load.data.canManage;
	const apps = useMemo(() => Array.from(new Set(flags.map((f) => f.appName).filter((a): a is string => !!a))).sort(), [flags]);

	const shown = useMemo(() => {
		const q = search.trim().toLowerCase();
		return flags.filter((f) => {
			if (state === "active" && f.archived) return false;
			if (state === "on" && (f.archived || !f.on)) return false;
			if (state === "off" && (f.archived || f.on)) return false;
			if (state === "archived" && !f.archived) return false;
			if (app === ANY_APP && f.appName) return false;
			if (app && app !== ANY_APP && f.appName !== app) return false;
			if (!q) return true;
			return f.key.toLowerCase().includes(q) || f.name.toLowerCase().includes(q) || f.description.toLowerCase().includes(q);
		});
	}, [flags, search, app, state]);

	/** Sends one change and says what happened; a change that waits for approval says so. */
	const send = async (url: string, body: Record<string, unknown>, done: string) => {
		try {
			const { submitted } = await flagChange(url, "POST", body);
			toast.success(submitted ? m.CHANGE_SUBMITTED_TOAST : done, { id: "flags" });
			if (submitted) notifyChangeControl();
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.FLAGS_SAVE_FAILED, { id: "flags" });
		}
	};

	const askToggle = (flag: FlagView, on: boolean) =>
		setConfirm({
			title: on ? m.FLAGS_TURN_ON_TITLE(flag.key) : m.FLAGS_TURN_OFF_TITLE(flag.key),
			description: on ? m.FLAGS_TURN_ON_HELP : m.FLAGS_TURN_OFF_HELP,
			confirmLabel: on ? m.FLAGS_TURN_ON : m.FLAGS_TURN_OFF,
			destructive: !on,
			run: (comment) => send(flagUrl(flag.id, "toggle"), withComment({ on }, comment), on ? m.FLAGS_ON_TOAST : m.FLAGS_OFF_TOAST),
		});

	const askArchive = (flag: FlagView, archived: boolean) =>
		setConfirm({
			title: archived ? m.FLAGS_ARCHIVE_TITLE(flag.key) : m.FLAGS_RESTORE_TITLE(flag.key),
			description: archived ? m.FLAGS_ARCHIVE_HELP : m.FLAGS_RESTORE_HELP,
			confirmLabel: archived ? m.FLAGS_ARCHIVE : m.FLAGS_RESTORE,
			destructive: archived,
			run: (comment) => send(flagUrl(flag.id, "archive"), withComment({ archived }, comment), archived ? m.FLAGS_ARCHIVED_TOAST : m.FLAGS_RESTORED_TOAST),
		});

	const askRevert = (flag: FlagView, version: number) => {
		setHistory(null);
		setConfirm({
			title: m.FLAGS_REVERT_TITLE(flag.key, version),
			description: m.FLAGS_REVERT_HELP,
			confirmLabel: m.FLAGS_REVERT,
			run: (comment) => send(flagUrl(flag.id, "revert"), withComment({ version }, comment), m.FLAGS_REVERTED_TOAST),
		});
	};

	const rolloutSummary = (flag: FlagView) => {
		const rules = flag.rules.length;
		const rollout = "rollout" in flag.fallthrough;
		return [rules ? m.FLAGS_RULE_COUNT(rules) : null, rollout ? m.FLAGS_FALLTHROUGH_ROLLOUT : null].filter(Boolean).join(" · ") || m.FLAGS_NO_TARGETING;
	};

	const list = () => {
		if (load.state === "loading") return <Loading />;
		if (load.state === "forbidden") return <Forbidden message={load.message} />;
		if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
		if (!flags.length)
			return (
				<Empty
					action={
						canManage ? (
							<Button size="sm" onClick={() => setEditing({ flag: null })}>
								<Plus className="mr-1 size-3.5" aria-hidden />
								{m.FLAGS_NEW}
							</Button>
						) : undefined
					}
				>
					{m.FLAGS_EMPTY}
				</Empty>
			);
		if (!shown.length) return <Empty>{m.FLAGS_EMPTY_FILTERED}</Empty>;
		return (
			<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
				<table className="w-full text-left text-sm">
					<thead>
						<tr>
							<th className={TH}>{m.FLAGS_COLUMN_FLAG}</th>
							<th className={TH}>{m.FLAGS_COLUMN_STATE}</th>
							<th className={TH}>{m.FLAGS_COLUMN_TYPE}</th>
							<th className={TH}>{m.FLAGS_COLUMN_TARGETING}</th>
							<th className={TH}>{m.FLAGS_COLUMN_APP}</th>
							<th className={TH}>{m.FLAGS_COLUMN_UPDATED}</th>
							<th className={TH}>
								<span className="sr-only">{m.ACTIONS}</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{shown.map((flag) => (
							<tr key={flag.id} className="border-t border-stone-200 dark:border-stone-800">
								<td className={TD}>
									<div className="font-medium text-stone-900 dark:text-stone-100">{flag.name}</div>
									<code className="text-xs text-stone-500 dark:text-stone-400">{flag.key}</code>
									{flag.description ? <div className="max-w-md truncate text-xs text-stone-500 dark:text-stone-400">{flag.description}</div> : null}
								</td>
								<td className={TD}>
									{flag.archived ? (
										<span className="text-xs text-stone-500 dark:text-stone-400">{m.FLAGS_STATE_ARCHIVED}</span>
									) : (
										<label className="inline-flex items-center gap-2">
											<Switch checked={flag.on} disabled={!canManage} onCheckedChange={(on) => askToggle(flag, on)} aria-label={m.FLAGS_TOGGLE_LABEL(flag.key)} />
											<span className="text-xs text-stone-600 dark:text-stone-300">{flag.on ? m.FLAGS_STATE_ON : m.FLAGS_STATE_OFF}</span>
										</label>
									)}
								</td>
								<td className={`${TD} text-xs`}>{m.FLAGS_TYPE_LABELS[flag.type] || flag.type}</td>
								<td className={`${TD} text-xs`}>{rolloutSummary(flag)}</td>
								<td className={`${TD} text-xs`}>{flag.appName || m.FLAGS_EVERY_APP}</td>
								<td className={`${TD} whitespace-nowrap text-xs`}>
									{when(flag.updatedAt)} · {m.FLAGS_HISTORY_VERSION(flag.version)}
								</td>
								<td className={`${TD} whitespace-nowrap`}>
									<div className="flex items-center gap-1">
										{canManage && !flag.archived ? (
											<Button size="icon" variant="ghost" aria-label={m.FLAGS_EDIT_LABEL(flag.key)} onClick={() => setEditing({ flag })}>
												<Pencil className="size-4" aria-hidden />
											</Button>
										) : null}
										<Button size="icon" variant="ghost" aria-label={m.FLAGS_VARIANTS_LABEL(flag.key)} onClick={() => setVariants(flag)}>
											<BarChart3 className="size-4" aria-hidden />
										</Button>
										<Button size="icon" variant="ghost" aria-label={m.FLAGS_HISTORY_LABEL(flag.key)} onClick={() => setHistory(flag)}>
											<History className="size-4" aria-hidden />
										</Button>
										{canManage ? (
											<Button
												size="icon"
												variant="ghost"
												aria-label={flag.archived ? m.FLAGS_RESTORE_LABEL(flag.key) : m.FLAGS_ARCHIVE_LABEL(flag.key)}
												onClick={() => askArchive(flag, !flag.archived)}
											>
												{flag.archived ? <ArchiveRestore className="size-4" aria-hidden /> : <Archive className="size-4" aria-hidden />}
											</Button>
										) : null}
									</div>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		);
	};

	return (
		<div className="flex h-full w-full flex-col">
			<FeaturePageHeader
				eyebrow={m.NAV_GROUP_BUILD}
				title={m.FLAGS_TITLE}
				description={m.FLAGS_DESCRIPTION}
				icon={<ToggleRight className="size-4" />}
				actions={
					canManage && section === "flags" ? (
						<Button size="sm" className="h-8" onClick={() => setEditing({ flag: null })}>
							<Plus className="mr-1 size-3.5" aria-hidden />
							{m.FLAGS_NEW}
						</Button>
					) : null
				}
			/>
			<div role="tablist" aria-label={m.FLAGS_SECTIONS_LABEL} className="flex flex-wrap gap-1 border-b border-stone-200 px-4 pt-2 dark:border-stone-800">
				{FLAG_SECTIONS.map((s) => (
					<button
						key={s}
						type="button"
						role="tab"
						aria-selected={section === s}
						className={`rounded-t-md px-3 py-1.5 text-xs font-medium ${section === s ? "border-b-2 border-stone-900 text-stone-900 dark:border-stone-100 dark:text-stone-100" : "text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200"}`}
						onClick={() => setSection(s)}
					>
						{m.FLAGS_SECTION_LABELS[s]}
					</button>
				))}
			</div>
			{/* SHIELD: from a tab that needs a flag, "Create a flag" opens the Flags tab's editor. */}
			{section !== "flags" ? (
				<div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
					<ChangeControlBanner />
					{section === "segments" ? <SegmentsPanel commentMode={commentMode} /> : null}
					{section === "schedules" ? <SchedulesPanel flags={flags} commentMode={commentMode} onCreateFlag={createFlag} /> : null}
					{section === "automations" ? <AutomationsPanel flags={flags} commentMode={commentMode} onCreateFlag={createFlag} /> : null}
					{section === "experiments" ? <ExperimentsPanel flags={flags} onCreateFlag={createFlag} /> : null}
				</div>
			) : null}
			<div className={`${section === "flags" ? "flex" : "hidden"} flex-wrap items-center gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800`}>
				<Input aria-label={m.FLAGS_SEARCH} placeholder={m.FLAGS_SEARCH} className="h-8 w-56" value={search} onChange={(e) => setSearch(e.target.value)} />
				<select aria-label={m.FLAGS_FILTER_STATE} className={FILTER} value={state} onChange={(e) => setState(e.target.value as StateFilter)}>
					<option value="active">{m.FLAGS_FILTER_ACTIVE}</option>
					<option value="on">{m.FLAGS_STATE_ON}</option>
					<option value="off">{m.FLAGS_STATE_OFF}</option>
					<option value="archived">{m.FLAGS_STATE_ARCHIVED}</option>
					<option value="all">{m.FLAGS_FILTER_ALL}</option>
				</select>
				<select aria-label={m.FLAGS_FILTER_APP} className={FILTER} value={app} onChange={(e) => setApp(e.target.value)} disabled={!apps.length}>
					<option value="">{m.FLAGS_FILTER_ALL_APPS}</option>
					<option value={ANY_APP}>{m.FLAGS_EVERY_APP}</option>
					{apps.map((a) => (
						<option key={a} value={a}>
							{a}
						</option>
					))}
				</select>
			</div>
			{section === "flags" ? (
				<div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
					<ChangeControlBanner />
					{load.state === "ready" && !canManage ? <ReadOnlyNote /> : null}
					{list()}
				</div>
			) : null}
			<VariantsDialog flag={variants} onClose={() => setVariants(null)} />
			<FlagEditor open={!!editing} flag={editing?.flag ?? null} commentMode={commentMode} onClose={() => setEditing(null)} onSaved={reload} />
			{history ? <FlagHistory flag={history} onClose={() => setHistory(null)} onRevert={(version) => askRevert(history, version)} /> : null}
			<ConfirmChange pending={confirm} commentMode={commentMode} onClose={() => setConfirm(null)} />
		</div>
	);
}
