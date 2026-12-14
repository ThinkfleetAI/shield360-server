"use client";

/**
 * SHIELD: Costs → Customers — where margin's revenue comes from, and the
 * Base316 usage push.
 *
 *   Revenue     per customer per month: entered by hand, imported from CSV,
 *               or synced from a Base316 connector (MRR). A month entered or
 *               imported is never overwritten by a sync.
 *   Settings    the cost-share threshold a customer is flagged past, and
 *               whether tenant ids are stored hashed (user ids always are).
 *   Base316     for each Base316 connector: preview the usage push (nothing
 *               is sent until the current meter, unit and value property were
 *               previewed) and the log of what was pushed.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Panel } from "@/components/(playground)/compliance/parts";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { monthKey, type UsagePushLogRow, type UsagePushPreview } from "@/lib/platform/end-customers/shared";
import { getRequestHeaders } from "@/utils/api";

type RevenueRowView = { customerId: string; month: string; amount: number; currency: string; source: string };
type Settings = { hashTenantIds: boolean; costShareThreshold: number };
type Connector = { id: string; name: string; type: string; category?: string; environment?: string };
type Preview = UsagePushPreview & { meter: { key: string; name?: string; aggregation: string; valueProperty: string | null; unit?: string } | null };

const BUTTON = "rounded-md border border-stone-200 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50 dark:border-stone-700 dark:text-stone-200 dark:hover:bg-stone-800";
const TH = "px-2 py-1.5 text-left font-medium";
const TD = "px-2 py-1";

async function api<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, { ...init, cache: "no-store", headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined) });
	const body = (await response.json().catch(() => ({}))) as { data?: T; err?: string };
	if (!response.ok) throw new Error(body.err || getMessage().END_CUSTOMERS_REQUEST_FAILED);
	return body.data as T;
}

function RevenueEditor({ onChanged }: { onChanged: () => void }) {
	const m = getMessage();
	const [month, setMonth] = useState(() => monthKey(new Date()));
	const [rows, setRows] = useState<RevenueRowView[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [form, setForm] = useState({ customer: "", amount: "", currency: "USD" });
	const [csv, setCsv] = useState("");
	const [busy, setBusy] = useState(false);
	const [note, setNote] = useState<string | null>(null);

	const load = useCallback(() => {
		setError(null);
		api<{ rows: RevenueRowView[] }>(`/api/costs/customers/revenue?month=${encodeURIComponent(month)}`)
			.then((data) => setRows(data.rows))
			.catch((err: Error) => setError(err.message));
	}, [month]);
	useEffect(load, [load]);

	const run = async (work: () => Promise<string | null>) => {
		setBusy(true);
		setError(null);
		setNote(null);
		try {
			setNote(await work());
			load();
			onChanged();
		} catch (err) {
			setError((err as Error).message);
		} finally {
			setBusy(false);
		}
	};

	const save = () =>
		run(async () => {
			await api("/api/costs/customers/revenue", { method: "PUT", body: JSON.stringify({ customer: form.customer, month, amount: form.amount, currency: form.currency }) });
			setForm({ customer: "", amount: "", currency: form.currency });
			return m.END_CUSTOMERS_REVENUE_SAVED;
		});
	const remove = (customer: string) => run(async () => (await api("/api/costs/customers/revenue", { method: "DELETE", body: JSON.stringify({ customer, month }) }), null));
	const importCsv = () =>
		run(async () => {
			const result = await api<{ imported: number }>("/api/costs/customers/revenue/import", { method: "POST", body: JSON.stringify({ csv }) });
			setCsv("");
			return m.END_CUSTOMERS_CSV_IMPORTED(result.imported);
		});

	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-end gap-2">
				<label className="text-xs text-stone-600 dark:text-stone-300">
					{m.END_CUSTOMERS_REVENUE_MONTH}
					<Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="mt-1 h-8 w-40 text-xs" />
				</label>
				<label className="text-xs text-stone-600 dark:text-stone-300">
					{m.END_CUSTOMERS_COL_CUSTOMER}
					<Input value={form.customer} maxLength={256} onChange={(e) => setForm({ ...form, customer: e.target.value })} className="mt-1 h-8 w-48 text-xs" />
				</label>
				<label className="text-xs text-stone-600 dark:text-stone-300">
					{m.END_CUSTOMERS_REVENUE_AMOUNT}
					<Input type="number" min={0} step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className="mt-1 h-8 w-32 text-xs" />
				</label>
				<label className="text-xs text-stone-600 dark:text-stone-300">
					{m.END_CUSTOMERS_REVENUE_CURRENCY}
					<Input value={form.currency} maxLength={3} onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })} className="mt-1 h-8 w-20 text-xs" />
				</label>
				<button type="button" className={BUTTON} disabled={busy || !form.customer.trim() || form.amount === ""} onClick={save}>
					{m.END_CUSTOMERS_REVENUE_SAVE}
				</button>
			</div>

			{error ? <p className="text-xs text-red-700 dark:text-red-300">{error}</p> : null}
			{note ? <p className="text-xs text-emerald-700 dark:text-emerald-300">{note}</p> : null}

			{rows === null ? null : rows.length ? (
				<table className="w-full text-xs">
					<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
						<tr>
							<th className={TH}>{m.END_CUSTOMERS_COL_CUSTOMER}</th>
							<th className={`${TH} text-right`}>{m.END_CUSTOMERS_REVENUE_AMOUNT}</th>
							<th className={TH}>{m.END_CUSTOMERS_REVENUE_SOURCE}</th>
							<th className={TH}>
								<span className="sr-only">{m.END_CUSTOMERS_REVENUE_REMOVE}</span>
							</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-stone-100 text-stone-800 dark:divide-stone-800 dark:text-stone-200">
						{rows.map((row) => (
							<tr key={row.customerId}>
								<td className={`${TD} font-mono`}>{row.customerId}</td>
								<td className={`${TD} text-right tabular-nums`}>
									{row.amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {row.currency}
								</td>
								<td className={TD}>{m.END_CUSTOMERS_SOURCE_LABELS[row.source] || row.source}</td>
								<td className={`${TD} text-right`}>
									<button type="button" className="text-red-700 hover:underline disabled:opacity-50 dark:text-red-300" disabled={busy} onClick={() => remove(row.customerId)}>
										{m.END_CUSTOMERS_REVENUE_REMOVE}
									</button>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.END_CUSTOMERS_REVENUE_EMPTY}</p>
			)}

			<div className="space-y-1 border-t border-stone-100 pt-3 dark:border-stone-800">
				<label htmlFor="revenue-csv" className="text-xs font-medium text-stone-700 dark:text-stone-200">
					{m.END_CUSTOMERS_CSV_LABEL}
				</label>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.END_CUSTOMERS_CSV_HELP}</p>
				<textarea
					id="revenue-csv"
					value={csv}
					onChange={(e) => setCsv(e.target.value)}
					rows={4}
					placeholder={"customer,month,amount,currency\nacme,2026-10,1200,USD"}
					className="w-full rounded-md border border-stone-200 bg-white p-2 font-mono text-xs text-stone-800 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-200"
				/>
				<button type="button" className={BUTTON} disabled={busy || !csv.trim()} onClick={importCsv}>
					{m.END_CUSTOMERS_CSV_IMPORT}
				</button>
			</div>
		</div>
	);
}

function SettingsForm({ onChanged }: { onChanged: () => void }) {
	const m = getMessage();
	const [settings, setSettings] = useState<Settings | null>(null);
	const [share, setShare] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [saved, setSaved] = useState(false);

	useEffect(() => {
		api<{ settings: Settings }>("/api/costs/customers/settings")
			.then((data) => {
				setSettings(data.settings);
				setShare(String(Math.round(data.settings.costShareThreshold * 1000) / 10));
			})
			.catch((err: Error) => setError(err.message));
	}, []);

	const save = async (next: Partial<Settings>) => {
		setError(null);
		setSaved(false);
		try {
			const data = await api<{ settings: Settings }>("/api/costs/customers/settings", { method: "PUT", body: JSON.stringify(next) });
			setSettings(data.settings);
			setSaved(true);
			onChanged();
		} catch (err) {
			setError((err as Error).message);
		}
	};

	if (!settings) return error ? <p className="text-xs text-red-700 dark:text-red-300">{error}</p> : null;
	return (
		<div className="space-y-3 text-xs text-stone-700 dark:text-stone-200">
			<div className="flex flex-wrap items-end gap-2">
				<label>
					{m.END_CUSTOMERS_THRESHOLD_LABEL}
					<Input type="number" min={1} max={1000} step="1" value={share} onChange={(e) => setShare(e.target.value)} className="mt-1 h-8 w-28 text-xs" />
				</label>
				<button type="button" className={BUTTON} disabled={share === ""} onClick={() => save({ costShareThreshold: Number(share) / 100 })}>
					{m.END_CUSTOMERS_REVENUE_SAVE}
				</button>
			</div>
			<p className="text-stone-500 dark:text-stone-400">{m.END_CUSTOMERS_THRESHOLD_HELP}</p>
			<label className="flex items-start gap-2">
				<input type="checkbox" className="mt-0.5" checked={settings.hashTenantIds} onChange={(e) => save({ hashTenantIds: e.target.checked })} />
				<span>
					<span className="font-medium">{m.END_CUSTOMERS_HASH_TENANTS_LABEL}</span>
					<span className="block text-stone-500 dark:text-stone-400">{m.END_CUSTOMERS_HASH_TENANTS_HELP}</span>
				</span>
			</label>
			{error ? <p className="text-red-700 dark:text-red-300">{error}</p> : null}
			{saved ? <p className="text-emerald-700 dark:text-emerald-300">{m.END_CUSTOMERS_SETTINGS_SAVED}</p> : null}
		</div>
	);
}

function Base316Connector({ connector }: { connector: Connector }) {
	const m = getMessage();
	const [preview, setPreview] = useState<Preview | null>(null);
	const [log, setLog] = useState<UsagePushLogRow[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const loadLog = useCallback(() => {
		api<UsagePushLogRow[]>(`/api/costs/customers/base316/pushes?connectorId=${encodeURIComponent(connector.id)}`)
			.then(setLog)
			.catch((err: Error) => setError(err.message));
	}, [connector.id]);
	useEffect(loadLog, [loadLog]);

	const runPreview = async () => {
		setBusy(true);
		setError(null);
		try {
			setPreview(await api<Preview>("/api/costs/customers/base316/preview", { method: "POST", body: JSON.stringify({ connectorId: connector.id }) }));
		} catch (err) {
			setError((err as Error).message);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="space-y-2 border-t border-stone-100 pt-3 first:border-t-0 first:pt-0 dark:border-stone-800">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{connector.name}</p>
				<button type="button" className={BUTTON} disabled={busy} onClick={runPreview}>
					{m.END_CUSTOMERS_PREVIEW_BUTTON}
				</button>
			</div>
			{error ? <p className="text-xs text-red-700 dark:text-red-300">{error}</p> : null}
			{preview ? (
				<div className="space-y-1 text-xs text-stone-700 dark:text-stone-200">
					<p>{m.END_CUSTOMERS_PREVIEW_SUMMARY(preview.meterEvent, preview.unit, preview.valueProperty, preview.matched, preview.unmatched)}</p>
					<p className={preview.meter ? "text-stone-500 dark:text-stone-400" : "text-amber-700 dark:text-amber-300"}>
						{preview.meter ? m.END_CUSTOMERS_PREVIEW_METER(preview.meter.key, preview.meter.aggregation, preview.meter.valueProperty) : m.END_CUSTOMERS_PREVIEW_NO_METER(preview.meterEvent)}
					</p>
					{preview.rows.length ? (
						<table className="w-full">
							<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
								<tr>
									<th className={TH}>{m.END_CUSTOMERS_COL_CUSTOMER}</th>
									<th className={TH}>{m.END_CUSTOMERS_PREVIEW_BASE316}</th>
									<th className={`${TH} text-right`}>{m.END_CUSTOMERS_PREVIEW_QUANTITY}</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
								{preview.rows.slice(0, 50).map((row) => (
									<tr key={row.customer}>
										<td className={`${TD} font-mono`}>{row.customer}</td>
										<td className={TD}>{row.matched ? row.name || row.externalRef : <span className="text-amber-700 dark:text-amber-300">{m.END_CUSTOMERS_PREVIEW_UNMATCHED}</span>}</td>
										<td className={`${TD} text-right tabular-nums`}>{row.quantity.toLocaleString("en-US")}</td>
									</tr>
								))}
							</tbody>
						</table>
					) : (
						<p className="text-stone-500 dark:text-stone-400">{m.END_CUSTOMERS_PREVIEW_EMPTY}</p>
					)}
					<p className="text-stone-500 dark:text-stone-400">{m.END_CUSTOMERS_PREVIEW_NEXT}</p>
				</div>
			) : null}
			<details className="text-xs text-stone-700 dark:text-stone-200">
				<summary className="cursor-pointer font-medium">{m.END_CUSTOMERS_PUSH_LOG(log?.length ?? 0)}</summary>
				{log && log.length ? (
					<table className="mt-2 w-full">
						<thead className="border-b border-stone-200 text-stone-500 dark:border-stone-800 dark:text-stone-400">
							<tr>
								<th className={TH}>{m.END_CUSTOMERS_PUSH_HOUR}</th>
								<th className={TH}>{m.END_CUSTOMERS_COL_CUSTOMER}</th>
								<th className={`${TH} text-right`}>{m.END_CUSTOMERS_PREVIEW_QUANTITY}</th>
								<th className={TH}>{m.END_CUSTOMERS_PUSH_STATUS}</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
							{log.map((row) => (
								<tr key={row.id}>
									<td className={TD}>{row.periodStart.slice(0, 13).replace("T", " ")}:00Z</td>
									<td className={`${TD} font-mono`}>{row.customerId}</td>
									<td className={`${TD} text-right tabular-nums`}>
										{row.quantity.toLocaleString("en-US")} {row.unit}
									</td>
									<td className={TD} title={row.error ?? undefined}>
										{m.END_CUSTOMERS_PUSH_STATUS_LABELS[row.status] || row.status}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				) : (
					<p className="mt-2 text-stone-500 dark:text-stone-400">{m.END_CUSTOMERS_PUSH_LOG_EMPTY}</p>
				)}
			</details>
		</div>
	);
}

function Base316Section() {
	const m = getMessage();
	const [connectors, setConnectors] = useState<Connector[] | null>(null);
	useEffect(() => {
		fetch("/api/connectors", { cache: "no-store", headers: getRequestHeaders() })
			.then((r) => (r.ok ? r.json() : { connectors: [] }))
			.then((body: { connectors?: Connector[] }) => setConnectors((body.connectors || []).filter((c) => c.type === "base316_billing")))
			.catch(() => setConnectors([]));
	}, []);
	if (connectors === null) return null;
	if (!connectors.length) {
		return (
			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.END_CUSTOMERS_BASE316_NONE}{" "}
				<Link href="/connectors" className="text-emerald-700 hover:underline dark:text-emerald-300">
					{m.END_CUSTOMERS_BASE316_ADD}
				</Link>
			</p>
		);
	}
	return (
		<div className="space-y-3">
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.END_CUSTOMERS_BASE316_INTRO}</p>
			{connectors.map((c) => (
				<Base316Connector key={c.id} connector={c} />
			))}
		</div>
	);
}

export default function CustomerRevenue({ onChanged }: { onChanged: () => void }) {
	const m = getMessage();
	return (
		<div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
			<Panel title={m.END_CUSTOMERS_REVENUE_TITLE}>
				<RevenueEditor onChanged={onChanged} />
			</Panel>
			<div className="flex flex-col gap-4">
				<Panel title={m.END_CUSTOMERS_SETTINGS_TITLE}>
					<SettingsForm onChanged={onChanged} />
				</Panel>
				<Panel title={m.END_CUSTOMERS_BASE316_TITLE}>
					<Base316Section />
				</Panel>
			</div>
		</div>
	);
}
