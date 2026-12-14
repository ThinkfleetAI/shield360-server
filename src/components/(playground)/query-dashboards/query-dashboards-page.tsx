"use client";

// SHIELD: query dashboards — each workspace's Dashboards page: the list of the
// workspace's dashboards, and one dashboard when ?board=<id> names it. The
// page belongs to the workspace that renders it; the only links are its own
// path and its own Query page, both passed in by the workspace's page.

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { LayoutDashboard, Plus, Sparkles } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { SlideoutMenu } from "@/components/application/slideout-menus/slideout-menu";
import { Table } from "@/components/application/table/table";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import type { WorkspaceId } from "@/lib/workspaces/catalog";
import { useQueryCatalog } from "../query/query-editor";
import { createDashboard, getDashboard, listDashboards, type DashboardSummary, type DashboardView as StoredDashboard } from "./api";
import DashboardView from "./dashboard-view";

type ListState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; dashboards: DashboardSummary[]; canCreate: boolean; canEdit: boolean; canDelete: boolean };

function NewDashboard({ onCreate, onClose }: { onCreate: (title: string, description: string) => Promise<string | null>; onClose: () => void }) {
	const m = getMessage();
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const submit = async () => {
		if (!title.trim()) return setError(m.QD_TITLE_REQUIRED);
		setBusy(true);
		const err = await onCreate(title.trim(), description.trim());
		setBusy(false);
		if (err) setError(err);
	};
	return (
		<SlideoutMenu isOpen isDismissable onOpenChange={(open) => (open ? undefined : onClose())} className="max-w-md" dialogClassName="gap-4" aria-label={m.QD_NEW_DASHBOARD}>
			<SlideoutMenu.Header onClose={onClose} closeLabel={m.QD_CLOSE} className="pr-12">
				<h2 className="text-md font-semibold text-text-primary">{m.QD_NEW_DASHBOARD}</h2>
			</SlideoutMenu.Header>
			<SlideoutMenu.Content className="gap-4">
				<Input size="sm" label={m.QD_DASHBOARD_TITLE} value={title} onChange={setTitle} maxLength={120} autoFocus isRequired />
				<Input size="sm" label={m.QD_DASHBOARD_DESCRIPTION} value={description} onChange={setDescription} maxLength={500} />
				{error ? (
					<p role="alert" className="text-sm text-error-primary">
						{error}
					</p>
				) : null}
			</SlideoutMenu.Content>
			<SlideoutMenu.Footer className="flex justify-end gap-2">
				<Button size="sm" color="secondary" onPress={onClose}>
					{m.QD_CANCEL}
				</Button>
				<Button size="sm" color="primary" isLoading={busy} onPress={submit}>
					{m.QD_CREATE}
				</Button>
			</SlideoutMenu.Footer>
		</SlideoutMenu>
	);
}

