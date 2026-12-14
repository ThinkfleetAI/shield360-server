"use client";

// SHIELD: query actions — "Add to dashboard": a panel showing the current
// query as a count over time, on an existing dashboard or a new one. The
// dialog sends the clauses only; the server builds the panel's query from
// them (lib/platform/query-actions/dashboard-panel.ts). A destination the
// caller may not change is shown disabled with the reason.

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { partitionClauses } from "@/lib/platform/filter-query/model";
import type { SharedQuery } from "@/lib/platform/filter-query/state";
import { PANEL_TITLE_MAX } from "@/lib/platform/query-actions/dashboard-panel";
import type { QueryActionSignal } from "@/lib/platform/query-actions/alert-draft";
import { clauseLabel } from "@/components/(playground)/filter-bar/labels";
import type { QueryActionAccess } from "./query-actions-host";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

type BoardOption = { id: string; title: string };
type Boards = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; boards: BoardOption[] };

const SELECT_CLASSES =
	"h-9 w-full rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100";

export function defaultPanelTitle(signal: QueryActionSignal, labels: string[]): string {
	const m = getMessage();
	const base = signal === "logs" ? m.QUERY_ACTION_PANEL_TITLE_LOGS : m.QUERY_ACTION_PANEL_TITLE_SPANS;
	const text = labels.length ? `${base}: ${labels.join("; ")}` : base;
	return text.length > PANEL_TITLE_MAX ? `${text.slice(0, PANEL_TITLE_MAX - 1)}…` : text;
}

