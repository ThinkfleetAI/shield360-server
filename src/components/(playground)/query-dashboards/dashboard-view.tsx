"use client";

// SHIELD: query dashboards — one dashboard: view it, or switch to edit mode to
// move and resize panels on the grid (drag with the mouse, or the grip with
// the arrow keys; Shift resizes), add, duplicate, rename and delete panels,
// change a panel's visualization or time range in place, define variables,
// undo the last change, and save. Leaving with unsaved changes asks first.
//
// Panels load through one queue for the page (two at a time) and each shows
// its own state: a panel whose source the viewer does not hold says so, and
// the others still render.

import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Responsive, WidthProvider, type Layout } from "react-grid-layout";
import { ArrowLeft, MoreVertical, Pencil, Plus, RefreshCw, Save, Trash2, Undo2, Variable } from "lucide-react";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Dropdown } from "@/components/base/dropdown/dropdown";
import { Input } from "@/components/base/input/input";
import { Select } from "@/components/base/select/select";
import getMessage from "@/constants/messages";
import {
	DEFAULT_OPTIONS,
	GRID,
	applyLayout,
	duplicatePanel,
	newPanelId,
	nudge,
	placeBelow,
	rowToQuery,
	type DashboardDefinition,
	type Panel,
} from "@/lib/query-dashboards/definition";
import { createRequestQueue, type RequestQueue } from "@/lib/query-dashboards/loading";
import { RANGE_IDS, type RangeId } from "@/lib/query-dashboards/time";
import type { QdVariable, VariableSelection } from "@/lib/query-dashboards/variables";
import type { WorkspaceId } from "@/lib/workspaces/catalog";
import { defaultBuilder, type CatalogSource } from "../query/query-editor";
import { deleteDashboard, saveDashboard, type DashboardView as StoredDashboard } from "./api";
import ConfirmDialog from "./confirm-dialog";
import PanelCard, { DRAG_HANDLE_CLASS } from "./panel-card";
import PanelEditor from "./panel-editor";
import { ListPanel, TextPanel } from "./panel-content";
import { usePanelData } from "./use-panel-data";
import { VariablesBar, VariablesEditor, useVariableOptions } from "./variables";

const ResponsiveGrid = WidthProvider(Responsive);
const BREAKPOINTS = { lg: 900, sm: 0 };
const COLS = { lg: GRID.cols, sm: 1 };
const MAX_UNDO = 50;

type Doc = { title: string; description: string; definition: DashboardDefinition };

const docOf = (d: StoredDashboard): Doc => ({ title: d.title, description: d.description, definition: d.definition });
const same = (a: Doc, b: Doc) => JSON.stringify(a) === JSON.stringify(b);

function PanelSlot({
	panel,
	range,
	variables,
	selection,
	options,
	refreshKey,
	queue,
	editing,
	highlighted,
	actions,
}: {
	panel: Panel;
	range: RangeId;
	variables: readonly QdVariable[];
	selection: VariableSelection;
	options: Record<string, readonly string[]>;
	refreshKey: number;
	queue: RequestQueue;
	editing: boolean;
	highlighted: boolean;
	actions: Parameters<typeof PanelCard>[0]["actions"];
}) {
	// SHIELD: more panel types — text and list panels send no engine query.
	const { state, retry } = usePanelData({ query: panel.query, range: panel.timeOverride ?? range, variables, selection, options, refreshKey, queue, enabled: panel.type === "query" });
	const body =
		panel.type === "text" ? <TextPanel panel={panel} /> : panel.type === "list" ? <ListPanel panel={panel} range={panel.timeOverride ?? range} refreshKey={refreshKey} queue={queue} /> : undefined;
	return <PanelCard panel={panel} state={state} retry={retry} editing={editing} actions={actions} highlighted={highlighted} body={body} />;
}

