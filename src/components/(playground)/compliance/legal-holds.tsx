"use client";

/**
 * Compliance → Legal holds.
 *
 * Place a hold on the data about named people and computers for a legal
 * matter; while it is active nothing about them is lost to retention. Each
 * hold shows what it keeps, can be exported as evidence, and is released —
 * with a reason — when the matter ends. Owners and admins only.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Gavel, Laptop, Plus, RefreshCw, User, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import IntermediateState from "@/components/(playground)/intermediate-state";
import EntityLink from "@/components/(playground)/collector/entity-link";
import { downloadCsv } from "@/components/(playground)/compliance/parts";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import getMessage from "@/constants/messages";

// SHIELD: page standard — every word on this page comes from the messages file.
const m = getMessage();
import { useCrossModuleLock } from "@/components/module-teaser";

type Custodian = { type: "person" | "computer"; name: string };
type Hold = {
	id: string;
	name: string;
	reference?: string | null;
	description?: string | null;
	custodians: Custodian[];
	dataFrom?: string | null;
	dataTo?: string | null;
	status: "active" | "released";
	createdByEmail?: string | null;
	createdAt: string;
	releasedByEmail?: string | null;
	releasedAt?: string | null;
	releaseReason?: string | null;
	lastPreservedAt?: string | null;
	preservedCounts: Record<string, number>;
	lastError?: string | null;
};

/** Sources as a reviewer would name them. */
const SOURCE_LABELS: Record<string, string> = m.LEGAL_HOLDS_SOURCE_LABELS;

const total = (counts: Record<string, number>) => Object.values(counts || {}).reduce((n, v) => n + (Number(v) || 0), 0);

async function api<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, { ...init, headers: getRequestHeaders({ "Content-Type": "application/json" }) });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error((body as { err?: string }).err || `HTTP ${res.status}`);
	return (body as { data: T }).data;
}

function StatusBadge({ status }: { status: string }) {
	return status === "active" ? (
		<span className="inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800 ring-1 ring-inset ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900">
			{m.LEGAL_HOLDS_STATUS_ACTIVE}
		</span>
	) : (
		<span className="inline-flex rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-600 ring-1 ring-inset ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700">
			{m.LEGAL_HOLDS_STATUS_RELEASED}
		</span>
	);
}

function CustodianChip({ c, onRemove }: { c: Custodian; onRemove?: () => void }) {
	const Icon = c.type === "person" ? User : Laptop;
	return (
		<span className="inline-flex items-center gap-1 rounded-full border border-stone-300 px-2 py-0.5 text-xs text-stone-700 dark:border-stone-700 dark:text-stone-300">
			<Icon className="h-3 w-3" />
			{c.name}
			{onRemove ? (
				<button type="button" onClick={onRemove} aria-label={m.LEGAL_HOLDS_REMOVE(c.name)}>
					<X className="h-3 w-3" />
				</button>
			) : null}
		</span>
	);
}

/** Known people and computers, to pick custodians from. */
function useKnown() {
	const [known, setKnown] = useState<Custodian[]>([]);
	// SHIELD: product modules — the roster is Security's (its discovery tier
	// where that is open); without it custodians are typed by name.
	const rosterLocked = useCrossModuleLock("/api/visibility/roster");
	useEffect(() => {
		if (rosterLocked) return;
		const end = new Date();
		const start = new Date(end.getTime() - 365 * 86400000);
		const body = (kind: string) => JSON.stringify({ kind, timeLimit: { start: start.toISOString(), end: end.toISOString() } });
		Promise.all(
			(["person", "computer"] as const).map((kind) =>
				api<{ name: string }[]>("/api/visibility/roster", { method: "POST", body: body(kind) })
					.then((rows) => rows.map((r) => ({ type: kind, name: r.name })))
					.catch(() => [])
			)
		).then((lists) => setKnown(lists.flat()));
	}, [rosterLocked]);
	return known;
}

