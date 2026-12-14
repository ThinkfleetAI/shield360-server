"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Laptop, Plus, Search, User, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { formatDateTime } from "@/utils/date";
import getMessage from "@/constants/messages";
import {
	api,
	BASE,
	errorText,
	type CaseDetail,
	type Custodian,
	type Overview,
	type SearchResult,
} from "@/components/(playground)/compliance/ediscovery/api";
import { Field, StatusBadge } from "@/components/(playground)/compliance/ediscovery/parts";
import ReviewSetView from "@/components/(playground)/compliance/ediscovery/review-set";

const SECTION = "text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400";
const PANEL = "rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
const total = (counts: Record<string, number>) => Object.values(counts || {}).reduce((n, v) => n + (Number(v) || 0), 0);

function CaseTab({ detail, overview, reload }: { detail: CaseDetail; overview: Overview; reload: () => void }) {
	const m = getMessage();
	const c = detail.case;
	const url = `${BASE}/cases/${c.id}`;
	const closed = c.status === "closed";
	const [holdId, setHoldId] = useState("");
	const [email, setEmail] = useState("");
	const [role, setRole] = useState("reviewer");
	const [reason, setReason] = useState("");
	const [busy, setBusy] = useState(false);

	const call = async (path: string, method: string, body: unknown) => {
		setBusy(true);
		try {
			await api(`${url}${path}`, { method, body: JSON.stringify(body) });
			toast.success(m.EDISCOVERY_SAVED);
			reload();
			return true;
		} catch (e) {
			toast.error(errorText(e, m.OPERATION_FAILED));
			return false;
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="grid gap-4 lg:grid-cols-2">
			<section className={`${PANEL} space-y-3`}>
				<h3 className={SECTION}>{m.EDISCOVERY_HOLDS_TITLE}</h3>
				{detail.holds.length ? (
					<ul className="space-y-2 text-sm">
						{detail.holds.map((h) => (
							<li key={h.id} className="flex items-start justify-between gap-2">
								<div>
									<div className="font-medium text-stone-900 dark:text-stone-100">{h.name}</div>
									<div className="text-xs text-stone-500 dark:text-stone-400">
										{h.status === "active" ? m.EDISCOVERY_HOLD_RECORDS(total(h.preservedCounts)) : m.EDISCOVERY_HOLD_RELEASED}
									</div>
								</div>
								{detail.canManage && !closed ? (
									<Button size="sm" variant="ghost" disabled={busy} onClick={() => call("/holds", "POST", { holdId: h.id, link: false })}>
										{m.EDISCOVERY_REMOVE}
									</Button>
								) : null}
							</li>
						))}
					</ul>
				) : (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.EDISCOVERY_NO_HOLDS}</p>
				)}
				{detail.canManage && !closed && overview.freeHolds.length ? (
					<div className="flex gap-2">
						<select
							className="h-9 flex-1 rounded-md border border-stone-300 bg-white px-2 text-sm dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
							value={holdId}
							onChange={(e) => setHoldId(e.target.value)}
						>
							<option value="">{m.EDISCOVERY_FIELD_HOLDS}</option>
							{overview.freeHolds.map((h) => (
								<option key={h.id} value={h.id}>
									{h.name}
								</option>
							))}
						</select>
						<Button size="sm" disabled={!holdId || busy} onClick={async () => (await call("/holds", "POST", { holdId, link: true })) && setHoldId("")}>
							{m.EDISCOVERY_ADD_HOLD}
						</Button>
					</div>
				) : null}
			</section>

			<section className={`${PANEL} space-y-3`}>
				<h3 className={SECTION}>{m.EDISCOVERY_MEMBERS_TITLE}</h3>
				<ul className="space-y-1 text-sm">
					{detail.members.map((mem) => (
						<li key={mem.id} className="flex items-center justify-between gap-2">
							<span className="text-stone-900 dark:text-stone-100">
								{mem.email || mem.name || mem.userId}{" "}
								<span className="text-xs text-stone-500 dark:text-stone-400">{m.EDISCOVERY_MEMBER_ROLE(mem.role)}</span>
							</span>
							{detail.canManage && !closed ? (
								<Button size="sm" variant="ghost" disabled={busy} onClick={() => call("/members", "POST", { action: "remove", userId: mem.userId })}>
									{m.EDISCOVERY_REMOVE}
								</Button>
							) : null}
						</li>
					))}
				</ul>
				{detail.canManage && !closed ? (
					<div className="flex flex-wrap gap-2">
						<Input className="min-w-0 flex-1" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={m.EDISCOVERY_MEMBER_EMAIL} />
						<select
							className="h-9 rounded-md border border-stone-300 bg-white px-2 text-sm dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
							value={role}
							onChange={(e) => setRole(e.target.value)}
						>
							<option value="reviewer">{m.EDISCOVERY_MEMBER_ROLE("reviewer")}</option>
							<option value="manager">{m.EDISCOVERY_MEMBER_ROLE("manager")}</option>
						</select>
						<Button size="sm" disabled={!email.trim() || busy} onClick={async () => (await call("/members", "POST", { email, role })) && setEmail("")}>
							{m.EDISCOVERY_ADD_MEMBER}
						</Button>
					</div>
				) : null}
			</section>

			{detail.canManage ? (
				<section className={`${PANEL} space-y-2 lg:col-span-2`}>
					{closed ? (
						<Button size="sm" variant="outline" disabled={busy} onClick={() => call("", "PATCH", { status: "open" })}>
							{m.EDISCOVERY_REOPEN_CASE}
						</Button>
					) : (
						<>
							<Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder={m.EDISCOVERY_CLOSE_REASON} />
							<Button size="sm" variant="outline" disabled={!reason.trim() || busy} onClick={() => call("", "PATCH", { status: "closed", reason })}>
								{m.EDISCOVERY_CLOSE_CASE}
							</Button>
						</>
					)}
				</section>
			) : null}
		</div>
	);
}

