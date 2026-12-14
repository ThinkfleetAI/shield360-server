"use client";

// SHIELD: query dashboards — one panel: its header (title, time override,
// actions in edit mode) and its body in each state: loading, the chart, no
// data, refused by plan (402) or role (403), rate limited, failed.

import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, Copy, GripVertical, Lock, MoreVertical, Pencil, RefreshCw, ShieldOff, SquarePen, Trash2 } from "lucide-react";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Dropdown } from "@/components/base/dropdown/dropdown";
import { Input } from "@/components/base/input/input";
import getMessage from "@/constants/messages";
import { encodePanelQueryParam, vizChoicesFor, type Panel, type VizType } from "@/lib/query-dashboards/definition";
import Link from "next/link";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import type { PanelState } from "@/lib/query-dashboards/loading";
import { RANGE_IDS, type RangeId } from "@/lib/query-dashboards/time";
import PanelViz from "./panel-viz";

export const DRAG_HANDLE_CLASS = "qd-drag-handle";

export type PanelActions = {
	onEditQuery: () => void;
	onRename: (title: string) => void;
	onDuplicate: () => void;
	onDelete: () => void;
	onViz: (viz: VizType) => void;
	onTime: (range: RangeId | null) => void;
	onNudge: (key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", resize: boolean) => void;
};

export function PanelBody({ panel, state, retry }: { panel: Panel; state: PanelState; retry: () => void }) {
	const m = getMessage();
	if (state.status === "idle" || state.status === "loading") {
		return (
			<div role="status" aria-live="polite" className="flex h-full items-center justify-center">
				<span className="h-full w-full animate-pulse rounded-md bg-bg-secondary" />
				<span className="sr-only">{m.QD_PANEL_LOADING}</span>
			</div>
		);
	}
	if (state.status === "ready") return <PanelViz panel={panel} data={state.data} />;
	if (state.status === "not_in_plan" || state.status === "no_access") {
		const Icon = state.status === "not_in_plan" ? Lock : ShieldOff;
		return (
			<div className="flex h-full flex-col items-center justify-center gap-1 px-4 text-center">
				<Icon aria-hidden="true" className="size-5 text-fg-quaternary" />
				<p className="text-sm font-medium text-text-secondary">{state.status === "not_in_plan" ? m.QD_NOT_IN_PLAN : m.QD_NO_ACCESS}</p>
				<p className="text-xs text-tertiary">{state.message}</p>
			</div>
		);
	}
	return (
		<div role="alert" className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
			<p className="text-sm font-medium text-text-secondary">{state.status === "rate_limited" ? m.QD_RATE_LIMITED : m.QD_PANEL_FAILED}</p>
			<p className="text-xs text-tertiary">
				{state.status === "error" && state.ref ? `${state.ref}: ` : ""}
				{state.message}
			</p>
			<Button size="xs" color="secondary" iconLeading={RefreshCw} onPress={retry}>
				{m.QD_RETRY}
			</Button>
		</div>
	);
}

function RenameField({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
	const m = getMessage();
	const [value, setValue] = useState(title);
	return (
		<Input
			size="sm"
			aria-label={m.QD_PANEL_TITLE}
			value={value}
			onChange={setValue}
			autoFocus
			onBlur={() => onDone(value.trim())}
			onKeyDown={(e) => {
				if (e.key === "Enter") onDone(value.trim());
				if (e.key === "Escape") onDone(null);
			}}
			maxLength={120}
			className="min-w-0 flex-1"
		/>
	);
}

export default function PanelCard({
	panel,
	state,
	retry,
	editing,
	actions,
	highlighted,
	body,
}: {
	panel: Panel;
	state: PanelState;
	retry: () => void;
	editing: boolean;
	actions: PanelActions;
	/** The panel a save error named. */
	highlighted?: boolean;
	/** SHIELD: more panel types — a text or list panel's own body instead of the query answer. */
	body?: ReactNode;
}) {
	const m = getMessage();
	const [renaming, setRenaming] = useState(false);
	const title = panel.title || m.QD_PANEL_UNTITLED;
	// SHIELD: drill-down (E17) — the panel's query, opened in this workspace's Query page to explore further.
	const inWorkspace = useWorkspaceHref();
	const queryPage = inWorkspace("/telemetry/query") ?? inWorkspace("/security/query") ?? inWorkspace("/finance/query") ?? inWorkspace("/compliance/query");
	const openInQuery = queryPage && panel.type === "query" && panel.query.queries.length ? `${queryPage}?${new URLSearchParams({ panel: encodePanelQueryParam(panel.query) }).toString()}` : null;

	const onHandleKey = (e: KeyboardEvent) => {
		if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown") {
			e.preventDefault();
			actions.onNudge(e.key, e.shiftKey);
		}
	};

	const onMenu = (key: string) => {
		if (key === "edit") actions.onEditQuery();
		else if (key === "rename") setRenaming(true);
		else if (key === "duplicate") actions.onDuplicate();
		else if (key === "delete") actions.onDelete();
		else if (key.startsWith("viz-")) actions.onViz(key.slice(4) as VizType);
		else if (key.startsWith("time-")) actions.onTime(key === "time-dashboard" ? null : (key.slice(5) as RangeId));
	};

	return (
		<section
			aria-label={title}
			className={`flex h-full min-h-0 flex-col rounded-xl bg-bg-primary ring-1 ${highlighted ? "ring-2 ring-error-500" : "ring-border-secondary"} ${editing ? "shadow-xs" : ""}`}
		>
			<header className="flex min-h-10 items-center gap-1.5 px-3 pt-2">
				{editing ? (
					<button
						type="button"
						className={`${DRAG_HANDLE_CLASS} -ml-1 cursor-grab rounded-md p-1 text-fg-quaternary outline-focus-ring hover:bg-bg-secondary focus-visible:outline-2 active:cursor-grabbing`}
						aria-label={m.QD_MOVE_HANDLE(title)}
						title={m.QD_MOVE_HINT}
						onKeyDown={onHandleKey}
					>
						<GripVertical aria-hidden="true" className="size-4" />
					</button>
				) : null}
				{renaming ? (
					<RenameField
						title={panel.title}
						onDone={(next) => {
							setRenaming(false);
							if (next !== null && next !== panel.title) actions.onRename(next);
						}}
					/>
				) : (
					<h3 className={`min-w-0 flex-1 truncate text-sm font-semibold text-text-primary ${editing ? DRAG_HANDLE_CLASS : ""}`} title={panel.description || title}>
						{title}
					</h3>
				)}
				{panel.timeOverride ? (
					<Badge size="sm" color="gray">
						{m.QE_RANGE_LABEL[panel.timeOverride]}
					</Badge>
				) : null}
				{editing ? (
					<Dropdown.Root>
						<Button size="xs" color="tertiary" iconLeading={MoreVertical} aria-label={m.QD_PANEL_MENU(title)} />
						<Dropdown.Popover className="w-60">
							<Dropdown.Menu onAction={(key) => onMenu(String(key))} aria-label={m.QD_PANEL_MENU(title)}>
								<Dropdown.Section>
									<Dropdown.Item id="edit" icon={SquarePen} label={m.QD_EDIT_QUERY} />
									<Dropdown.Item id="rename" icon={Pencil} label={m.QD_RENAME} />
									<Dropdown.Item id="duplicate" icon={Copy} label={m.QD_DUPLICATE} />
								</Dropdown.Section>
								<Dropdown.Separator />
								<Dropdown.Section aria-label={m.QD_VISUALIZATION}>
									<Dropdown.SectionHeader className="px-4 pt-1.5 pb-1 text-xs font-semibold text-tertiary">{m.QD_VISUALIZATION}</Dropdown.SectionHeader>
									{vizChoicesFor(panel.type).map((viz) => (
										<Dropdown.Item key={viz} id={`viz-${viz}`} label={m.QD_VIZ_LABEL[viz]} icon={viz === panel.viz ? Check : undefined} />
									))}
								</Dropdown.Section>
								<Dropdown.Separator />
								<Dropdown.Section aria-label={m.QD_TIME_OVERRIDE}>
									<Dropdown.SectionHeader className="px-4 pt-1.5 pb-1 text-xs font-semibold text-tertiary">{m.QD_TIME_OVERRIDE}</Dropdown.SectionHeader>
									<Dropdown.Item id="time-dashboard" label={m.QD_TIME_DASHBOARD} icon={panel.timeOverride === null ? Check : undefined} />
									{RANGE_IDS.map((r) => (
										<Dropdown.Item key={r} id={`time-${r}`} label={m.QE_RANGE_LABEL[r]} icon={panel.timeOverride === r ? Check : undefined} />
									))}
								</Dropdown.Section>
								<Dropdown.Separator />
								<Dropdown.Section>
									<Dropdown.Item id="delete" icon={Trash2} label={m.QD_DELETE_PANEL} />
								</Dropdown.Section>
							</Dropdown.Menu>
						</Dropdown.Popover>
					</Dropdown.Root>
				) : openInQuery ? (
					<Link href={openInQuery} className="shrink-0 text-xs font-medium text-brand-secondary hover:underline" aria-label={m.QD_OPEN_IN_QUERY_FOR(title)}>
						{m.QD_OPEN_IN_QUERY}
					</Link>
				) : null}
			</header>
			<div className="min-h-0 flex-1 px-3 pt-1 pb-3">
				{body ?? <PanelBody panel={panel} state={state} retry={retry} />}
			</div>
		</section>
	);
}
