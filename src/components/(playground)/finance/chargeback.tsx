"use client";

/**
 * SHIELD: Finance → Chargeback.
 *
 * The month's statement first: the ledgers' total split between cost centres,
 * the unallocated remainder shown as its own figure, every line's working one
 * click away, and the reconciliation back to the ledger. Then the cost centres
 * with what maps to them (one at a time, or a CSV import), and the rules that
 * split shared cost. Showback or chargeback is the organisation's setting.
 * Every list has loading, empty, forbidden and failed states; people without
 * costs.manage see everything read-only.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Landmark, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Empty, Failed, Field, Forbidden, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { chargeOf } from "@/lib/platform/finance/chargeback/allocate";
import {
	ALLOCATION_METHODS,
	COST_CENTRE_KINDS,
	type AllocationMethod,
	type ChargebackConfig,
	type ChargebackMode,
	type ChargebackStatement,
	type CostCentreKind,
	type MappingImportResult,
	type StatementLine,
} from "@/lib/platform/finance/chargeback/shared";
import { getCurrentOrganisation } from "@/selectors/organisation";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { cn } from "@/lib/utils";

const HEADER_TONE = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300";
const CARD = "rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900";

class ApiError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, { ...init, cache: "no-store", headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined) });
	const body = (await res.json().catch(() => ({}))) as { data?: T; err?: string };
	if (!res.ok) throw new ApiError(body.err || getMessage().CHARGEBACK_LOAD_FAILED, res.status);
	return body.data as T;
}

type Load<T> = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: T };

function useData<T>(url: string): [Load<T>, () => void] {
	const org = useRootStore(getCurrentOrganisation) as { id?: string } | undefined;
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });
	const latest = useRef(0);
	const fetchNow = useCallback(() => {
		const id = ++latest.current;
		setLoad({ state: "loading" });
		api<T>(url)
			.then((data) => id === latest.current && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (id !== latest.current) return;
				const message = err instanceof Error ? err.message : getMessage().CHARGEBACK_LOAD_FAILED;
				setLoad(err instanceof ApiError && err.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [url]);
	useEffect(() => {
		fetchNow();
	}, [fetchNow, org?.id]);
	return [load, fetchNow];
}

const money = (v: number, currency = "USD") =>
	new Intl.NumberFormat("en-US", { style: "currency", currency: currency.length === 3 ? currency : "USD", maximumFractionDigits: 2 }).format(Number.isFinite(v) ? v : 0);

function thisMonth(): string {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

async function change<T>(url: string, method: string, body?: unknown): Promise<T | null> {
	const m = getMessage();
	try {
		const out = await api<T>(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
		toast.success(m.CHARGEBACK_SAVED);
		return out;
	} catch (err) {
		toast.error(err instanceof Error ? err.message : m.CHARGEBACK_SAVE_FAILED);
		return null;
	}
}

// ---------------------------------------------------------------- statement

/** SHIELD: drill-down (F11) — a tile opens the lines it sums (an anchor on this page). */
function Tile({ label, value, hint, tone, href }: { label: string; value: string; hint: string; tone?: string; href?: string }) {
	const body = (
		<>
			<div className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</div>
			<div className={`mt-1 text-2xl font-semibold tabular-nums ${tone || "text-stone-900 dark:text-stone-100"}`}>{value}</div>
			<div className="mt-1 text-xs text-stone-500 dark:text-stone-400">{hint}</div>
		</>
	);
	if (!href) return <div className={`${CARD} p-4`}>{body}</div>;
	return (
		<a href={href} className={`${CARD} block p-4 hover:shadow-md`}>
			{body}
		</a>
	);
}

/** SHIELD: drill-down (F11) — where a statement line's spend opens: the current environment's Costs, narrowed to it. Null for another environment's line. */
export function statementLineHref(l: Pick<StatementLine, "source" | "key" | "label" | "tenantId">, currentTenant: string | null): string | null {
	if (!currentTenant || l.tenantId !== currentTenant) return null;
	if (l.source === "department") return `/costs?${new URLSearchParams({ team: l.label || l.key }).toString()}`;
	if (l.source === "api_key") return "/costs?tab=keys#keys-per-key";
	return null;
}

