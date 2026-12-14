"use client";

// SHIELD: crawler handling — Security → Rules → Protection settings →
// Crawlers: what each crawler category gets on public content and on app/API
// routes, its per-crawler limit, which routes are app/API, the paths kept
// from every crawler, and the robots.txt switch; and the state of each
// operator's published IP ranges. GET/PUT /api/edge/crawlers authorize
// (collector.read / collector.manage) and validate; this only edits.

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { CRAWLER_CATEGORIES, type CrawlerCategory } from "@/lib/security/crawlers/catalog";
import { CRAWLER_ACTIONS, type CrawlerAction, type CrawlerSettings, type RouteContent } from "@/lib/platform/edge/crawlers-shared";

type RangeStatus = { set: string; operator: string; prefixes: number; fetchedAt: string | null; error: string | null };
type Loaded = { settings: CrawlerSettings; saved: boolean; ranges: RangeStatus[] | null; defaultAppPaths: string[] };

const SELECT = "rounded-md border border-primary bg-bg-primary px-2 py-1 text-xs text-text-primary disabled:opacity-60";
const ROUTE_NAME = /^([a-z0-9][a-z0-9_-]{0,31}|\*)$/;

export default function CrawlerSettingsCard({ canEdit }: { canEdit: boolean }) {
	const m = getMessage();
	const [data, setData] = useState<Loaded | null>(null);
	const [draft, setDraft] = useState<CrawlerSettings | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [status, setStatus] = useState<string | null>(null);
	const [routeName, setRouteName] = useState("");
	const [paths, setPaths] = useState("");

	const load = useCallback(async () => {
		setError(null);
		const res = await fetch("/api/edge/crawlers");
		const body = (await res.json().catch(() => ({}))) as Partial<Loaded> & { err?: string };
		if (!res.ok || !body.settings) {
			setError(body.err ?? m.CRAWL_SETTINGS_LOAD_FAILED);
			return;
		}
		setData(body as Loaded);
		setDraft(body.settings);
		setPaths(body.settings.appPaths.join("\n"));
	}, [m]);
	useEffect(() => {
		void load();
	}, [load]);

	const save = async () => {
		if (!draft) return;
		setSaving(true);
		setStatus(null);
		const appPaths = paths
			.split(/\s+/)
			.map((p) => p.trim())
			.filter(Boolean);
		const res = await fetch("/api/edge/crawlers", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...draft, appPaths }) });
		const body = (await res.json().catch(() => ({}))) as { settings?: CrawlerSettings; err?: string; problem?: string; field?: string | null };
		setSaving(false);
		if (!res.ok || !body.settings) {
			setStatus(body.problem ? m.CRAWL_PROBLEMS[body.problem] ?? body.err ?? m.CRAWL_SAVE_FAILED : (body.err ?? m.CRAWL_SAVE_FAILED));
			return;
		}
		setDraft(body.settings);
		setPaths(body.settings.appPaths.join("\n"));
		setStatus(m.CRAWL_SAVED);
	};

	if (error) {
		return (
			<div role="alert" className="flex flex-col items-start gap-2 rounded-xl p-4 ring-1 ring-border-secondary">
				<p className="text-sm text-error-primary">{error}</p>
				<Button size="sm" color="secondary" onPress={() => void load()}>
					{m.CRAWL_RETRY}
				</Button>
			</div>
		);
	}
	if (!draft || !data) return <p className="text-sm text-tertiary">{m.CRAWL_LOADING}</p>;

	const setCat = (c: CrawlerCategory, patch: Partial<CrawlerSettings["categories"][CrawlerCategory]>) => setDraft({ ...draft, categories: { ...draft.categories, [c]: { ...draft.categories[c], ...patch } } });
	const disabled = !canEdit || saving;

	return (
		<div className="flex flex-col gap-4">
			{!canEdit ? <p className="text-sm text-tertiary">{m.CRAWL_READ_ONLY}</p> : null}
			<label className="flex items-center gap-2 text-sm">
				<input type="checkbox" checked={draft.enabled} disabled={disabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
				<span>{m.CRAWL_ENABLED}</span>
			</label>
			<p className="text-xs text-tertiary">{m.CRAWL_ENABLED_HINT}</p>
			<p className="rounded-lg bg-bg-secondary px-3 py-2 text-xs text-secondary ring-1 ring-border-secondary">{m.CRAWL_DECOY_RULE_NOTE}</p>

			<div className="overflow-x-auto">
				<table className="w-full text-xs" aria-label={m.CRAWL_CATEGORIES_LABEL}>
					<thead>
						<tr className="text-left text-tertiary">
							<th className="py-1 font-medium">{m.CRAWL_COL_CATEGORY}</th>
							<th className="py-1 font-medium">{m.CRAWL_COL_PUBLIC}</th>
							<th className="py-1 font-medium">{m.CRAWL_COL_APP}</th>
							<th className="py-1 font-medium">{m.CRAWL_COL_LIMIT}</th>
						</tr>
					</thead>
					<tbody>
						{CRAWLER_CATEGORIES.map((c) => {
							const v = draft.categories[c];
							const noIdentity = c === "unverified_bot" || c === "fake_crawler";
							return (
								<tr key={c} className="border-t border-secondary">
									<td className="py-1.5">
										<span className="font-medium text-text-primary">{m.CRAWL_CATEGORY_LABELS[c]}</span>
										<p className="text-[11px] text-tertiary">{m.CRAWL_CATEGORY_HINTS[c]}</p>
									</td>
									{(["public", "app"] as const).map((where) => (
										<td key={where} className="py-1.5">
											<select className={SELECT} value={v[where]} disabled={disabled} aria-label={`${m.CRAWL_CATEGORY_LABELS[c]} ${where === "public" ? m.CRAWL_COL_PUBLIC : m.CRAWL_COL_APP}`} onChange={(e) => setCat(c, { [where]: e.target.value as CrawlerAction })}>
												{CRAWLER_ACTIONS.filter((a) => !(c === "fake_crawler" && a === "allow")).map((a) => (
													<option key={a} value={a}>
														{m.CRAWL_ACTION_LABELS[a]}
													</option>
												))}
											</select>
										</td>
									))}
									<td className="py-1.5">
										{noIdentity ? (
											<span className="text-[11px] text-tertiary">{m.CRAWL_LIMIT_PER_ADDRESS}</span>
										) : (
											<input
												type="number"
												min={0}
												max={600000}
												className={`${SELECT} w-24`}
												value={v.perMinute}
												disabled={disabled}
												aria-label={m.CRAWL_LIMIT_ARIA(m.CRAWL_CATEGORY_LABELS[c])}
												onChange={(e) => setCat(c, { perMinute: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
											/>
										)}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>
			<p className="text-xs text-tertiary">{m.CRAWL_LIMIT_HINT}</p>

			<div className="flex flex-col gap-2">
				<h3 className="text-sm font-medium">{m.CRAWL_ROUTES_TITLE}</h3>
				<p className="text-xs text-tertiary">{m.CRAWL_ROUTES_HINT}</p>
				{Object.keys(draft.routes).length === 0 ? <p className="text-xs text-tertiary">{m.CRAWL_ROUTES_NONE}</p> : null}
				<ul className="flex flex-col gap-1">
					{Object.entries(draft.routes).map(([name, content]) => (
						<li key={name} className="flex items-center gap-2 text-xs">
							<span className="font-mono">{name === "*" ? m.CRAWL_ROUTE_ALL : name}</span>
							<select className={SELECT} value={content} disabled={disabled} onChange={(e) => setDraft({ ...draft, routes: { ...draft.routes, [name]: e.target.value as RouteContent } })}>
								<option value="public">{m.CRAWL_CONTENT_LABELS.public}</option>
								<option value="app">{m.CRAWL_CONTENT_LABELS.app}</option>
							</select>
							<Button
								size="xs"
								color="secondary"
								isDisabled={disabled}
								onPress={() => {
									const next = { ...draft.routes };
									delete next[name];
									setDraft({ ...draft, routes: next });
								}}
							>
								{m.CRAWL_REMOVE}
							</Button>
						</li>
					))}
				</ul>
				<div className="flex flex-wrap items-center gap-2">
					<input className={`${SELECT} w-40 font-mono`} placeholder={m.CRAWL_ROUTE_PLACEHOLDER} value={routeName} disabled={disabled} onChange={(e) => setRouteName(e.target.value.trim())} aria-label={m.CRAWL_ROUTE_PLACEHOLDER} />
					<Button
						size="xs"
						color="secondary"
						isDisabled={disabled || !ROUTE_NAME.test(routeName) || routeName in draft.routes}
						onPress={() => {
							setDraft({ ...draft, routes: { ...draft.routes, [routeName]: "app" } });
							setRouteName("");
						}}
					>
						{m.CRAWL_ROUTE_ADD}
					</Button>
				</div>
			</div>

			<label className="flex flex-col gap-1">
				<span className="text-sm font-medium">{m.CRAWL_PATHS_TITLE}</span>
				<span className="text-xs text-tertiary">{m.CRAWL_PATHS_HINT}</span>
				<textarea className={`${SELECT} h-28 font-mono`} value={paths} disabled={disabled} onChange={(e) => setPaths(e.target.value)} />
				<Button size="xs" color="secondary" className="self-start" isDisabled={disabled} onPress={() => setPaths(data.defaultAppPaths.join("\n"))}>
					{m.CRAWL_PATHS_RESET}
				</Button>
			</label>

			<label className="flex items-center gap-2 text-sm">
				<input type="checkbox" checked={draft.robots} disabled={disabled} onChange={(e) => setDraft({ ...draft, robots: e.target.checked })} />
				<span>{m.CRAWL_ROBOTS}</span>
			</label>

			<div className="flex items-center gap-2">
				<Button size="sm" isDisabled={disabled} isLoading={saving} onPress={() => void save()}>
					{m.CRAWL_SAVE}
				</Button>
				{status ? (
					<span role="status" className="text-xs text-secondary">
						{status}
					</span>
				) : null}
			</div>

			<div className="flex flex-col gap-1">
				<h3 className="text-sm font-medium">{m.CRAWL_RANGES_TITLE}</h3>
				<p className="text-xs text-tertiary">{m.CRAWL_RANGES_HINT}</p>
				{data.ranges === null ? <p className="text-xs text-warning-primary">{m.CRAWL_RANGES_FAILED}</p> : null}
				<ul className="grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-2">
					{(data.ranges ?? []).map((r) => (
						<li key={r.set} className="flex items-center justify-between gap-2">
							<span>{m.CRAWL_RANGE_SETS[r.set] ?? r.set}</span>
							<span className={r.error && !r.prefixes ? "text-warning-primary" : "text-tertiary"}>{r.prefixes ? m.CRAWL_RANGE_STATE(r.prefixes, r.fetchedAt ? r.fetchedAt.slice(0, 16).replace("T", " ") : "") : r.error ? m.CRAWL_RANGE_ERROR : m.CRAWL_RANGE_PENDING}</span>
						</li>
					))}
				</ul>
			</div>
		</div>
	);
}