function PlaceHoldDialog({ open, onClose, onPlaced }: { open: boolean; onClose: () => void; onPlaced: (h: Hold) => void }) {
	const known = useKnown();
	const [name, setName] = useState("");
	const [reference, setReference] = useState("");
	const [description, setDescription] = useState("");
	const [custodians, setCustodians] = useState<Custodian[]>([]);
	const [query, setQuery] = useState("");
	const [dataFrom, setDataFrom] = useState("");
	const [dataTo, setDataTo] = useState("");
	const [saving, setSaving] = useState(false);

	const suggestions = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return [];
		return known.filter((k) => k.name.toLowerCase().includes(q) && !custodians.some((c) => c.type === k.type && c.name === k.name)).slice(0, 8);
	}, [known, query, custodians]);

	const add = (c: Custodian) => {
		setCustodians((list) => (list.some((x) => x.type === c.type && x.name === c.name) ? list : [...list, c]));
		setQuery("");
	};

	const submit = async () => {
		setSaving(true);
		try {
			const hold = await api<Hold>("/api/compliance/legal-holds", {
				method: "POST",
				body: JSON.stringify({
					name,
					reference,
					description,
					custodians,
					dataFrom: dataFrom ? new Date(`${dataFrom}T00:00:00`).toISOString() : undefined,
					dataTo: dataTo ? new Date(`${dataTo}T23:59:59`).toISOString() : undefined,
				}),
			});
			toast.success(m.LEGAL_HOLDS_PLACED(total(hold.preservedCounts)));
			onPlaced(hold);
			setName("");
			setReference("");
			setDescription("");
			setCustodians([]);
			setDataFrom("");
			setDataTo("");
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.LEGAL_HOLDS_PLACE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="grid-cols-[minmax(0,1fr)] overflow-x-hidden sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{m.LEGAL_HOLDS_PLACE_TITLE}</DialogTitle>
					<DialogDescription>
						{m.LEGAL_HOLDS_PLACE_HINT}
					</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<label className="block space-y-1 text-sm">
						<span className="font-medium text-stone-800 dark:text-stone-200">{m.LEGAL_HOLDS_MATTER}</span>
						<Input value={name} onChange={(e) => setName(e.target.value)} placeholder={m.LEGAL_HOLDS_MATTER_PLACEHOLDER} />
					</label>
					<label className="block space-y-1 text-sm">
						<span className="font-medium text-stone-800 dark:text-stone-200">{m.LEGAL_HOLDS_REFERENCE} <span className="font-normal text-stone-500">{m.LEGAL_HOLDS_OPTIONAL}</span></span>
						<Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder={m.LEGAL_HOLDS_REFERENCE_PLACEHOLDER} />
					</label>
					<div className="space-y-1 text-sm">
						<span className="font-medium text-stone-800 dark:text-stone-200">{m.LEGAL_HOLDS_CUSTODIANS}</span>
						<div className="flex flex-wrap gap-1">
							{custodians.map((c) => (
								<CustodianChip key={`${c.type}:${c.name}`} c={c} onRemove={() => setCustodians((l) => l.filter((x) => x !== c))} />
							))}
						</div>
						<Input
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && query.trim()) {
									e.preventDefault();
									add(suggestions[0] || { type: "person", name: query.trim() });
								}
							}}
							placeholder={m.LEGAL_HOLDS_CUSTODIANS_PLACEHOLDER}
						/>
						{suggestions.length ? (
							<ul className="rounded-md border border-stone-200 dark:border-stone-800">
								{suggestions.map((s) => (
									<li key={`${s.type}:${s.name}`}>
										<button type="button" onClick={() => add(s)} className="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-stone-50 dark:hover:bg-stone-800">
											{s.type === "person" ? <User className="h-3.5 w-3.5" /> : <Laptop className="h-3.5 w-3.5" />}
											{s.name}
										</button>
									</li>
								))}
							</ul>
						) : query.trim() ? (
							<div className="flex gap-2 text-xs">
								<button type="button" className="underline" onClick={() => add({ type: "person", name: query.trim() })}>{m.LEGAL_HOLDS_ADD_PERSON(query.trim())}</button>
								<button type="button" className="underline" onClick={() => add({ type: "computer", name: query.trim() })}>{m.LEGAL_HOLDS_ADD_COMPUTER}</button>
							</div>
						) : null}
					</div>
					<div className="grid grid-cols-2 gap-2 text-sm">
						<label className="space-y-1">
							<span className="font-medium text-stone-800 dark:text-stone-200">{m.LEGAL_HOLDS_DATA_FROM} <span className="font-normal text-stone-500">{m.LEGAL_HOLDS_OPTIONAL}</span></span>
							<Input type="date" value={dataFrom} onChange={(e) => setDataFrom(e.target.value)} />
						</label>
						<label className="space-y-1">
							<span className="font-medium text-stone-800 dark:text-stone-200">{m.LEGAL_HOLDS_DATA_TO} <span className="font-normal text-stone-500">{m.LEGAL_HOLDS_OPTIONAL}</span></span>
							<Input type="date" value={dataTo} onChange={(e) => setDataTo(e.target.value)} />
						</label>
					</div>
					<label className="block space-y-1 text-sm">
						<span className="font-medium text-stone-800 dark:text-stone-200">{m.LEGAL_HOLDS_NOTES} <span className="font-normal text-stone-500">{m.LEGAL_HOLDS_OPTIONAL}</span></span>
						<Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={3} />
					</label>
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>{m.LEGAL_HOLDS_CANCEL}</Button>
					<Button onClick={submit} disabled={saving || !name.trim() || !custodians.length}>
						{saving ? m.LEGAL_HOLDS_PLACING : m.LEGAL_HOLDS_PLACE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function HoldSheet({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged: () => void }) {
	// SHIELD: product modules — viewing, exporting and releasing need no
	// module; preserving more is Compliance's, like placing a hold.
	const preserveLocked = useCrossModuleLock(id ? `/api/compliance/legal-holds/${id}/preserve` : "/api/compliance/legal-holds");
	const [hold, setHold] = useState<Hold | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [releasing, setReleasing] = useState(false);
	const [reason, setReason] = useState("");

	const load = useCallback(async () => {
		if (!id) return;
		try {
			setHold(await api<Hold>(`/api/compliance/legal-holds/${id}`));
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.LEGAL_HOLDS_LOAD_ONE_FAILED);
		}
	}, [id]);

	useEffect(() => {
		setHold(null);
		setReleasing(false);
		setReason("");
		load();
	}, [load]);

	const preserve = async () => {
		setBusy("preserve");
		try {
			const counts = await api<Record<string, number>>(`/api/compliance/legal-holds/${id}/preserve`, { method: "POST", body: "{}" });
			toast.success(m.LEGAL_HOLDS_PRESERVED(total(counts)));
			await load();
			onChanged();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.LEGAL_HOLDS_PRESERVE_FAILED);
		} finally {
			setBusy(null);
		}
	};

	const release = async () => {
		setBusy("release");
		try {
			await api<Hold>(`/api/compliance/legal-holds/${id}/release`, { method: "POST", body: JSON.stringify({ reason }) });
			toast.success(m.LEGAL_HOLDS_RELEASED);
			await load();
			onChanged();
			setReleasing(false);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.LEGAL_HOLDS_RELEASE_FAILED);
		} finally {
			setBusy(null);
		}
	};

	const counts = Object.entries(hold?.preservedCounts || {}).filter(([, n]) => Number(n) > 0).sort((a, b) => Number(b[1]) - Number(a[1]));

	return (
		<Sheet open={!!id} onOpenChange={(o) => !o && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-xl">
				<SheetHeader>
					<SheetTitle>{hold?.name || m.LEGAL_HOLDS_HOLD}</SheetTitle>
					<SheetDescription>{hold?.reference ? m.LEGAL_HOLDS_REFERENCE_VALUE(hold.reference) : m.LEGAL_HOLDS_HOLD}</SheetDescription>
				</SheetHeader>
				{!hold ? (
					<IntermediateState type="loading" />
				) : (
					<div className="mt-4 space-y-6 text-sm">
						<dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5">
							<dt className="text-stone-500 dark:text-stone-400">{m.LEGAL_HOLDS_STATUS}</dt>
							<dd><StatusBadge status={hold.status} /></dd>
							<dt className="text-stone-500 dark:text-stone-400">{m.LEGAL_HOLDS_PLACED_AT}</dt>
							<dd className="text-stone-900 dark:text-stone-100">{m.LEGAL_HOLDS_BY(formatDateTime(hold.createdAt), hold.createdByEmail || "—")}</dd>
							<dt className="text-stone-500 dark:text-stone-400">{m.LEGAL_HOLDS_PERIOD}</dt>
							<dd className="text-stone-900 dark:text-stone-100">
								{hold.dataFrom || hold.dataTo
									? m.LEGAL_HOLDS_PERIOD_VALUE(hold.dataFrom ? formatDateTime(hold.dataFrom, { dateStyle: "medium" }) : m.LEGAL_HOLDS_PERIOD_START, hold.dataTo ? formatDateTime(hold.dataTo, { dateStyle: "medium" }) : m.LEGAL_HOLDS_PERIOD_ONGOING)
									: m.LEGAL_HOLDS_PERIOD_ALL}
							</dd>
							{hold.status === "released" ? (
								<>
									<dt className="text-stone-500 dark:text-stone-400">{m.LEGAL_HOLDS_RELEASED_AT}</dt>
									<dd className="text-stone-900 dark:text-stone-100">
										{m.LEGAL_HOLDS_BY(formatDateTime(hold.releasedAt), hold.releasedByEmail || "—")}
										{hold.releaseReason ? <span className="block text-stone-600 dark:text-stone-300">“{hold.releaseReason}”</span> : null}
									</dd>
								</>
							) : (
								<>
									<dt className="text-stone-500 dark:text-stone-400">{m.LEGAL_HOLDS_LAST_PRESERVED}</dt>
									<dd className="text-stone-900 dark:text-stone-100">{m.LEGAL_HOLDS_LAST_PRESERVED_VALUE(hold.lastPreservedAt ? formatDateTime(hold.lastPreservedAt) : m.LEGAL_HOLDS_NOT_YET)}</dd>
								</>
							)}
						</dl>
						{hold.description ? <p className="whitespace-pre-wrap text-stone-700 dark:text-stone-300">{hold.description}</p> : null}

						<section className="space-y-2">
							<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.LEGAL_HOLDS_CUSTODIANS}</h3>
							<ul className="space-y-1">
								{hold.custodians.map((c) => (
									<li key={`${c.type}:${c.name}`} className="flex items-center gap-2">
										{c.type === "person" ? <User className="h-3.5 w-3.5 text-stone-400" /> : <Laptop className="h-3.5 w-3.5 text-stone-400" />}
										<EntityLink kind={c.type} name={c.name} />
									</li>
								))}
							</ul>
						</section>

						<section className="space-y-2">
							<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">
								{hold.status === "active" ? m.LEGAL_HOLDS_KEEPS_COUNT(total(hold.preservedCounts)) : m.LEGAL_HOLDS_KEEPS}
							</h3>
							{hold.status === "released" ? (
								<p className="text-stone-500 dark:text-stone-400">{m.LEGAL_HOLDS_RELEASED_NOTE}</p>
							) : counts.length ? (
								<ul className="space-y-1">
									{counts.map(([source, n]) => (
										<li key={source} className="flex justify-between">
											<span className="text-stone-800 dark:text-stone-200">{SOURCE_LABELS[source] || getMessage().EDISCOVERY_SOURCE_LABEL(source)}</span>
											<span className="tabular-nums text-stone-500 dark:text-stone-400">{Number(n).toLocaleString()}</span>
										</li>
									))}
								</ul>
							) : (
								<p className="text-stone-500 dark:text-stone-400">{m.LEGAL_HOLDS_NOTHING_YET}</p>
							)}
							{hold.lastError ? <p className="text-xs text-red-600 dark:text-red-400">{m.LEGAL_HOLDS_LAST_RUN(hold.lastError)}</p> : null}
						</section>

						{hold.status === "active" ? (
							<div className="space-y-3 border-t border-stone-200 pt-4 dark:border-stone-800">
								<div className="flex flex-wrap gap-2">
									{preserveLocked ? null : (
										<Button size="sm" variant="outline" onClick={preserve} disabled={!!busy}>
											<RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${busy === "preserve" ? "animate-spin" : ""}`} />
											{m.LEGAL_HOLDS_PRESERVE_NOW}
										</Button>
									)}
									<Button
										size="sm"
										variant="outline"
										disabled={!!busy}
										onClick={async () => {
											setBusy("export");
											await downloadCsv(`/api/compliance/legal-holds/${hold.id}/export`, "{}", `shield360-legal-hold_${hold.id}.jsonl`);
											setBusy(null);
										}}
									>
										<Download className="mr-1.5 h-3.5 w-3.5" />
										{busy === "export" ? m.LEGAL_HOLDS_EXPORTING : m.LEGAL_HOLDS_EXPORT}
									</Button>
									<Button size="sm" variant="outline" className="text-red-700 dark:text-red-400" onClick={() => setReleasing(true)} disabled={!!busy}>
										{m.LEGAL_HOLDS_RELEASE_HOLD}
									</Button>
								</div>
								{releasing ? (
									<div className="space-y-2 rounded-md border border-red-200 p-3 dark:border-red-900">
										<p className="text-stone-700 dark:text-stone-300">
											{m.LEGAL_HOLDS_RELEASE_WARNING}
										</p>
										<Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} placeholder={m.LEGAL_HOLDS_RELEASE_REASON} />
										<div className="flex gap-2">
											<Button size="sm" variant="destructive" onClick={release} disabled={!reason.trim() || busy === "release"}>
												{busy === "release" ? m.LEGAL_HOLDS_RELEASING : m.LEGAL_HOLDS_RELEASE}
											</Button>
											<Button size="sm" variant="outline" onClick={() => setReleasing(false)}>{m.LEGAL_HOLDS_CANCEL}</Button>
										</div>
									</div>
								) : null}
							</div>
						) : null}
					</div>
				)}
			</SheetContent>
		</Sheet>
	);
}

export default function LegalHolds() {
	const [holds, setHolds] = useState<Hold[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [placing, setPlacing] = useState(false);
	const [opened, setOpened] = useState<string | null>(null);
	// SHIELD: product modules — existing holds are always listed; placing a new
	// one needs Compliance (and the plan's legal hold feature: canCreate).
	const [canCreate, setCanCreate] = useState(true);
	const placeLocked = useCrossModuleLock("/api/compliance/legal-holds");
	// SHIELD: drill-down (C9) — ?hold=<id> opens that hold's panel (a link to one hold).
	useEffect(() => {
		const id = new URLSearchParams(globalThis.location?.search || "").get("hold");
		if (id && /^[A-Za-z0-9_-]{1,64}$/.test(id)) setOpened(id);
	}, []);

	const load = useCallback(async () => {
		try {
			const res = await fetch("/api/compliance/legal-holds", { headers: getRequestHeaders({ "Content-Type": "application/json" }) });
			const body = (await res.json().catch(() => ({}))) as { data?: Hold[]; canCreate?: boolean; err?: string };
			if (!res.ok) throw new Error(body.err || `HTTP ${res.status}`);
			setHolds(body.data || []);
			setCanCreate(body.canCreate !== false);
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : m.LEGAL_HOLDS_LOAD_FAILED);
		}
	}, []);

	useEffect(() => {
		load();
	}, [load]);

	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{error}</p>;
	if (!holds) return <IntermediateState type="loading" />;

	const active = holds.filter((h) => h.status === "active");

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-center justify-between gap-2">
				<p className="text-sm text-stone-600 dark:text-stone-300">
					{m.LEGAL_HOLDS_SUMMARY(active.length)}
				</p>
				{placeLocked || !canCreate ? (
					<span data-testid="legal-holds-place-locked" className="text-xs text-stone-500 dark:text-stone-400">
						{getMessage().LEGAL_HOLDS_PLACE_LOCKED(getMessage().MODULE_NAME(placeLocked || "compliance"))}
					</span>
				) : (
					<Button size="sm" onClick={() => setPlacing(true)}>
						<Plus className="mr-1.5 h-3.5 w-3.5" />
						{m.LEGAL_HOLDS_PLACE_A_HOLD}
					</Button>
				)}
			</div>

			{holds.length ? (
				<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
					<table className="w-full text-left text-sm">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr className="border-b border-stone-200 dark:border-stone-800">
								<th className="px-4 py-2 font-medium">{m.LEGAL_HOLDS_MATTER}</th>
								<th className="px-4 py-2 font-medium">{m.LEGAL_HOLDS_STATUS}</th>
								<th className="px-4 py-2 font-medium">{m.LEGAL_HOLDS_CUSTODIANS}</th>
								<th className="px-4 py-2 font-medium">{m.LEGAL_HOLDS_RECORDS_KEPT}</th>
								<th className="px-4 py-2 font-medium">{m.LEGAL_HOLDS_PLACED_AT}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{holds.map((h) => (
								<tr key={h.id} onClick={() => setOpened(h.id)} className="cursor-pointer border-b border-stone-100 align-top last:border-0 hover:bg-stone-50 dark:border-stone-800/60 dark:hover:bg-stone-800/40">
									<td className="px-4 py-2">
										<div className="font-medium">{h.name}</div>
										{h.reference ? <div className="text-xs text-stone-500 dark:text-stone-400">{h.reference}</div> : null}
									</td>
									<td className="px-4 py-2"><StatusBadge status={h.status} /></td>
									<td className="px-4 py-2">
										<div className="flex flex-wrap gap-1">
											{h.custodians.slice(0, 4).map((c) => <CustodianChip key={`${c.type}:${c.name}`} c={c} />)}
											{h.custodians.length > 4 ? <span className="text-xs text-stone-500">+{h.custodians.length - 4}</span> : null}
										</div>
									</td>
									<td className="px-4 py-2 tabular-nums">{h.status === "active" ? total(h.preservedCounts).toLocaleString() : "—"}</td>
									<td className="px-4 py-2 text-xs text-stone-500 dark:text-stone-400">
										{formatDateTime(h.createdAt)}
										<div>{h.createdByEmail}</div>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<Gavel className="mx-auto h-8 w-8 text-stone-400" />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{m.LEGAL_HOLDS_EMPTY}</p>
					<p className="mx-auto mt-1 max-w-lg text-sm text-stone-500 dark:text-stone-400">
						{m.LEGAL_HOLDS_EMPTY_HINT}
					</p>
				</div>
			)}

			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.LEGAL_HOLDS_FOOTNOTE}
			</p>

			<PlaceHoldDialog
				open={placing}
				onClose={() => setPlacing(false)}
				onPlaced={(h) => {
					setPlacing(false);
					load();
					setOpened(h.id);
				}}
			/>
			<HoldSheet id={opened} onClose={() => setOpened(null)} onChanged={load} />
		</div>
	);
}