function LineLabel({ l, currentTenant }: { l: StatementLine; currentTenant: string | null }) {
	const m = getMessage();
	const text = `${m.CHARGEBACK_SOURCE_LABELS[l.source]} · ${l.label} · ${l.projectName} / ${l.environment}`;
	const href = statementLineHref(l, currentTenant);
	return href ? (
		<Link href={href} className="text-sky-700 hover:underline dark:text-sky-400">
			{text}
		</Link>
	) : (
		<span className="text-stone-700 dark:text-stone-300">{text}</span>
	);
}

function Lines({ lines, currency, currentTenant }: { lines: StatementLine[]; currency: string; currentTenant: string | null }) {
	const m = getMessage();
	return (
		<ul className="mt-2 space-y-1.5 border-t border-stone-100 pt-2 dark:border-stone-800">
			{lines.map((l, i) => (
				<li key={`${l.tenantId}-${l.source}-${l.key}-${i}`} className="text-xs">
					<div className="flex flex-wrap items-baseline justify-between gap-2">
						<LineLabel l={l} currentTenant={currentTenant} />
						<span className="tabular-nums text-stone-900 dark:text-stone-100">
							{money(l.amount, currency)}
							{l.estimated ? <span className="ml-1 text-amber-700 dark:text-amber-400">({m.CHARGEBACK_ESTIMATED.toLowerCase()} {money(l.estimated, currency)})</span> : null}
						</span>
					</div>
					<p className="text-stone-500 dark:text-stone-400">{l.how}</p>
				</li>
			))}
		</ul>
	);
}

