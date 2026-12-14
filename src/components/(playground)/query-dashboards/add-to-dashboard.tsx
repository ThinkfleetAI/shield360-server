"use client";

// SHIELD: query dashboards — "Add to dashboard" from a workspace's Query page:
// the queries and formulas on the page become a panel on one of the
// workspace's dashboards the person can edit, or on a new one. The link
// afterwards is the workspace's own dashboards page, passed in by its page.

import { useEffect, useState } from "react";
import { SlideoutMenu } from "@/components/application/slideout-menus/slideout-menu";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { RadioButton, RadioGroup } from "@/components/base/radio-buttons/radio-buttons";
import { Select } from "@/components/base/select/select";
import getMessage from "@/constants/messages";
import { DEFAULT_OPTIONS, GRID, QUERY_VIZ_TYPES, type Panel, type PanelQuery, type VizType } from "@/lib/query-dashboards/definition";
import type { WorkspaceId } from "@/lib/workspaces/catalog";
import { appendPanel, createDashboard, listDashboards, type DashboardSummary } from "./api";

const NEW = "__new__";

export default function AddToDashboard({ workspace, dashboardsPath, query, onClose }: { workspace: WorkspaceId; dashboardsPath: string; query: PanelQuery; onClose: () => void }) {
	const m = getMessage();
	const [state, setState] = useState<{ status: "loading" } | { status: "error"; message: string } | { status: "ready"; dashboards: DashboardSummary[]; canEdit: boolean; canCreate: boolean }>({ status: "loading" });
	const [target, setTarget] = useState<string>(NEW);
	const [newTitle, setNewTitle] = useState("");
	const [title, setTitle] = useState("");
	const [viz, setViz] = useState<VizType>("timeseries");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [done, setDone] = useState<{ id: string; title: string } | null>(null);

	useEffect(() => {
		let live = true;
		listDashboards(workspace).then((res) => {
			if (!live) return;
			if (!res.ok) return setState({ status: "error", message: res.err });
			setState({ status: "ready", ...res.data });
			if (res.data.canEdit && res.data.dashboards.length) setTarget(res.data.dashboards[0].id);
		});
		return () => {
			live = false;
		};
	}, [workspace]);

	const panel: Panel = { id: "p-added", title: title.trim(), description: "", type: "query", viz, query, options: { ...DEFAULT_OPTIONS }, timeOverride: null, grid: { x: 0, y: 0, w: GRID.defaultW, h: GRID.defaultH } };

	const submit = async () => {
		setError(null);
		if (target === NEW && !newTitle.trim()) return setError(m.QD_TITLE_REQUIRED);
		setBusy(true);
		const res =
			target === NEW
				? await createDashboard(workspace, { title: newTitle.trim(), definition: { version: 1, time: "1h", panels: [panel], variables: [] } })
				: await appendPanel(workspace, target, panel);
		setBusy(false);
		if (!res.ok) return setError(res.err);
		setDone({ id: res.data.id, title: res.data.title });
	};

	const canEdit = state.status === "ready" && state.canEdit;
	const canCreate = state.status === "ready" && state.canCreate;

	return (
		<SlideoutMenu isOpen isDismissable onOpenChange={(open) => (open ? undefined : onClose())} className="max-w-md" dialogClassName="gap-4" aria-label={m.QD_ADD_TO_DASHBOARD}>
			<SlideoutMenu.Header onClose={onClose} closeLabel={m.QD_CLOSE} className="pr-12">
				<h2 className="text-md font-semibold text-text-primary">{m.QD_ADD_TO_DASHBOARD}</h2>
				<p className="mt-1 text-sm text-tertiary">{m.QD_ADD_TO_DASHBOARD_HINT}</p>
			</SlideoutMenu.Header>
			<SlideoutMenu.Content className="gap-4">
				{done ? (
					<div role="status" className="flex flex-col gap-3">
						<p className="text-sm text-text-primary">{m.QD_ADDED(done.title)}</p>
						<Button size="sm" color="primary" href={`${dashboardsPath}?board=${encodeURIComponent(done.id)}`}>
							{m.QD_OPEN_DASHBOARD}
						</Button>
					</div>
				) : state.status === "loading" ? (
					<p role="status" className="text-sm text-tertiary">
						{m.QD_LOADING}
					</p>
				) : state.status === "error" ? (
					<p role="alert" className="text-sm text-error-primary">
						{state.message}
					</p>
				) : !canEdit && !canCreate ? (
					<p className="text-sm text-tertiary">{m.QD_ADD_NOT_ALLOWED}</p>
				) : (
					<>
						<Input size="sm" label={m.QD_PANEL_TITLE} value={title} onChange={setTitle} maxLength={120} />
						<Select size="sm" label={m.QD_VISUALIZATION} selectedKey={viz} onSelectionChange={(k) => k && setViz(String(k) as VizType)} items={QUERY_VIZ_TYPES.map((v) => ({ id: v, label: m.QD_VIZ_LABEL[v] }))}>
							{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
						</Select>
						<RadioGroup aria-label={m.QD_ADD_TARGET} value={target} onChange={setTarget} size="sm">
							{canEdit ? state.dashboards.map((d) => <RadioButton key={d.id} value={d.id} label={d.title} hint={m.QD_PANEL_COUNT(d.panels)} />) : null}
							{canCreate ? <RadioButton value={NEW} label={m.QD_ADD_TO_NEW} /> : null}
						</RadioGroup>
						{target === NEW ? <Input size="sm" label={m.QD_DASHBOARD_TITLE} value={newTitle} onChange={setNewTitle} maxLength={120} isRequired /> : null}
						{error ? (
							<p role="alert" className="text-sm text-error-primary">
								{error}
							</p>
						) : null}
					</>
				)}
			</SlideoutMenu.Content>
			<SlideoutMenu.Footer className="flex justify-end gap-2">
				<Button size="sm" color="secondary" onPress={onClose}>
					{done ? m.QD_CLOSE : m.QD_CANCEL}
				</Button>
				{done ? null : (
					<Button size="sm" color="primary" isLoading={busy} isDisabled={state.status !== "ready" || (!canEdit && !canCreate)} onPress={submit}>
						{m.QD_ADD}
					</Button>
				)}
			</SlideoutMenu.Footer>
		</SlideoutMenu>
	);
}