export default function AddToDashboardDialog({
	query,
	signal,
	access,
	onClose,
}: {
	query: SharedQuery;
	signal: QueryActionSignal;
	access: QueryActionAccess;
	onClose: () => void;
}) {
	// SHIELD: workspace isolation — the board is Engineering's page.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const clauses = useMemo(() => partitionClauses(query.clauses, signal).active, [query.clauses, signal]);
	const labels = useMemo(() => clauses.map(clauseLabel), [clauses]);
	const [title, setTitle] = useState(() => defaultPanelTitle(signal, labels));
	const [mode, setMode] = useState<"existing" | "new">(access.updateDashboard ? "existing" : "new");
	const [boardId, setBoardId] = useState("");
	const [boardTitle, setBoardTitle] = useState("");
	const [boards, setBoards] = useState<Boards>({ state: "loading" });
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [done, setDone] = useState<{ boardId: string; boardTitle: string } | null>(null);

	useEffect(() => {
		const controller = new AbortController();
		fetch("/api/manage-dashboard/board", { headers: getRequestHeaders(), signal: controller.signal, cache: "no-store" })
			.then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : m.QUERY_ACTION_PANEL_BOARDS_FAILED);
				const list = (Array.isArray(json?.data) ? json.data : []) as { id?: unknown; title?: unknown }[];
				const options = list.filter((b) => typeof b.id === "string").map((b) => ({ id: String(b.id), title: String(b.title || b.id) }));
				setBoards({ state: "ready", boards: options });
				setBoardId((current) => current || options[0]?.id || "");
				if (!options.length) setMode((current) => (current === "existing" && access.createDashboard ? "new" : current));
			})
			.catch((err: unknown) => {
				if (controller.signal.aborted) return;
				setBoards({ state: "error", message: err instanceof Error ? err.message : m.QUERY_ACTION_PANEL_BOARDS_FAILED });
			});
		return () => controller.abort();
	}, [access.createDashboard, m]);

	const canSubmit =
		!saving && !!title.trim() && (mode === "existing" ? access.updateDashboard && !!boardId : access.createDashboard && access.updateDashboard && !!boardTitle.trim());

	const submit = async () => {
		setSaving(true);
		setError(null);
		try {
			const res = await fetch("/api/telemetry/query-actions/dashboard-panel", {
				method: "POST",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({
					signal,
					clauses,
					title: title.trim(),
					board: mode === "existing" ? { kind: "existing", id: boardId } : { kind: "new", title: boardTitle.trim() },
				}),
			});
			const json = await res.json().catch(() => ({}));
			if (!res.ok || json?.err || !json?.data) throw new Error(typeof json?.err === "string" ? json.err : m.QUERY_ACTION_PANEL_FAILED);
			setDone({ boardId: json.data.boardId, boardTitle: json.data.boardTitle });
			toast.success(m.QUERY_ACTION_PANEL_ADDED(json.data.boardTitle));
		} catch (err) {
			setError(err instanceof Error ? err.message : m.QUERY_ACTION_PANEL_FAILED);
		} finally {
			setSaving(false);
		}
	};

	const existingDisabledReason = !access.updateDashboard ? m.QUERY_ACTION_DASHBOARD_UPDATE_DENIED : null;
	const newDisabledReason = !access.createDashboard || !access.updateDashboard ? m.QUERY_ACTION_DASHBOARD_CREATE_DENIED : null;

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{m.QUERY_ACTION_PANEL_TITLE}</DialogTitle>
					<DialogDescription>{m.QUERY_ACTION_PANEL_HELP}</DialogDescription>
				</DialogHeader>
				{done ? (
					<div role="status" className="space-y-3 text-sm text-stone-700 dark:text-stone-300">
						<p>{m.QUERY_ACTION_PANEL_ADDED(done.boardTitle)}</p>
						<DialogFooter>
							<Button variant="outline" onClick={onClose}>
								{m.QUERY_ACTION_CLOSE}
							</Button>
							{inWorkspace(`/d/${done.boardId}`) ? (
								<Button asChild>
									<Link href={inWorkspace(`/d/${done.boardId}`)!}>{m.QUERY_ACTION_PANEL_OPEN}</Link>
								</Button>
							) : null}
						</DialogFooter>
					</div>
				) : (
					<div className="space-y-3 text-sm">
						<div>
							<p className="font-medium text-stone-800 dark:text-stone-200">{m.QUERY_ACTION_QUERY}</p>
							{labels.length ? (
								<ul className="mt-1 flex flex-wrap gap-1">
									{labels.map((label, i) => (
										<li key={`${i}:${label}`} className="rounded-sm border border-stone-200 px-1.5 py-0.5 text-xs text-stone-700 dark:border-stone-700 dark:text-stone-300">
											{label}
										</li>
									))}
								</ul>
							) : (
								<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{signal === "logs" ? m.QUERY_ACTION_ALL_LOGS : m.QUERY_ACTION_ALL_SPANS}</p>
							)}
							<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{m.QUERY_ACTION_PANEL_RANGE_NOTE}</p>
						</div>
						<label className="block space-y-1">
							<span className="font-medium text-stone-800 dark:text-stone-200">{m.QUERY_ACTION_PANEL_NAME}</span>
							<Input value={title} maxLength={PANEL_TITLE_MAX} onChange={(e) => setTitle(e.target.value)} />
						</label>
						<fieldset className="space-y-2">
							<legend className="font-medium text-stone-800 dark:text-stone-200">{m.QUERY_ACTION_PANEL_DESTINATION}</legend>
							<label className="flex items-center gap-2" title={existingDisabledReason || undefined}>
								<input type="radio" name="panel-destination" checked={mode === "existing"} disabled={!!existingDisabledReason} onChange={() => setMode("existing")} />
								{m.QUERY_ACTION_PANEL_EXISTING}
							</label>
							{mode === "existing" ? (
								boards.state === "loading" ? (
									<p role="status" className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
										<Loader2 className="h-3 w-3 animate-spin" aria-hidden />
										{m.QUERY_ACTION_PANEL_BOARDS_LOADING}
									</p>
								) : boards.state === "error" ? (
									<p role="alert" className="text-xs text-rose-700 dark:text-rose-300">
										{boards.message}
									</p>
								) : boards.boards.length ? (
									<select aria-label={m.QUERY_ACTION_PANEL_EXISTING} className={SELECT_CLASSES} value={boardId} onChange={(e) => setBoardId(e.target.value)}>
										{boards.boards.map((b) => (
											<option key={b.id} value={b.id}>
												{b.title}
											</option>
										))}
									</select>
								) : (
									<p className="text-xs text-stone-500 dark:text-stone-400">{m.QUERY_ACTION_PANEL_NO_BOARDS}</p>
								)
							) : null}
							<label className="flex items-center gap-2" title={newDisabledReason || undefined}>
								<input type="radio" name="panel-destination" checked={mode === "new"} disabled={!!newDisabledReason} onChange={() => setMode("new")} />
								{m.QUERY_ACTION_PANEL_NEW}
							</label>
							{mode === "new" ? (
								<Input aria-label={m.QUERY_ACTION_PANEL_NEW_NAME} placeholder={m.QUERY_ACTION_PANEL_NEW_NAME} value={boardTitle} maxLength={PANEL_TITLE_MAX} onChange={(e) => setBoardTitle(e.target.value)} />
							) : null}
							{existingDisabledReason ? <p className="text-xs text-stone-500 dark:text-stone-400">{existingDisabledReason}</p> : null}
							{newDisabledReason && !existingDisabledReason ? <p className="text-xs text-stone-500 dark:text-stone-400">{newDisabledReason}</p> : null}
						</fieldset>
						{error ? (
							<p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
								{error}
							</p>
						) : null}
						<DialogFooter>
							<Button variant="outline" onClick={onClose}>
								{m.QUERY_ACTION_CANCEL}
							</Button>
							<Button onClick={submit} disabled={!canSubmit}>
								{saving ? m.QUERY_ACTION_PANEL_ADDING : m.QUERY_ACTION_PANEL_ADD}
							</Button>
						</DialogFooter>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