export default function DashboardView({
	workspace,
	dashboard,
	canEdit,
	canDelete,
	sources,
	onBack,
	onDeleted,
}: {
	workspace: WorkspaceId;
	dashboard: StoredDashboard;
	canEdit: boolean;
	canDelete: boolean;
	sources: CatalogSource[];
	onBack: () => void;
	onDeleted: () => void;
}) {
	const m = getMessage();
	const queue = useMemo(() => createRequestQueue(), []);
	const [saved, setSaved] = useState<StoredDashboard>(dashboard);
	const [doc, setDoc] = useState<Doc>(() => docOf(dashboard));
	const [history, setHistory] = useState<Doc[]>([]);
	const [editing, setEditing] = useState(false);
	const [range, setRange] = useState<RangeId>(dashboard.definition.time);
	const [selection, setSelection] = useState<VariableSelection>({});
	const [refreshKey, setRefreshKey] = useState(0);
	const [editor, setEditor] = useState<{ panel: Panel; isNew: boolean } | null>(null);
	const [variablesOpen, setVariablesOpen] = useState(false);
	const [confirm, setConfirm] = useState<null | { kind: "discard"; then: () => void } | { kind: "delete" }>(null);
	const [saving, setSaving] = useState(false);
	const [notice, setNotice] = useState<{ tone: "error" | "success"; message: string; panel?: string } | null>(null);
	const [breakpoint, setBreakpoint] = useState<"lg" | "sm">("lg");

	const dirty = !same(doc, docOf(saved));
	const panels = doc.definition.panels;
	const variables = doc.definition.variables;
	const variableOptions = useVariableOptions(variables, queue, refreshKey);

	const docRef = useRef(doc);
	docRef.current = doc;
	const historyRef = useRef(history);
	historyRef.current = history;

	/** A change that can be undone. */
	const commit = useCallback((update: (d: Doc) => Doc) => {
		const current = docRef.current;
		const next = update(current);
		if (same(next, current)) return;
		docRef.current = next;
		setHistory((h) => [...h.slice(-(MAX_UNDO - 1)), current]);
		setDoc(next);
		setNotice(null);
	}, []);
	const setPanels = useCallback((update: (panels: Panel[]) => Panel[]) => commit((d) => ({ ...d, definition: { ...d.definition, panels: update(d.definition.panels) } })), [commit]);

	const undo = useCallback(() => {
		const h = historyRef.current;
		if (!h.length) return;
		const previous = h[h.length - 1];
		docRef.current = previous;
		historyRef.current = h.slice(0, -1);
		setHistory(historyRef.current);
		setDoc(previous);
	}, []);

	// Undo from the keyboard, outside text fields.
	useEffect(() => {
		if (!editing) return;
		const onKey = (e: KeyboardEvent) => {
			if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || e.shiftKey) return;
			const target = e.target as HTMLElement | null;
			if (target?.closest("input, textarea, [contenteditable=true], .monaco-editor")) return;
			if (editor || variablesOpen) return;
			e.preventDefault();
			undo();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [editing, editor, variablesOpen, undo]);

	// Unsaved changes: the browser asks before closing or reloading, and links on the page ask first.
	const dirtyRef = useRef(dirty);
	dirtyRef.current = dirty;
	useEffect(() => {
		const beforeUnload = (e: BeforeUnloadEvent) => {
			if (!dirtyRef.current) return;
			e.preventDefault();
			e.returnValue = "";
		};
		const onClick = (e: MouseEvent) => {
			if (!dirtyRef.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
			const anchor = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
			if (!anchor || anchor.target === "_blank" || anchor.origin !== window.location.origin) return;
			if (!window.confirm(m.QD_DISCARD_BODY)) {
				e.preventDefault();
				e.stopPropagation();
			}
		};
		window.addEventListener("beforeunload", beforeUnload);
		document.addEventListener("click", onClick, true);
		return () => {
			window.removeEventListener("beforeunload", beforeUnload);
			document.removeEventListener("click", onClick, true);
		};
	}, [m.QD_DISCARD_BODY]);

	const guarded = (then: () => void) => (dirty ? setConfirm({ kind: "discard", then }) : then());

	const discard = () => {
		setDoc(docOf(saved));
		setHistory([]);
		setNotice(null);
	};

	const save = async () => {
		setSaving(true);
		setNotice(null);
		const res = await saveDashboard(workspace, saved.id, { ...doc, version: saved.version });
		setSaving(false);
		if (!res.ok) {
			setNotice({ tone: "error", message: res.status === 409 ? m.QD_CONFLICT : res.err, panel: res.panel });
			return;
		}
		setSaved(res.data);
		setDoc(docOf(res.data));
		setHistory([]);
		setNotice({ tone: "success", message: m.QD_SAVED });
	};

	const remove = async () => {
		setConfirm(null);
		const res = await deleteDashboard(workspace, saved.id);
		if (!res.ok) return setNotice({ tone: "error", message: res.err });
		dirtyRef.current = false;
		onDeleted();
	};

	const newPanel = (): Panel => {
		const first = defaultBuilder(sources[0], range);
		return {
			id: newPanelId(panels.map((p) => p.id)),
			title: "",
			description: "",
			type: "query",
			viz: "timeseries",
			query: { queries: [rowToQuery({ name: "A", mode: "builder", expr: "", builder: first, hidden: false })], formulas: [] },
			options: { ...DEFAULT_OPTIONS },
			timeOverride: null,
			grid: placeBelow(panels),
		};
	};

	const actionsFor = (panel: Panel) => ({
		onEditQuery: () => setEditor({ panel, isNew: false }),
		onRename: (title: string) => setPanels((ps) => ps.map((p) => (p.id === panel.id ? { ...p, title } : p))),
		onDuplicate: () =>
			setPanels((ps) => {
				const copy = duplicatePanel(ps, panel.id, m.QD_COPY_OF);
				return copy ? [...ps, copy] : ps;
			}),
		onDelete: () => setPanels((ps) => ps.filter((p) => p.id !== panel.id)),
		onViz: (viz: Panel["viz"]) => setPanels((ps) => ps.map((p) => (p.id === panel.id ? { ...p, viz } : p))),
		onTime: (timeOverride: RangeId | null) => setPanels((ps) => ps.map((p) => (p.id === panel.id ? { ...p, timeOverride } : p))),
		onNudge: (key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", resize: boolean) => setPanels((ps) => ps.map((p) => (p.id === panel.id ? { ...p, grid: nudge(p.grid, key, resize) } : p))),
	});

	const layouts = useMemo(() => {
		const lg = panels.map((p) => ({ i: p.id, ...p.grid, minW: GRID.minW, minH: GRID.minH, maxH: GRID.maxH }));
		let y = 0;
		const sm = [...panels]
			.sort((a, b) => a.grid.y - b.grid.y || a.grid.x - b.grid.x)
			.map((p) => {
				const item = { i: p.id, x: 0, y, w: 1, h: p.grid.h };
				y += p.grid.h;
				return item;
			});
		return { lg, sm };
	}, [panels]);

	const canArrange = editing && breakpoint === "lg";

	// The grid compacts panels upward; keep the draft in step without an undo step.
	const onLayoutChange = (layout: Layout[]) => {
		if (!canArrange) return;
		setDoc((d) => {
			const next = applyLayout(d.definition.panels, layout);
			return next.every((p, i) => p === d.definition.panels[i]) ? d : { ...d, definition: { ...d.definition, panels: next } };
		});
	};
	const onArranged = (layout: Layout[]) => {
		if (!canArrange) return;
		setPanels((ps) => applyLayout(ps, layout));
	};

	const changeRange = (next: RangeId) => {
		setRange(next);
		if (editing) commit((d) => ({ ...d, definition: { ...d.definition, time: next } }));
	};

	return (
		<div className="flex flex-col gap-4 p-4">
			<div className="flex flex-wrap items-start gap-3">
				<Button size="sm" color="tertiary" iconLeading={ArrowLeft} onPress={() => guarded(onBack)}>
					{m.QD_ALL_DASHBOARDS}
				</Button>
				<div className="min-w-0 flex-1">
					{editing ? (
						<div className="flex max-w-xl flex-col gap-2">
							<Input size="sm" aria-label={m.QD_DASHBOARD_TITLE} value={doc.title} onChange={(title) => commit((d) => ({ ...d, title }))} maxLength={120} />
							<Input size="sm" aria-label={m.QD_DASHBOARD_DESCRIPTION} placeholder={m.QD_DASHBOARD_DESCRIPTION} value={doc.description} onChange={(description) => commit((d) => ({ ...d, description }))} maxLength={500} />
						</div>
					) : (
						<>
							<h1 className="truncate text-lg font-semibold text-text-primary">{doc.title}</h1>
							{doc.description ? <p className="text-sm text-tertiary">{doc.description}</p> : null}
						</>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<div className="w-40">
						<Select size="sm" aria-label={m.QE_RANGE} selectedKey={range} onSelectionChange={(k) => k && changeRange(String(k) as RangeId)} items={RANGE_IDS.map((r) => ({ id: r, label: m.QE_RANGE_LABEL[r] }))}>
							{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
						</Select>
					</div>
					<Button size="sm" color="secondary" iconLeading={RefreshCw} aria-label={m.QD_REFRESH} onPress={() => setRefreshKey((k) => k + 1)} />
					{editing ? null : canEdit ? (
						<Button size="sm" color="secondary" iconLeading={Pencil} onPress={() => setEditing(true)}>
							{m.QD_EDIT}
						</Button>
					) : null}
					{!editing && canDelete ? (
						<Dropdown.Root>
							<Button size="sm" color="tertiary" iconLeading={MoreVertical} aria-label={m.QD_DASHBOARD_MENU} />
							<Dropdown.Popover className="w-56">
								<Dropdown.Menu aria-label={m.QD_DASHBOARD_MENU} onAction={(key) => key === "delete" && setConfirm({ kind: "delete" })}>
									<Dropdown.Item id="delete" icon={Trash2} label={m.QD_DELETE_DASHBOARD} />
								</Dropdown.Menu>
							</Dropdown.Popover>
						</Dropdown.Root>
					) : null}
				</div>
			</div>

			{editing ? (
				<div role="toolbar" aria-label={m.QD_EDIT_TOOLBAR} className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-xl bg-bg-primary p-2 ring-1 ring-border-secondary">
					<Button size="sm" color="secondary" iconLeading={Plus} isDisabled={panels.length >= 40 || !sources.length} onPress={() => setEditor({ panel: newPanel(), isNew: true })}>
						{m.QD_ADD_PANEL}
					</Button>
					<Button size="sm" color="secondary" iconLeading={Variable} onPress={() => setVariablesOpen(true)}>
						{m.QD_VARIABLES}
					</Button>
					<Button size="sm" color="tertiary" iconLeading={Undo2} isDisabled={!history.length} onPress={undo} aria-keyshortcuts="Control+Z Meta+Z">
						{m.QD_UNDO}
					</Button>
					<span className="text-xs text-tertiary">{breakpoint === "lg" ? m.QD_ARRANGE_HINT : m.QD_ARRANGE_WIDER}</span>
					<div className="ml-auto flex items-center gap-2">
						{dirty ? (
							<Badge size="sm" color="warning">
								{m.QD_UNSAVED}
							</Badge>
						) : null}
						<Button
							size="sm"
							color="secondary"
							onPress={() =>
								guarded(() => {
									discard();
									setEditing(false);
								})
							}
						>
							{dirty ? m.QD_DISCARD : m.QD_DONE}
						</Button>
						<Button size="sm" color="primary" iconLeading={Save} isLoading={saving} isDisabled={!dirty || !doc.title.trim()} onPress={save}>
							{m.QD_SAVE}
						</Button>
					</div>
				</div>
			) : null}

			{notice ? (
				<p role={notice.tone === "error" ? "alert" : "status"} className={`rounded-lg bg-bg-primary p-3 text-sm ring-1 ring-border-secondary ${notice.tone === "error" ? "text-error-primary" : "text-success-primary"}`}>
					{notice.message}
				</p>
			) : null}

			<VariablesBar variables={variables} options={variableOptions} selection={selection} onChange={setSelection} />

			{panels.length === 0 ? (
				<div className="flex flex-col items-center justify-center gap-3 rounded-xl bg-bg-primary px-6 py-16 text-center ring-1 ring-border-secondary">
					<p className="text-sm font-medium text-text-primary">{m.QD_NO_PANELS}</p>
					<p className="max-w-md text-sm text-tertiary">{canEdit ? m.QD_NO_PANELS_HINT : m.QD_NO_PANELS_READONLY}</p>
					{canEdit ? (
						<Button
							size="sm"
							color="primary"
							iconLeading={Plus}
							isDisabled={!sources.length}
							onPress={() => {
								setEditing(true);
								setEditor({ panel: newPanel(), isNew: true });
							}}
						>
							{m.QD_ADD_PANEL}
						</Button>
					) : null}
				</div>
			) : (
				<ResponsiveGrid
					className="-mx-2"
					layouts={layouts}
					breakpoints={BREAKPOINTS}
					cols={COLS}
					rowHeight={GRID.rowHeight}
					margin={[12, 12]}
					containerPadding={[8, 0]}
					isDraggable={canArrange}
					isResizable={canArrange}
					draggableHandle={`.${DRAG_HANDLE_CLASS}`}
					draggableCancel="input, textarea, [role=menu]"
					compactType="vertical"
					onBreakpointChange={(bp: string) => setBreakpoint(bp === "lg" ? "lg" : "sm")}
					onLayoutChange={(layout: Layout[]) => onLayoutChange(layout)}
					onDragStop={(layout: Layout[]) => onArranged(layout)}
					onResizeStop={(layout: Layout[]) => onArranged(layout)}
				>
					{panels.map((panel) => (
						<div key={panel.id}>
							<PanelSlot
								panel={panel}
								range={range}
								variables={variables}
								selection={selection}
								options={variableOptions}
								refreshKey={refreshKey}
								queue={queue}
								editing={editing}
								highlighted={notice?.panel === panel.id}
								actions={actionsFor(panel)}
							/>
						</div>
					))}
				</ResponsiveGrid>
			)}

			{editor ? (
				<PanelEditor
					workspace={workspace}
					sources={sources}
					panel={editor.panel}
					isNew={editor.isNew}
					range={range}
					variables={variables}
					selection={selection}
					options={variableOptions}
					queue={queue}
					onClose={() => setEditor(null)}
					onApply={(panel) => {
						setPanels((ps) => (editor.isNew ? [...ps, panel] : ps.map((p) => (p.id === panel.id ? panel : p))));
						setEditor(null);
					}}
				/>
			) : null}

			{variablesOpen ? (
				<VariablesEditor
					variables={variables}
					sources={sources}
					onClose={() => setVariablesOpen(false)}
					onApply={(next) => {
						commit((d) => ({ ...d, definition: { ...d.definition, variables: next } }));
						setVariablesOpen(false);
					}}
				/>
			) : null}

			{confirm?.kind === "discard" ? (
				<ConfirmDialog
					title={m.QD_DISCARD_TITLE}
					body={m.QD_DISCARD_BODY}
					confirmLabel={m.QD_DISCARD}
					cancelLabel={m.QD_KEEP_EDITING}
					destructive
					onCancel={() => setConfirm(null)}
					onConfirm={() => {
						const then = confirm.then;
						setConfirm(null);
						discard();
						dirtyRef.current = false;
						then();
					}}
				/>
			) : null}
			{confirm?.kind === "delete" ? (
				<ConfirmDialog
					title={m.QD_DELETE_TITLE}
					body={m.QD_DELETE_BODY(doc.title)}
					confirmLabel={m.QD_DELETE_DASHBOARD}
					cancelLabel={m.QD_CANCEL}
					destructive
					onCancel={() => setConfirm(null)}
					onConfirm={remove}
				/>
			) : null}
		</div>
	);
}
