"use client";

// SHIELD: saved views — the log explorer's Views menu. Lists the person's own
// views and the ones shared in this environment; picking one puts back its
// search, filters and range (keeping the page's locked app scope). Save
// current view names the explorer's present filters, optionally shared.

import { useCallback, useEffect, useState } from "react";
import { Bookmark, Trash2, Users } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import getMessage from "@/constants/messages";
import { useRootStore } from "@/store";
import { getFilterDetails, getUpdateFilter } from "@/selectors/filter";
import { MAX_SAVED_VIEW_NAME, PAGE_SCOPE_KEYS, sanitizeSavedViewFilters, type SavedView, type SavedViewFilters } from "@/lib/platform/saved-views/filters";

const VIEWS_URL = "/api/telemetry/logs/views";

/** The explorer's filters as a view keeps them, without the page's locked scope. */
export function currentViewFilters(filter: { selectedConfig?: Record<string, unknown>; timeLimit?: { type?: string; start?: unknown; end?: unknown } }): SavedViewFilters | null {
	const selectedConfig = { ...(filter.selectedConfig || {}) };
	for (const key of PAGE_SCOPE_KEYS) delete selectedConfig[key];
	const t = filter.timeLimit || {};
	const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v);
	return sanitizeSavedViewFilters({ selectedConfig, timeLimit: { type: t.type, start: iso(t.start), end: iso(t.end) } });
}

async function call(url: string, init?: RequestInit): Promise<any> {
	const res = await fetch(url, { ...init, headers: init?.body ? { "Content-Type": "application/json" } : undefined });
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().SAVED_VIEWS_FAILED);
	return json.data;
}

export default function SavedViews() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const updateFilter = useRootStore(getUpdateFilter);
	const [open, setOpen] = useState(false);
	const [views, setViews] = useState<SavedView[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [name, setName] = useState("");
	const [shared, setShared] = useState(false);
	const [applied, setApplied] = useState<string | null>(null);

	const load = useCallback(() => {
		setError(null);
		call(VIEWS_URL)
			.then((data) => setViews(Array.isArray(data) ? data : []))
			.catch((err: Error) => setError(err.message));
	}, []);

	useEffect(() => {
		if (open && views === null) load();
	}, [open, views, load]);

	const apply = (view: SavedView) => {
		const locked: Record<string, unknown> = {};
		for (const key of PAGE_SCOPE_KEYS) {
			const value = (filter.selectedConfig as Record<string, unknown>)[key];
			if (value !== undefined) locked[key] = value;
		}
		updateFilter("selectedConfig", { ...view.filters.selectedConfig, ...locked }, { clearFilter: true });
		const t = view.filters.timeLimit;
		if (t.type === "CUSTOM" && t.start && t.end) updateFilter("timeLimit", { type: "CUSTOM", start: new Date(t.start), end: new Date(t.end) });
		else updateFilter("timeLimit.type", t.type);
		setApplied(view.name);
		setOpen(false);
	};

	const save = () => {
		const filters = currentViewFilters(filter as never);
		if (!filters) {
			setError(m.SAVED_VIEWS_INVALID);
			return;
		}
		setError(null);
		call(VIEWS_URL, { method: "POST", body: JSON.stringify({ name, filters, shared }) })
			.then((view: SavedView) => {
				setViews((list) => [...(list || []), view].sort((a, b) => a.name.localeCompare(b.name)));
				setSaving(false);
				setName("");
				setShared(false);
				setApplied(view.name);
			})
			.catch((err: Error) => setError(err.message));
	};

	const remove = (view: SavedView) => {
		setError(null);
		call(`${VIEWS_URL}/${encodeURIComponent(view.id)}`, { method: "DELETE" })
			.then(() => setViews((list) => (list || []).filter((v) => v.id !== view.id)))
			.catch((err: Error) => setError(err.message));
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					title={applied ? m.SAVED_VIEWS_APPLIED(applied) : m.SAVED_VIEWS_TITLE}
					className="inline-flex max-w-48 items-center gap-1.5 rounded-md border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
				>
					<Bookmark className="h-3.5 w-3.5 shrink-0" aria-hidden />
					<span className="truncate">{applied || m.SAVED_VIEWS_BUTTON}</span>
				</button>
			</PopoverTrigger>
			<PopoverContent align="end" className="w-80 p-3">
				<h3 className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.SAVED_VIEWS_TITLE}</h3>
				{error ? (
					<p role="alert" className="mt-2 text-xs text-rose-700 dark:text-rose-300">
						{error}
					</p>
				) : null}
				{views === null && !error ? (
					<p role="status" className="mt-2 text-xs text-stone-500 dark:text-stone-400">
						{m.CHART_LOADING}
					</p>
				) : views && !views.length ? (
					<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.SAVED_VIEWS_EMPTY}</p>
				) : views ? (
					<ul className="mt-2 max-h-64 overflow-y-auto">
						{views.map((view) => (
							<li key={view.id} className="group flex items-center gap-1 rounded-sm hover:bg-stone-100 dark:hover:bg-stone-800">
								<button type="button" onClick={() => apply(view)} className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-left text-sm">
									<span className="truncate">{view.name}</span>
									{view.shared ? <Users className="h-3 w-3 shrink-0 text-stone-400" aria-label={m.SAVED_VIEWS_SHARED} /> : null}
								</button>
								{view.mine ? (
									<button
										type="button"
										onClick={() => remove(view)}
										aria-label={m.SAVED_VIEWS_DELETE(view.name)}
										title={m.SAVED_VIEWS_DELETE(view.name)}
										className="p-1.5 text-stone-400 hover:text-rose-600"
									>
										<Trash2 className="h-3.5 w-3.5" aria-hidden />
									</button>
								) : null}
							</li>
						))}
					</ul>
				) : null}
				<div className="mt-3 border-t border-stone-200 pt-3 dark:border-stone-800">
					{saving ? (
						<form
							className="flex flex-col gap-2"
							onSubmit={(e) => {
								e.preventDefault();
								save();
							}}
						>
							<label className="text-xs font-medium text-stone-600 dark:text-stone-300" htmlFor="saved-view-name">
								{m.SAVED_VIEWS_NAME}
							</label>
							<Input id="saved-view-name" value={name} maxLength={MAX_SAVED_VIEW_NAME} onChange={(e) => setName(e.target.value)} placeholder={m.SAVED_VIEWS_NAME_PLACEHOLDER} className="h-8 text-sm" autoFocus />
							<label className="flex items-start gap-2 text-xs text-stone-600 dark:text-stone-300">
								<Checkbox checked={shared} onCheckedChange={(v) => setShared(v === true)} aria-label={m.SAVED_VIEWS_SHARE} />
								<span>{m.SAVED_VIEWS_SHARE}</span>
							</label>
							<div className="flex justify-end gap-2">
								<Button type="button" size="sm" variant="ghost" onClick={() => setSaving(false)}>
									{m.SAVED_VIEWS_CANCEL}
								</Button>
								<Button type="submit" size="sm" disabled={!name.trim()}>
									{m.SAVED_VIEWS_SAVE_CONFIRM}
								</Button>
							</div>
						</form>
					) : (
						<Button size="sm" variant="outline" className="w-full" onClick={() => setSaving(true)}>
							{m.SAVED_VIEWS_SAVE}
						</Button>
					)}
				</div>
			</PopoverContent>
		</Popover>
	);
}