function StatementView({ month, config, onAssign }: { month: string; config: ChargebackConfig; onAssign: () => void }) {
	const m = getMessage();
	const [load, reload] = useData<ChargebackStatement>(`/api/finance/chargeback/statement?month=${encodeURIComponent(month)}`);
	const [open, setOpen] = useState<Record<string, boolean>>({});
	const [assigning, setAssigning] = useState<Record<string, string>>({});
	const currentTenant = useRootStore(getDatabaseConfigList)?.find((x) => x.isCurrent)?.id ?? null;
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message || m.CHARGEBACK_STATEMENT_FAILED} onRetry={reload} />;
	const s = load.data;
	const c = s.currency;
	const exportHref = (format: "pdf" | "csv") => `/api/finance/chargeback/statement/export?${new URLSearchParams({ month: s.month, format }).toString()}`;
	const toggle = (id: string) => setOpen((o) => ({ ...o, [id]: !o[id] }));

	const assign = async (line: StatementLine) => {
		const centre = assigning[`${line.tenantId}:${line.key}`];
		if (!centre) return;
		const kind: CostCentreKind = line.source === "api_key" ? "api_key" : "department";
		const done = await change("/api/finance/chargeback/mappings", "POST", { costCentreId: centre, kind, value: line.key });
		if (done) {
			onAssign();
			reload();
		}
	};

	return (
		<section className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{s.mode === "chargeback" ? m.CHARGEBACK_MODE_CHARGEBACK_HINT : m.CHARGEBACK_MODE_SHOWBACK_HINT}
				</p>
				<span className="flex items-center gap-1 text-xs text-stone-500 dark:text-stone-400">
					<Download className="h-3.5 w-3.5" aria-hidden />
					{m.CHARGEBACK_EXPORT}:
					<a href={exportHref("pdf")} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
						{m.CHARGEBACK_EXPORT_PDF}
					</a>
					·
					<a href={exportHref("csv")} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
						{m.CHARGEBACK_EXPORT_CSV}
					</a>
				</span>
			</div>
			<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
				<Tile href="#cb-centres" label={m.CHARGEBACK_TOTAL} value={money(s.total, c)} hint={m.CHARGEBACK_TILE_TOTAL_HINT(s.ledgers.length)} />
				<Tile href="#cb-centres" label={m.CHARGEBACK_ALLOCATED} value={money(s.allocated, c)} hint={m.CHARGEBACK_TILE_ALLOCATED_HINT(s.costCentres.filter((x) => x.amount !== 0).length)} />
				<Tile
					href="#cb-unallocated"
					label={m.CHARGEBACK_UNALLOCATED}
					value={money(s.unallocated, c)}
					hint={m.CHARGEBACK_TILE_UNALLOCATED_HINT}
					tone={s.unallocated !== 0 ? "text-amber-700 dark:text-amber-400" : undefined}
				/>
				<Tile href="#cb-centres" label={m.CHARGEBACK_ESTIMATED} value={money(s.estimated, c)} hint={m.CHARGEBACK_TILE_ESTIMATED_HINT} tone={s.estimated > 0 ? "text-amber-700 dark:text-amber-400" : undefined} />
			</div>
			<p className={`text-xs ${s.checks.reconciles ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}>
				{m.CHARGEBACK_RECONCILE(money(s.allocated, c), money(s.unallocated, c), money(s.total, c))} {s.checks.reconciles ? m.CHARGEBACK_CHECK_OK : m.CHARGEBACK_CHECK_FAILED}
			</p>

			{s.total === 0 && !s.ledgers.length ? <Empty>{m.CHARGEBACK_NO_SPEND}</Empty> : null}

			{s.costCentres.length ? (
				<ul id="cb-centres" className={`scroll-mt-4 divide-y divide-stone-200 dark:divide-stone-800 ${CARD}`}>
					{s.costCentres.map((cc) => (
						<li key={cc.id} className="p-4">
							<div className="flex flex-wrap items-baseline justify-between gap-2">
								<span className="text-sm font-medium text-stone-900 dark:text-stone-100">
									{cc.name} <span className="text-xs font-normal text-stone-500 dark:text-stone-400">{cc.code}</span>
								</span>
								<span className="text-sm tabular-nums text-stone-900 dark:text-stone-100">
									{s.mode === "chargeback" ? `${m.CHARGEBACK_COL_CHARGED}: ` : ""}
									{money(chargeOf(cc, s.mode), c)}
								</span>
							</div>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.CHARGEBACK_CENTRE_LINE(money(cc.amount, c), money(cc.estimated, c), money(cc.billed, c))}</p>
							{cc.lines.length ? (
								<button type="button" onClick={() => toggle(cc.id)} aria-expanded={!!open[cc.id]} className="mt-1 text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
									{open[cc.id] ? m.CHARGEBACK_HIDE_LINES : m.CHARGEBACK_SHOW_LINES(cc.lines.length)}
								</button>
							) : null}
							{open[cc.id] ? <Lines lines={cc.lines} currency={c} currentTenant={currentTenant} /> : null}
						</li>
					))}
				</ul>
			) : (
				<Empty>{m.CHARGEBACK_NO_CENTRES}</Empty>
			)}

			{s.unallocatedLines.length ? (
				<div id="cb-unallocated" className={`${CARD} scroll-mt-4 p-4`}>
					<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
						{m.CHARGEBACK_UNALLOCATED} · {money(s.unallocated, c)}
					</h3>
					<ul className="mt-2 space-y-2">
						{s.unallocatedLines.map((l, i) => {
							const key = `${l.tenantId}:${l.key}`;
							const assignable = config.canManage && config.costCentres.length > 0 && (l.source === "department" || l.source === "api_key");
							return (
								<li key={`${key}-${i}`} className="text-xs">
									<div className="flex flex-wrap items-baseline justify-between gap-2">
										<LineLabel l={l} currentTenant={currentTenant} />
										<span className="tabular-nums text-stone-900 dark:text-stone-100">{money(l.amount, c)}</span>
									</div>
									<p className="text-stone-500 dark:text-stone-400">{l.how}</p>
									{assignable ? (
										<div className="mt-1 flex items-center gap-2">
											<select
												className={cn(SELECT_CLASSES, "h-7 w-auto text-xs")}
												aria-label={m.CHARGEBACK_ASSIGN}
												value={assigning[key] ?? ""}
												onChange={(e) => setAssigning((a) => ({ ...a, [key]: e.target.value }))}
											>
												<option value="">{m.CHARGEBACK_ASSIGN_PICK}</option>
												{config.costCentres.map((cc) => (
													<option key={cc.id} value={cc.id}>
														{cc.name} ({cc.code})
													</option>
												))}
											</select>
											<DemoReadOnly>
												<Button size="sm" variant="outline" className="h-7" disabled={!assigning[key]} onClick={() => assign(l)}>
													{m.CHARGEBACK_ASSIGN}
												</Button>
											</DemoReadOnly>
										</div>
									) : null}
								</li>
							);
						})}
					</ul>
				</div>
			) : null}

			<details className={`${CARD} p-4 text-xs text-stone-600 dark:text-stone-400`}>
				<summary className="cursor-pointer font-medium text-stone-800 dark:text-stone-200">{m.CHARGEBACK_SECTION_LEDGERS}</summary>
				<ul className="mt-2 space-y-1">
					{s.ledgers.map((l) => (
						<li key={l.tenantId} className="flex flex-wrap justify-between gap-2">
							<span>
								{l.projectName} / {l.environment}
							</span>
							<span className="tabular-nums">
								{m.CHARGEBACK_LEDGER_LINE(money(l.total, c), money(l.estimated, c), l.lastBillDay ?? "—", l.checksOk ? m.CHARGEBACK_CHECKS_PASS : m.CHARGEBACK_CHECKS_FAIL)}
							</span>
						</li>
					))}
				</ul>
				<p className="mt-2">{m.CHARGEBACK_LEDGER_SOURCE}</p>
				<ul className="mt-2 list-disc space-y-0.5 pl-5">
					{[...s.notes, ...s.skipped.map((x) => m.CHARGEBACK_SKIPPED_LINE(`${x.projectName} / ${x.environment}`, x.reason)), m.CHARGEBACK_METHOD_NOTE].map((n) => (
						<li key={n}>{n}</li>
					))}
				</ul>
			</details>
		</section>
	);
}

// ------------------------------------------------------------- cost centres

function CentreForm({ config, onDone }: { config: ChargebackConfig; onDone: () => void }) {
	const m = getMessage();
	const [name, setName] = useState("");
	const [code, setCode] = useState("");
	const [owner, setOwner] = useState("");
	const [busy, setBusy] = useState(false);
	const save = async () => {
		setBusy(true);
		const done = await change("/api/finance/chargeback/cost-centres", "POST", { name: name.trim(), code: code.trim(), ownerUserId: owner || null });
		setBusy(false);
		if (done) {
			setName("");
			setCode("");
			setOwner("");
			onDone();
		}
	};
	return (
		<div className="grid gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)_auto] sm:items-end">
			<Field label={m.CHARGEBACK_CENTRE_NAME}>
				<Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
			</Field>
			<Field label={m.CHARGEBACK_CENTRE_CODE}>
				<Input value={code} maxLength={40} onChange={(e) => setCode(e.target.value)} />
			</Field>
			<Field label={m.CHARGEBACK_CENTRE_OWNER}>
				<select className={SELECT_CLASSES} value={owner} onChange={(e) => setOwner(e.target.value)}>
					<option value="">{m.CHARGEBACK_NO_OWNER}</option>
					{config.members.map((u) => (
						<option key={u.id} value={u.id}>
							{u.email}
						</option>
					))}
				</select>
			</Field>
			<DemoReadOnly>
				<Button onClick={save} disabled={busy || !name.trim() || !code.trim()}>
					<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.CHARGEBACK_CENTRE_ADD}
				</Button>
			</DemoReadOnly>
		</div>
	);
}

function MappingForm({ centreId, config, onDone }: { centreId: string; config: ChargebackConfig; onDone: () => void }) {
	const m = getMessage();
	const [kind, setKind] = useState<CostCentreKind>("department");
	const [value, setValue] = useState("");
	const save = async () => {
		const done = await change<{ moved: boolean }>("/api/finance/chargeback/mappings", "POST", { costCentreId: centreId, kind, value: value.trim() });
		if (done) {
			if (done.moved) toast.message(m.CHARGEBACK_MAPPING_MOVED);
			setValue("");
			onDone();
		}
	};
	return (
		<div className="mt-2 flex flex-wrap items-center gap-2">
			<select className={cn(SELECT_CLASSES, "h-8 w-auto text-xs")} aria-label={m.CHARGEBACK_MAPPING_KIND} value={kind} onChange={(e) => (setKind(e.target.value as CostCentreKind), setValue(""))}>
				{COST_CENTRE_KINDS.map((k) => (
					<option key={k} value={k}>
						{m.CHARGEBACK_KIND_LABELS[k]}
					</option>
				))}
			</select>
			{kind === "project" ? (
				<select className={cn(SELECT_CLASSES, "h-8 w-auto text-xs")} aria-label={m.CHARGEBACK_MAPPING_VALUE} value={value} onChange={(e) => setValue(e.target.value)}>
					<option value="">{m.CHARGEBACK_ASSIGN_PICK}</option>
					{config.projects.map((p) => (
						<option key={p.id} value={p.id}>
							{p.name}
						</option>
					))}
				</select>
			) : (
				<Input className="h-8 w-56 text-xs" aria-label={m.CHARGEBACK_MAPPING_VALUE} placeholder={m.CHARGEBACK_MAPPING_PLACEHOLDERS[kind]} value={value} maxLength={256} onChange={(e) => setValue(e.target.value)} />
			)}
			<DemoReadOnly>
				<Button size="sm" variant="outline" className="h-8" disabled={!value.trim()} onClick={save}>
					{m.CHARGEBACK_MAPPING_ADD}
				</Button>
			</DemoReadOnly>
		</div>
	);
}

function ImportPanel({ onDone }: { onDone: () => void }) {
	const m = getMessage();
	const [csv, setCsv] = useState("");
	const [result, setResult] = useState<MappingImportResult | null>(null);
	const [busy, setBusy] = useState(false);
	const run = async (dryRun: boolean) => {
		setBusy(true);
		try {
			const out = await api<MappingImportResult>("/api/finance/chargeback/mappings/import", { method: "POST", body: JSON.stringify({ csv, dryRun }) });
			setResult(out);
			if (!dryRun && !out.errors.length) {
				toast.success(m.CHARGEBACK_SAVED);
				onDone();
			}
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.CHARGEBACK_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<details className={`${CARD} p-4 text-sm`}>
			<summary className="cursor-pointer font-medium text-stone-800 dark:text-stone-200">{m.CHARGEBACK_IMPORT_TITLE}</summary>
			<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.CHARGEBACK_IMPORT_HINT}</p>
			<input
				type="file"
				accept=".csv,text/csv"
				aria-label={m.CHARGEBACK_IMPORT_FILE}
				className="mt-2 block text-xs text-stone-700 dark:text-stone-300"
				onChange={async (e) => {
					const file = e.target.files?.[0];
					if (file) setCsv(await file.text());
					setResult(null);
				}}
			/>
			<textarea
				className="mt-2 min-h-24 w-full rounded-md border border-stone-200 bg-white p-2 font-mono text-xs text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100"
				aria-label={m.CHARGEBACK_IMPORT_TITLE}
				placeholder={m.CHARGEBACK_IMPORT_PLACEHOLDER}
				value={csv}
				onChange={(e) => (setCsv(e.target.value), setResult(null))}
			/>
			<div className="mt-2 flex gap-2">
				<Button size="sm" variant="outline" disabled={busy || !csv.trim()} onClick={() => run(true)}>
					{m.CHARGEBACK_IMPORT_CHECK}
				</Button>
				<DemoReadOnly>
					<Button size="sm" disabled={busy || !csv.trim() || !result || !result.dryRun || result.errors.length > 0} onClick={() => run(false)}>
						{m.CHARGEBACK_IMPORT_APPLY}
					</Button>
				</DemoReadOnly>
			</div>
			{result ? (
				result.errors.length ? (
					<ul role="alert" className="mt-2 space-y-0.5 text-xs text-red-700 dark:text-red-400">
						<li className="font-medium">{m.CHARGEBACK_IMPORT_ERRORS}</li>
						{result.errors.map((e) => (
							<li key={`${e.line}-${e.message}`}>{m.CHARGEBACK_IMPORT_LINE(e.line, e.message)}</li>
						))}
					</ul>
				) : (
					<p role="status" className="mt-2 text-xs text-stone-600 dark:text-stone-300">
						{m.CHARGEBACK_IMPORT_RESULT(result.applied, result.createdCostCentres, result.moved, result.dryRun)}
					</p>
				)
			) : null}
		</details>
	);
}

function CentresSection({ config, reload }: { config: ChargebackConfig; reload: () => void }) {
	const m = getMessage();
	const remove = async (url: string) => {
		if (await change(url, "DELETE")) reload();
	};
	return (
		<section className="space-y-3">
			<div className="space-y-0.5">
				<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{m.CHARGEBACK_CENTRES_TITLE}</h2>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.CHARGEBACK_CENTRES_HINT}</p>
			</div>
			{config.canManage ? (
				<div className={`${CARD} p-4`}>
					<CentreForm config={config} onDone={reload} />
				</div>
			) : null}
			{!config.costCentres.length ? (
				<Empty>{config.canManage ? m.CHARGEBACK_NO_CENTRES : m.CHARGEBACK_NO_CENTRES_READ_ONLY}</Empty>
			) : (
				<ul className={`divide-y divide-stone-200 dark:divide-stone-800 ${CARD}`}>
					{config.costCentres.map((cc) => (
						<li key={cc.id} className="p-4">
							<div className="flex flex-wrap items-start justify-between gap-2">
								<div>
									<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{cc.name}</span>{" "}
									<span className="text-xs text-stone-500 dark:text-stone-400">{cc.code}</span>
									{cc.ownerEmail ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.CHARGEBACK_OWNER(cc.ownerEmail)}</p> : null}
								</div>
								{config.canManage ? (
									<DemoReadOnly>
										<Button size="sm" variant="ghost" aria-label={`${m.CHARGEBACK_CENTRE_DELETE} ${cc.name}`} onClick={() => window.confirm(m.CHARGEBACK_CENTRE_DELETE_CONFIRM(cc.name)) && remove(`/api/finance/chargeback/cost-centres/${cc.id}`)}>
											<Trash2 className="h-3.5 w-3.5" aria-hidden />
										</Button>
									</DemoReadOnly>
								) : null}
							</div>
							{cc.mappings.length ? (
								<ul className="mt-2 flex flex-wrap gap-1.5">
									{cc.mappings.map((x) => (
										<li key={x.id} className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-xs text-stone-700 dark:bg-stone-800 dark:text-stone-300">
											{m.CHARGEBACK_KIND_LABELS[x.kind]}: {x.label}
											{config.canManage ? (
												<button type="button" aria-label={`${m.CHARGEBACK_MAPPING_REMOVE} ${x.label}`} onClick={() => remove(`/api/finance/chargeback/mappings/${x.id}`)}>
													<X className="h-3 w-3" aria-hidden />
												</button>
											) : null}
										</li>
									))}
								</ul>
							) : (
								<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{m.CHARGEBACK_NO_MAPPINGS}</p>
							)}
							{config.canManage ? <MappingForm centreId={cc.id} config={config} onDone={reload} /> : null}
						</li>
					))}
				</ul>
			)}
			{config.canManage ? <ImportPanel onDone={reload} /> : null}
		</section>
	);
}

// -------------------------------------------------------------------- rules

function RuleForm({ config, onDone }: { config: ChargebackConfig; onDone: () => void }) {
	const m = getMessage();
	const [name, setName] = useState("");
	const [projectId, setProjectId] = useState("");
	const [method, setMethod] = useState<AllocationMethod>("even");
	const [targets, setTargets] = useState<Record<string, string>>({});
	const chosen = Object.entries(targets);
	const save = async () => {
		const body = {
			name: name.trim(),
			projectId: projectId || null,
			method,
			targets: chosen.map(([costCentreId, percent]) => ({ costCentreId, ...(method === "fixed" ? { percent: Number(percent) } : {}) })),
		};
		if (await change("/api/finance/chargeback/rules", "POST", body)) {
			setName("");
			setTargets({});
			onDone();
		}
	};
	return (
		<div className="space-y-2">
			<div className="grid gap-2 sm:grid-cols-3">
				<Field label={m.CHARGEBACK_RULE_NAME}>
					<Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
				</Field>
				<Field label={m.CHARGEBACK_RULE_PROJECT}>
					<select className={SELECT_CLASSES} value={projectId} onChange={(e) => setProjectId(e.target.value)}>
						<option value="">{m.CHARGEBACK_RULE_ALL_PROJECTS}</option>
						{config.projects.map((p) => (
							<option key={p.id} value={p.id}>
								{p.name}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.CHARGEBACK_RULE_METHOD} help={m.CHARGEBACK_METHOD_HINTS[method]}>
					<select className={SELECT_CLASSES} value={method} onChange={(e) => setMethod(e.target.value as AllocationMethod)}>
						{ALLOCATION_METHODS.map((x) => (
							<option key={x} value={x}>
								{m.CHARGEBACK_METHOD_LABELS[x]}
							</option>
						))}
					</select>
				</Field>
			</div>
			<fieldset className="space-y-1 text-sm">
				<legend className="font-medium text-stone-800 dark:text-stone-200">{m.CHARGEBACK_RULE_TARGETS}</legend>
				{config.costCentres.map((cc) => (
					<label key={cc.id} className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-300">
						<input
							type="checkbox"
							checked={cc.id in targets}
							onChange={(e) =>
								setTargets((t) => {
									const next = { ...t };
									if (e.target.checked) next[cc.id] = "";
									else delete next[cc.id];
									return next;
								})
							}
						/>
						{cc.name} ({cc.code})
						{method === "fixed" && cc.id in targets ? (
							<Input
								className="h-7 w-20 text-xs"
								type="number"
								min={0.01}
								max={100}
								step="0.01"
								aria-label={m.CHARGEBACK_RULE_PERCENT}
								value={targets[cc.id]}
								onChange={(e) => setTargets((t) => ({ ...t, [cc.id]: e.target.value }))}
							/>
						) : null}
					</label>
				))}
			</fieldset>
			<DemoReadOnly>
				<Button size="sm" onClick={save} disabled={!name.trim() || !chosen.length}>
					<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.CHARGEBACK_RULE_ADD}
				</Button>
			</DemoReadOnly>
		</div>
	);
}

function RulesSection({ config, reload }: { config: ChargebackConfig; reload: () => void }) {
	const m = getMessage();
	const names = useMemo(() => new Map(config.costCentres.map((c) => [c.id, c.name])), [config.costCentres]);
	return (
		<section className="space-y-3">
			<div className="space-y-0.5">
				<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{m.CHARGEBACK_RULES_TITLE}</h2>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.CHARGEBACK_RULES_HINT}</p>
			</div>
			{config.canManage && config.costCentres.length ? (
				<div className={`${CARD} p-4`}>
					<RuleForm config={config} onDone={reload} />
				</div>
			) : null}
			{!config.rules.length ? (
				<Empty>{m.CHARGEBACK_NO_RULES}</Empty>
			) : (
				<ul className={`divide-y divide-stone-200 dark:divide-stone-800 ${CARD}`}>
					{config.rules.map((r) => (
						<li key={r.id} className="flex flex-wrap items-start justify-between gap-2 p-4">
							<div className="min-w-0">
								<p className="text-sm font-medium text-stone-900 dark:text-stone-100">
									{r.name} {!r.enabled ? <span className="text-xs font-normal text-stone-500">({m.CHARGEBACK_RULE_OFF})</span> : null}
								</p>
								<p className="text-xs text-stone-500 dark:text-stone-400">
									{[r.projectName ?? m.CHARGEBACK_RULE_ALL_PROJECTS, m.CHARGEBACK_METHOD_LABELS[r.method], r.targets.map((t) => `${names.get(t.costCentreId) ?? t.costCentreId}${t.percent !== null ? ` ${t.percent}%` : ""}`).join(", ")].join(" · ")}
								</p>
							</div>
							{config.canManage ? (
								<div className="flex gap-1">
									<DemoReadOnly>
										<Button size="sm" variant="outline" onClick={async () => (await change(`/api/finance/chargeback/rules/${r.id}`, "PATCH", { enabled: !r.enabled })) && reload()}>
											{r.enabled ? m.CHARGEBACK_RULE_DISABLE : m.CHARGEBACK_RULE_ENABLE}
										</Button>
									</DemoReadOnly>
									<DemoReadOnly>
										<Button size="sm" variant="ghost" aria-label={`${m.CHARGEBACK_RULE_DELETE} ${r.name}`} onClick={async () => (await change(`/api/finance/chargeback/rules/${r.id}`, "DELETE")) && reload()}>
											<Trash2 className="h-3.5 w-3.5" aria-hidden />
										</Button>
									</DemoReadOnly>
								</div>
							) : null}
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

// --------------------------------------------------------------------- page

export default function Chargeback() {
	const m = getMessage();
	const [month, setMonth] = useState(thisMonth);
	const [config, reload] = useData<ChargebackConfig>("/api/finance/chargeback");
	const [statementKey, setStatementKey] = useState(0);

	const setMode = async (mode: ChargebackMode) => {
		if (await change("/api/finance/chargeback", "PATCH", { mode })) {
			reload();
			setStatementKey((k) => k + 1);
		}
	};
	const refresh = () => {
		reload();
		setStatementKey((k) => k + 1);
	};

	let body: React.ReactNode;
	if (config.state === "loading") body = <Loading />;
	else if (config.state === "forbidden") body = <Forbidden message={config.message || m.CHARGEBACK_FORBIDDEN} />;
	else if (config.state === "error") body = <Failed message={config.message} onRetry={reload} />;
	else {
		const c = config.data;
		body = (
			<>
				{!c.canManage ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.CHARGEBACK_READ_ONLY}</p> : null}
				<StatementView key={`${month}-${statementKey}`} month={month} config={c} onAssign={reload} />
				<CentresSection config={c} reload={refresh} />
				<RulesSection config={c} reload={refresh} />
			</>
		);
	}

	const mode = config.state === "ready" ? config.data.mode : null;
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.NAV_GROUP_SPEND} title={m.CHARGEBACK_TITLE} description={m.CHARGEBACK_DESCRIPTION} icon={<Landmark className="h-4 w-4" />} tone={HEADER_TONE} />
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				<Link href="/finance" className="text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
					{m.CHARGEBACK_BACK_TO_FINANCE}
				</Link>
				<div className="flex flex-wrap items-center gap-3">
					<label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
						{m.CHARGEBACK_MONTH}
						<Input type="month" className="h-8 w-40 text-xs" value={month} max={thisMonth()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
					</label>
					{mode ? (
						<div role="radiogroup" aria-label={m.CHARGEBACK_MODE_LABEL} className="flex overflow-hidden rounded-md border border-stone-200 text-xs dark:border-stone-700">
							{(["showback", "chargeback"] as const).map((x) => (
								<button
									key={x}
									type="button"
									role="radio"
									aria-checked={mode === x}
									disabled={config.state !== "ready" || !config.data.canManage || mode === x}
									onClick={() => setMode(x)}
									className={`px-3 py-1.5 ${mode === x ? "bg-emerald-50 font-medium text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200" : "text-stone-600 dark:text-stone-300"}`}
								>
									{x === "chargeback" ? m.CHARGEBACK_MODE_CHARGEBACK : m.CHARGEBACK_MODE_SHOWBACK}
								</button>
							))}
						</div>
					) : null}
				</div>
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">{body}</div>
		</div>
	);
}