function SearchTab({ detail, overview, onAdded }: { detail: CaseDetail; overview: Overview; onAdded: () => void }) {
	const m = getMessage();
	const c = detail.case;
	const [query, setQuery] = useState("");
	const [custodians, setCustodians] = useState<Custodian[]>([]);
	const [who, setWho] = useState("");
	const [from, setFrom] = useState("");
	const [to, setTo] = useState("");
	const [sources, setSources] = useState<string[]>([]);
	const [sensitive, setSensitive] = useState<string[]>([]);
	const [running, setRunning] = useState(false);
	const [result, setResult] = useState<SearchResult | null>(null);
	const [setId, setSetId] = useState("");
	const [newSet, setNewSet] = useState("");
	const [adding, setAdding] = useState(false);
	// SHIELD: drill-down (C8) — a source or custodian count narrows the search to it and runs it again.
	const [rerun, setRerun] = useState(0);
	const narrowTo = (next: { source?: string; custodian?: string }) => {
		if (next.source) setSources([next.source]);
		if (next.custodian) setCustodians((l) => (l.some((x) => x.name === next.custodian) ? l : [...l, { type: "person", name: next.custodian! }]));
		setRerun((n) => n + 1);
	};
	useEffect(() => {
		if (rerun) void run();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [rerun]);
	// The full held record behind one hit, read on request (an audited access).
	const [opened, setOpened] = useState<Record<string, { state: "loading" | "ready" | "failed"; record?: unknown }>>({});
	const openRecord = async (h: { holdId: string; source: string; recordKey: string; occurredAt: string }) => {
		const key = `${h.source}:${h.recordKey}`;
		if (opened[key]) return setOpened(({ [key]: _gone, ...rest }) => rest);
		setOpened((o) => ({ ...o, [key]: { state: "loading" } }));
		try {
			const record = await api<{ record: unknown }>(`${BASE}/cases/${c.id}/record`, { method: "POST", body: JSON.stringify(h) });
			setOpened((o) => ({ ...o, [key]: { state: "ready", record: record.record } }));
		} catch {
			setOpened((o) => ({ ...o, [key]: { state: "failed" } }));
		}
	};

	const addCustodian = (type: Custodian["type"]) => {
		const name = who.trim();
		if (!name) return;
		setCustodians((l) => (l.some((x) => x.type === type && x.name === name) ? l : [...l, { type, name }]));
		setWho("");
	};
	const toggle = (list: string[], set: (l: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

	const run = async () => {
		setRunning(true);
		try {
			setResult(
				await api<SearchResult>(`${BASE}/cases/${c.id}/search`, {
					method: "POST",
					body: JSON.stringify({
						query,
						custodians,
						sources,
						sensitiveTypes: sensitive,
						from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined,
						to: to ? new Date(`${to}T23:59:59`).toISOString() : undefined,
					}),
				})
			);
		} catch (e) {
			toast.error(errorText(e, m.OPERATION_FAILED));
		} finally {
			setRunning(false);
		}
	};

	const add = async () => {
		if (!result) return;
		setAdding(true);
		try {
			let target = setId;
			if (!target) {
				const created = await api<{ id: string }>(`${BASE}/cases/${c.id}/review-sets`, { method: "POST", body: JSON.stringify({ name: newSet }) });
				target = created.id;
			}
			const r = await api<{ added: number; total: number; capped: boolean }>(`${BASE}/cases/${c.id}/review-sets/${target}/items`, {
				method: "POST",
				body: JSON.stringify({ searchId: result.searchId }),
			});
			toast.success(m.EDISCOVERY_ADDED(r.added, r.total, r.capped));
			setNewSet("");
			setSetId(target);
			onAdded();
		} catch (e) {
			toast.error(errorText(e, m.OPERATION_FAILED));
		} finally {
			setAdding(false);
		}
	};

	const label = (id: string) => m.EDISCOVERY_SOURCE_LABEL(id, overview.sources.find((s) => s.id === id)?.label);
	const chip = "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs";
	const on = "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900";
	const off = "border-stone-300 text-stone-700 dark:border-stone-700 dark:text-stone-300";

	return (
		<div className="space-y-4">
			<section className={`${PANEL} space-y-3`}>
				<Field label={m.EDISCOVERY_SEARCH_QUERY}>
					<Input
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						onKeyDown={(e) => e.key === "Enter" && !running && run()}
						placeholder={m.EDISCOVERY_SEARCH_QUERY_PLACEHOLDER}
					/>
					<span className="block text-xs text-stone-500 dark:text-stone-400">{m.EDISCOVERY_SEARCH_QUERY_HELP}</span>
				</Field>
				<div className="grid gap-3 md:grid-cols-[1fr_auto_auto]">
					<div className="space-y-1 text-sm">
						<span className="font-medium text-stone-800 dark:text-stone-200">{m.EDISCOVERY_SEARCH_CUSTODIANS}</span>
						<div className="flex gap-2">
							<Input
								value={who}
								onChange={(e) => setWho(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") {
										e.preventDefault();
										addCustodian("person");
									}
								}}
								placeholder={m.EDISCOVERY_SEARCH_CUSTODIANS_PLACEHOLDER}
							/>
							<Button size="sm" variant="outline" disabled={!who.trim()} onClick={() => addCustodian("person")}>
								<User className="mr-1 h-3.5 w-3.5" />
								{m.EDISCOVERY_AS_PERSON}
							</Button>
							<Button size="sm" variant="outline" disabled={!who.trim()} onClick={() => addCustodian("computer")}>
								<Laptop className="mr-1 h-3.5 w-3.5" />
								{m.EDISCOVERY_AS_COMPUTER}
							</Button>
						</div>
						<div className="flex flex-wrap gap-1">
							{custodians.map((cu) => (
								<span key={`${cu.type}:${cu.name}`} className={`${chip} ${off}`}>
									{cu.type === "person" ? <User className="h-3 w-3" /> : <Laptop className="h-3 w-3" />}
									{cu.name}
									<button type="button" aria-label={m.EDISCOVERY_REMOVE} onClick={() => setCustodians((l) => l.filter((x) => x !== cu))}>
										<X className="h-3 w-3" />
									</button>
								</span>
							))}
						</div>
					</div>
					<Field label={m.EDISCOVERY_SEARCH_FROM}>
						<Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
					</Field>
					<Field label={m.EDISCOVERY_SEARCH_TO}>
						<Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
					</Field>
				</div>
				<div className="space-y-1 text-sm">
					<span className="font-medium text-stone-800 dark:text-stone-200">{m.EDISCOVERY_SEARCH_SOURCES}</span>
					<div className="flex flex-wrap gap-1">
						<button type="button" className={`${chip} ${sources.length ? off : on}`} onClick={() => setSources([])}>
							{m.EDISCOVERY_SEARCH_SOURCES_ALL}
						</button>
						{overview.sources.map((s) => (
							<button key={s.id} type="button" className={`${chip} ${sources.includes(s.id) ? on : off}`} onClick={() => toggle(sources, setSources, s.id)}>
								{label(s.id)}
							</button>
						))}
					</div>
				</div>
				<div className="space-y-1 text-sm">
					<span className="font-medium text-stone-800 dark:text-stone-200">{m.EDISCOVERY_SEARCH_SENSITIVE}</span>
					<div className="flex flex-wrap gap-1">
						{overview.sensitiveTypes.map((k) => (
							<button key={k} type="button" className={`${chip} ${sensitive.includes(k) ? on : off}`} onClick={() => toggle(sensitive, setSensitive, k)}>
								{m.EDISCOVERY_SENSITIVE_LABEL(k)}
							</button>
						))}
					</div>
				</div>
				<Button size="sm" onClick={run} disabled={running}>
					<Search className="mr-1.5 h-3.5 w-3.5" />
					{running ? m.EDISCOVERY_SEARCHING : m.EDISCOVERY_SEARCH_RUN}
				</Button>
			</section>

			{result ? (
				<section className={`${PANEL} space-y-4`} data-testid="ediscovery-search-result">
					<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.EDISCOVERY_SEARCH_RESULT(result.total, result.holdsSearched)}</p>
					{result.total ? (
						<>
							<div className="grid gap-4 md:grid-cols-2">
								<div>
									<h4 className={SECTION}>{m.EDISCOVERY_SEARCH_BY_SOURCE}</h4>
									<ul className="mt-1 space-y-1 text-sm">
										{Object.entries(result.bySource)
											.sort((a, b) => b[1] - a[1])
											.map(([s, n]) => (
												<li key={s} className="flex justify-between">
													<button type="button" onClick={() => narrowTo({ source: s })} className="text-left text-sky-700 hover:underline dark:text-sky-400">
														{label(s)}
													</button>
													<span className="tabular-nums text-stone-500 dark:text-stone-400">{n.toLocaleString()}</span>
												</li>
											))}
									</ul>
								</div>
								<div>
									<h4 className={SECTION}>{m.EDISCOVERY_SEARCH_BY_CUSTODIAN}</h4>
									<ul className="mt-1 space-y-1 text-sm">
										{result.byCustodian.slice(0, 10).map((cu) => (
											<li key={cu.name} className="flex justify-between">
												{cu.name ? (
													<button type="button" onClick={() => narrowTo({ custodian: cu.name })} className="text-left text-sky-700 hover:underline dark:text-sky-400">
														{cu.name}
													</button>
												) : (
													<span className="text-stone-800 dark:text-stone-200">—</span>
												)}
												<span className="tabular-nums text-stone-500 dark:text-stone-400">{cu.hits.toLocaleString()}</span>
											</li>
										))}
									</ul>
								</div>
							</div>

							{detail.canManage && c.status !== "closed" ? (
								<div className="flex flex-wrap items-center gap-2 border-t border-stone-200 pt-3 text-sm dark:border-stone-800">
									<span className="text-stone-700 dark:text-stone-300">{m.EDISCOVERY_ADD_TO_SET}</span>
									<select
										className="h-9 rounded-md border border-stone-300 bg-white px-2 text-sm dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
										value={setId}
										onChange={(e) => setSetId(e.target.value)}
									>
										<option value="">{m.EDISCOVERY_CHOOSE_SET}</option>
										{detail.reviewSets.map((s) => (
											<option key={s.id} value={s.id}>
												{s.name}
											</option>
										))}
									</select>
									{!setId ? <Input className="w-56" value={newSet} onChange={(e) => setNewSet(e.target.value)} placeholder={m.EDISCOVERY_NEW_SET_NAME} /> : null}
									<Button size="sm" onClick={add} disabled={adding || (!setId && !newSet.trim())}>
										<Plus className="mr-1 h-3.5 w-3.5" />
										{m.EDISCOVERY_ADD}
									</Button>
								</div>
							) : null}

							<div>
								<h4 className={SECTION}>{m.EDISCOVERY_SEARCH_PREVIEW(result.preview.length, result.total)}</h4>
								<ul className="mt-2 divide-y divide-stone-100 text-sm dark:divide-stone-800">
									{result.preview.map((h) => (
										<li key={`${h.source}:${h.recordKey}`} className="space-y-1 py-2">
											<div className="flex flex-wrap gap-x-3 text-xs text-stone-500 dark:text-stone-400">
												<span>{formatDateTime(h.occurredAt)}</span>
												<span>{label(h.source)}</span>
												<span>{h.userName || h.hostName}</span>
											</div>
											<pre className="whitespace-pre-wrap break-all font-mono text-xs text-stone-800 dark:text-stone-200">{h.excerpt}</pre>
											<button type="button" onClick={() => void openRecord(h)} className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
												{opened[`${h.source}:${h.recordKey}`] ? m.EDISCOVERY_HIDE_RECORD : m.EDISCOVERY_OPEN_RECORD}
											</button>
											{opened[`${h.source}:${h.recordKey}`]?.state === "ready" ? (
												<pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md bg-stone-50 p-2 font-mono text-xs text-stone-800 dark:bg-stone-950 dark:text-stone-200" data-testid="ediscovery-hit-record">
													{JSON.stringify(opened[`${h.source}:${h.recordKey}`]!.record, null, 2)}
												</pre>
											) : opened[`${h.source}:${h.recordKey}`]?.state === "failed" ? (
												<p className="text-xs text-red-600 dark:text-red-400">{m.EDISCOVERY_RECORD_FAILED}</p>
											) : opened[`${h.source}:${h.recordKey}`]?.state === "loading" ? (
												<p className="text-xs text-stone-500">{m.EDISCOVERY_RECORD_LOADING}</p>
											) : null}
										</li>
									))}
								</ul>
							</div>
						</>
					) : (
						<p className="text-sm text-stone-500 dark:text-stone-400">{m.EDISCOVERY_SEARCH_NO_HITS}</p>
					)}
				</section>
			) : null}

			{detail.searches.length ? (
				<section className={`${PANEL} space-y-2`}>
					<h3 className={SECTION}>{m.EDISCOVERY_RECENT_SEARCHES}</h3>
					<ul className="space-y-1 text-sm">
						{detail.searches.map((s) => (
							<li key={s.id} className="flex flex-wrap justify-between gap-2">
								<span className="font-mono text-xs text-stone-800 dark:text-stone-200">{s.criteria?.query || "—"}</span>
								<span className="text-xs text-stone-500 dark:text-stone-400">
									{m.EDISCOVERY_SEARCH_SUMMARY(s.hitCount, s.runByEmail || "—", formatDateTime(s.createdAt))}
								</span>
							</li>
						))}
					</ul>
				</section>
			) : null}
		</div>
	);
}

function ReviewTab({ detail, reload }: { detail: CaseDetail; reload: () => void }) {
	const m = getMessage();
	const [open, setOpen] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	if (open) return <ReviewSetView detail={detail} setId={open} onBack={() => (setOpen(null), reload())} />;

	const create = async () => {
		setBusy(true);
		try {
			const created = await api<{ id: string }>(`${BASE}/cases/${detail.case.id}/review-sets`, { method: "POST", body: JSON.stringify({ name }) });
			setName("");
			reload();
			setOpen(created.id);
		} catch (e) {
			toast.error(errorText(e, m.OPERATION_FAILED));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="space-y-3">
			{detail.canManage && detail.case.status !== "closed" ? (
				<div className="flex gap-2">
					<Input className="max-w-xs" value={name} onChange={(e) => setName(e.target.value)} placeholder={m.EDISCOVERY_FIELD_NAME} />
					<Button size="sm" disabled={!name.trim() || busy} onClick={create}>
						<Plus className="mr-1 h-3.5 w-3.5" />
						{m.EDISCOVERY_NEW_SET}
					</Button>
				</div>
			) : null}
			{detail.reviewSets.length ? (
				<ul className="space-y-2">
					{detail.reviewSets.map((s) => {
						const pct = s.progress.total ? Math.round((s.progress.reviewed / s.progress.total) * 100) : 0;
						return (
							<li key={s.id}>
								<button type="button" onClick={() => setOpen(s.id)} className={`${PANEL} w-full text-left hover:bg-stone-50 dark:hover:bg-stone-800/40`}>
									<div className="flex flex-wrap items-center justify-between gap-2">
										<span className="font-medium text-stone-900 dark:text-stone-100">{s.name}</span>
										<span className="text-xs text-stone-500 dark:text-stone-400">{m.EDISCOVERY_PROGRESS(s.progress.reviewed, s.progress.total)}</span>
									</div>
									<div className="mt-2 h-1.5 w-full rounded-full bg-stone-100 dark:bg-stone-800">
										<div className="h-1.5 rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
									</div>
									<div className="mt-2 flex flex-wrap gap-3 text-xs text-stone-500 dark:text-stone-400">
										{detail.tags.map((t) => (
											<span key={t}>
												{m.EDISCOVERY_TAG_LABEL(t)}: {(s.progress.byTag[t] || 0).toLocaleString()}
											</span>
										))}
									</div>
								</button>
							</li>
						);
					})}
				</ul>
			) : (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.EDISCOVERY_NO_SETS}</p>
			)}
		</div>
	);
}

export default function CaseView({ id, overview, onBack, onChanged }: { id: string; overview: Overview; onBack: () => void; onChanged: () => void }) {
	const m = getMessage();
	const [detail, setDetail] = useState<CaseDetail | null>(null);
	const [error, setError] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			setDetail(await api<CaseDetail>(`${BASE}/cases/${id}`));
			setError(null);
		} catch (e) {
			setError(errorText(e, m.EDISCOVERY_LOAD_FAILED));
		}
	}, [id, m.EDISCOVERY_LOAD_FAILED]);

	useEffect(() => {
		load();
	}, [load]);

	const reload = () => {
		load();
		onChanged();
	};

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-3">
				<Button size="sm" variant="ghost" onClick={onBack}>
					<ArrowLeft className="mr-1 h-3.5 w-3.5" />
					{m.EDISCOVERY_BACK}
				</Button>
				{detail ? (
					<>
						<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{detail.case.name}</h2>
						{detail.case.matter ? <span className="text-sm text-stone-500 dark:text-stone-400">{detail.case.matter}</span> : null}
						<StatusBadge status={detail.case.status} />
					</>
				) : null}
			</div>
			{error ? <p className="text-sm text-red-600 dark:text-red-400">{error}</p> : null}
			{!detail && !error ? <IntermediateState type="loading" /> : null}
			{detail ? (
				<>
					{detail.case.status === "closed" ? (
						<p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
							{m.EDISCOVERY_CLOSED_BANNER(detail.case.closeReason || "—")}
						</p>
					) : null}
					<Tabs defaultValue="search">
						<TabsList>
							<TabsTrigger value="search">{m.EDISCOVERY_TAB_SEARCH}</TabsTrigger>
							<TabsTrigger value="review">{m.EDISCOVERY_TAB_REVIEW}</TabsTrigger>
							<TabsTrigger value="case">{m.EDISCOVERY_TAB_CASE}</TabsTrigger>
						</TabsList>
						<TabsContent value="search">
							<SearchTab detail={detail} overview={overview} onAdded={reload} />
						</TabsContent>
						<TabsContent value="review">
							<ReviewTab detail={detail} reload={reload} />
						</TabsContent>
						<TabsContent value="case">
							<CaseTab detail={detail} overview={overview} reload={reload} />
						</TabsContent>
					</Tabs>
				</>
			) : null}
		</div>
	);
}