function DashboardsPage({ workspace, path, queryPath }: { workspace: WorkspaceId; path: string; queryPath: string }) {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const boardId = params.get("board");
	const { sources, error: catalogError } = useQueryCatalog(workspace);
	const [list, setList] = useState<ListState>({ status: "loading" });
	const [board, setBoard] = useState<{ status: "loading" } | { status: "error"; message: string } | { status: "ready"; dashboard: StoredDashboard; canEdit: boolean; canDelete: boolean } | null>(null);
	const [creating, setCreating] = useState(false);
	const [starting, setStarting] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);

	const open = useCallback((id: string | null) => router.push(id ? `${path}?board=${encodeURIComponent(id)}` : path), [router, path]);

	const loadList = useCallback(async () => {
		setList({ status: "loading" });
		const res = await listDashboards(workspace);
		setList(res.ok ? { status: "ready", ...res.data } : { status: "error", message: res.err });
	}, [workspace]);

	useEffect(() => {
		if (boardId) {
			let live = true;
			setBoard({ status: "loading" });
			getDashboard(workspace, boardId).then((res) => {
				if (live) setBoard(res.ok ? { status: "ready", ...res.data } : { status: "error", message: res.err });
			});
			return () => {
				live = false;
			};
		}
		setBoard(null);
		loadList();
	}, [boardId, workspace, loadList]);

	const create = async (title: string, description: string) => {
		const res = await createDashboard(workspace, { title, description });
		if (!res.ok) return res.err;
		setCreating(false);
		open(res.data.id);
		return null;
	};

	const createStarter = async () => {
		setStarting(true);
		setNotice(null);
		const res = await createDashboard(workspace, { starter: true });
		setStarting(false);
		if (!res.ok) return setNotice(res.err);
		open(res.data.id);
	};

	const header = (
		<FeaturePageHeader
			title={m.QD_TITLE}
			description={m.QD_DESCRIPTION(m.QE_WORKSPACE_NAME[workspace])}
			icon={<LayoutDashboard className="size-4" />}
			actions={
				!boardId && list.status === "ready" && list.canCreate ? (
					<div className="flex items-center gap-2">
						{list.dashboards.some((d) => d.starter) ? null : (
							<Button size="sm" color="secondary" iconLeading={Sparkles} isLoading={starting} onPress={createStarter}>
								{m.QD_CREATE_STARTER}
							</Button>
						)}
						<Button size="sm" color="primary" iconLeading={Plus} onPress={() => setCreating(true)}>
							{m.QD_NEW_DASHBOARD}
						</Button>
					</div>
				) : undefined
			}
		/>
	);

	if (boardId) {
		return (
			<div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary">
				{board?.status === "ready" ? (
					<DashboardView
						key={board.dashboard.id}
						workspace={workspace}
						dashboard={board.dashboard}
						canEdit={board.canEdit}
						canDelete={board.canDelete}
						sources={sources}
						onBack={() => open(null)}
						onDeleted={() => open(null)}
					/>
				) : board?.status === "error" ? (
					<div className="flex flex-col items-start gap-3 p-4">
						<p role="alert" className="rounded-lg bg-bg-primary p-4 text-sm text-error-primary ring-1 ring-border-secondary">
							{board.message}
						</p>
						<Button size="sm" color="secondary" onPress={() => open(null)}>
							{m.QD_ALL_DASHBOARDS}
						</Button>
					</div>
				) : (
					<p role="status" className="p-4 text-sm text-tertiary">
						{m.QD_LOADING}
					</p>
				)}
			</div>
		);
	}

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary">
			{header}
			<div className="flex flex-col gap-4 p-4">
				{notice ? (
					<p role="alert" className="rounded-lg bg-bg-primary p-3 text-sm text-error-primary ring-1 ring-border-secondary">
						{notice}
					</p>
				) : null}
				{catalogError ? <p className="text-xs text-tertiary">{catalogError}</p> : null}
				{list.status === "loading" ? (
					<p role="status" className="text-sm text-tertiary">
						{m.QD_LOADING}
					</p>
				) : list.status === "error" ? (
					<div className="flex flex-col items-start gap-3">
						<p role="alert" className="rounded-lg bg-bg-primary p-4 text-sm text-error-primary ring-1 ring-border-secondary">
							{list.message}
						</p>
						<Button size="sm" color="secondary" onPress={loadList}>
							{m.QD_RETRY}
						</Button>
					</div>
				) : list.dashboards.length === 0 ? (
					<div className="flex flex-col items-center gap-3 rounded-xl bg-bg-primary px-6 py-16 text-center ring-1 ring-border-secondary">
						<LayoutDashboard aria-hidden="true" className="size-6 text-fg-quaternary" />
						<p className="text-sm font-medium text-text-primary">{m.QD_EMPTY_TITLE}</p>
						<p className="max-w-lg text-sm text-tertiary">{list.canCreate ? m.QD_EMPTY_HINT : m.QD_EMPTY_READONLY}</p>
						{list.canCreate ? (
							<div className="flex flex-wrap justify-center gap-2">
								<Button size="sm" color="primary" iconLeading={Sparkles} isLoading={starting} onPress={createStarter}>
									{m.QD_CREATE_STARTER}
								</Button>
								<Button size="sm" color="secondary" iconLeading={Plus} onPress={() => setCreating(true)}>
									{m.QD_NEW_DASHBOARD}
								</Button>
								<Button size="sm" color="link-gray" href={queryPath}>
									{m.QD_OPEN_QUERY}
								</Button>
							</div>
						) : null}
					</div>
				) : (
					<div className="overflow-hidden rounded-xl bg-bg-primary ring-1 ring-border-secondary">
						<Table aria-label={m.QD_TITLE} size="sm" onRowAction={(key) => open(String(key))}>
							<Table.Header>
								<Table.Head id="title" label={m.QD_COL_TITLE} isRowHeader className="px-4" />
								<Table.Head id="panels" label={m.QD_COL_PANELS} className="px-4 text-right [&>div]:justify-end" />
								<Table.Head id="updated" label={m.QD_COL_UPDATED} className="px-4 text-right [&>div]:justify-end" />
							</Table.Header>
							<Table.Body items={list.dashboards}>
								{(d) => (
									<Table.Row id={d.id} className="cursor-pointer">
										<Table.Cell className="px-4 py-3">
											<p className="text-sm font-medium text-text-primary">{d.title}</p>
											{d.description ? <p className="truncate text-xs text-tertiary">{d.description}</p> : null}
										</Table.Cell>
										<Table.Cell className="px-4 py-3 text-right text-sm text-text-secondary tabular-nums">{d.panels}</Table.Cell>
										<Table.Cell className="px-4 py-3 text-right text-sm text-tertiary">{new Date(d.updatedAt).toLocaleString()}</Table.Cell>
									</Table.Row>
								)}
							</Table.Body>
						</Table>
					</div>
				)}
			</div>
			{creating ? <NewDashboard onCreate={create} onClose={() => setCreating(false)} /> : null}
		</div>
	);
}

export default function QueryDashboardsPage(props: { workspace: WorkspaceId; path: string; queryPath: string }) {
	return (
		<Suspense fallback={null}>
			<DashboardsPage {...props} />
		</Suspense>
	);
}
