"use client";

/**
 * SHIELD: AI account identity — the AI accounts page.
 *
 * Which account each AI tool is signed in to on every computer, read by the
 * collector: the company's, a personal plan, another organisation's, or
 * unknown. Personal emails show masked; where the organisation keeps them in
 * full, a holder of "Reveal personal AI account emails" can reveal one, and
 * every reveal is audited on the server.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Eye, EyeOff, Settings2, UserX } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import EntityLink from "@/components/(playground)/collector/entity-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { planLabel } from "@/lib/platform/ai-accounts/plan-label";
import type { AccountRow, AccountSummary } from "@/lib/platform/ai-accounts/read";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

export const KIND_STYLE: Record<string, string> = {
	company: "border-emerald-300 text-emerald-700 dark:border-emerald-800 dark:text-emerald-300",
	personal: "border-red-300 text-red-700 dark:border-red-900 dark:text-red-300",
	other_org: "border-amber-300 text-amber-700 dark:border-amber-800 dark:text-amber-300",
	unknown: "border-stone-300 text-stone-600 dark:border-stone-700 dark:text-stone-300",
};

type Data = { rows: AccountRow[]; summary: AccountSummary; canReveal: boolean };

const money = (value: number) => value.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 2 });

function RevealCell({ row, canReveal }: { row: AccountRow; canReveal: boolean }) {
	const m = getMessage();
	const [value, setValue] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);

	const reveal = async () => {
		setBusy(true);
		setFailed(false);
		try {
			const res = await fetch("/api/visibility/ai-accounts/reveal", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ id: row.id }),
				cache: "no-store",
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok || typeof body?.data?.value !== "string") throw new Error("reveal failed");
			setValue(body.data.value);
		} catch {
			setFailed(true);
		} finally {
			setBusy(false);
		}
	};

	const shown =
		value ??
		(row.identifier ||
			(row.identifierStored === "hash" && row.accountRef ? m.AI_ACCOUNTS_HASH_ONLY(row.accountRef) : row.authMode === "api_key" ? m.AI_ACCOUNTS_API_KEY : m.AI_ACCOUNTS_NOT_CAPTURED));
	return (
		<div className="flex items-center gap-2">
			<span className="font-mono text-xs" title={row.accountRef ? m.AI_ACCOUNTS_SAME_ACCOUNT(row.accountRef) : undefined}>
				{shown}
			</span>
			{row.revealable && canReveal && (
				value ? (
					<Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setValue(null)}>
						<EyeOff className="mr-1 h-3 w-3" />
						{m.AI_ACCOUNTS_HIDE}
					</Button>
				) : (
					<Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={reveal} disabled={busy} title={m.AI_ACCOUNTS_REVEAL_HINT}>
						<Eye className="mr-1 h-3 w-3" />
						{busy ? m.AI_ACCOUNTS_REVEALING : m.AI_ACCOUNTS_REVEAL}
					</Button>
				)
			)}
			{failed && <span className="text-xs text-red-600 dark:text-red-400">{m.AI_ACCOUNTS_REVEAL_FAILED}</span>}
		</div>
	);
}

export default function AiAccounts() {
	const m = getMessage();
	const params = useSearchParams();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const [riskOnly, setRiskOnly] = useState(params.get("risk") !== "0");
	const [tool, setTool] = useState(params.get("tool") || "");
	const [data, setData] = useState<Data | null>(null);
	const [state, setState] = useState<"loading" | "ready" | "error">("loading");

	const load = useCallback(async () => {
		setState("loading");
		try {
			const res = await fetch("/api/visibility/ai-accounts", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...getFilterParamsForDashboard(filter), riskOnly }),
			});
			const body = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(body?.err || "failed");
			setData(body.data?.rows ? body.data : { rows: [], summary: null, canReveal: false });
			setState("ready");
		} catch {
			setState("error");
		}
	}, [filter, riskOnly]);

	useEffect(() => {
		if (filter.timeLimit.start && filter.timeLimit.end && pingStatus === "success") load();
	}, [filter, load, pingStatus]);

	const rows = useMemo(() => (data?.rows ?? []).filter((r) => !tool || r.tool === tool), [data, tool]);
	const tools = useMemo(() => Array.from(new Set((data?.rows ?? []).map((r) => r.tool))).sort(), [data]);
	// The list-rate spend column only when there is spend to show: a column of dashes says nothing.
	const showSpend = useMemo(() => rows.some((r) => r.listSpend > 0), [rows]);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.AI_ACCOUNTS_EYEBROW}
				title={m.AI_ACCOUNTS_TITLE}
				description={m.AI_ACCOUNTS_DESCRIPTION}
				icon={<UserX className="h-4 w-4" />}
				tone={HEADER_TONE}
				actions={
					<Link href="/settings/ai-accounts" className="inline-flex items-center gap-1 text-xs text-stone-600 hover:underline dark:text-stone-300">
						<Settings2 className="h-3.5 w-3.5" />
						{m.AI_ACCOUNTS_SETTINGS_LINK}
					</Link>
				}
			/>
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				<div className="flex flex-wrap items-center gap-4 text-xs text-stone-600 dark:text-stone-300">
					{/* Both choices in view, so the company accounts the default leaves out are one click away. */}
					<div role="group" aria-label={m.AI_ACCOUNTS_SCOPE_LABEL} className="inline-flex overflow-hidden rounded-md border border-stone-200 dark:border-stone-700">
						{[
							{ value: true, label: m.AI_ACCOUNTS_RISK_ONLY },
							{ value: false, label: m.AI_ACCOUNTS_ALL },
						].map((option) => (
							<button
								key={String(option.value)}
								type="button"
								aria-pressed={riskOnly === option.value}
								onClick={() => setRiskOnly(option.value)}
								className={`h-7 px-3 text-xs ${riskOnly === option.value ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "bg-white text-stone-600 hover:bg-stone-50 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"}`}
							>
								{option.label}
							</button>
						))}
					</div>
					<label className="flex items-center gap-2">
						{m.AI_ACCOUNTS_TOOL_FILTER}
						<select
							value={tool}
							onChange={(e) => setTool(e.target.value)}
							className="h-7 rounded-md border border-stone-200 bg-white px-2 text-xs dark:border-stone-700 dark:bg-stone-900"
						>
							<option value="">{m.AI_ACCOUNTS_TOOL_ALL}</option>
							{tools.map((t) => (
								<option key={t} value={t}>
									{m.AI_ACCOUNTS_TOOL_LABELS[t] || t}
								</option>
							))}
						</select>
					</label>
				</div>
				<Filter />
			</div>

			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{state === "error" ? (
					<div className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
						{m.AI_ACCOUNTS_ERROR}
						<Button size="sm" variant="outline" onClick={load}>
							{m.SPEND_REPORT_RETRY}
						</Button>
					</div>
				) : state === "loading" && !data ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.AI_ACCOUNTS_LOADING}</p>
				) : !rows.length ? (
					<p className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
						{riskOnly ? m.AI_ACCOUNTS_EMPTY_RISK : m.AI_ACCOUNTS_EMPTY}
					</p>
				) : (
					<>
						{data?.summary && (
							<p className="text-sm text-stone-700 dark:text-stone-200">
								{m.AI_ACCOUNTS_SUMMARY(data.summary.personal, data.summary.otherOrg, data.summary.riskPeople, data.summary.riskMachines)}
							</p>
						)}
						<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
							<table className="w-full text-left text-xs">
								<thead className="bg-stone-50 text-stone-600 dark:bg-stone-900 dark:text-stone-300">
									<tr>
										<th className="px-3 py-2 font-medium">{m.AI_ACCOUNTS_COL_PERSON}</th>
										<th className="px-3 py-2 font-medium">{m.AI_ACCOUNTS_COL_MACHINE}</th>
										<th className="px-3 py-2 font-medium">{m.AI_ACCOUNTS_COL_TOOL}</th>
										<th className="px-3 py-2 font-medium">{m.AI_ACCOUNTS_COL_PLAN}</th>
										<th className="px-3 py-2 font-medium">{m.AI_ACCOUNTS_COL_ACCOUNT}</th>
										<th className="px-3 py-2 font-medium">{m.AI_ACCOUNTS_COL_EMAIL}</th>
										<th className="px-3 py-2 font-medium">{m.AI_ACCOUNTS_COL_FIRST_SEEN}</th>
										<th className="px-3 py-2 font-medium">{m.AI_ACCOUNTS_COL_LAST_SEEN}</th>
										{showSpend && (
											<th className="px-3 py-2 text-right font-medium" title={m.AI_ACCOUNTS_SPEND_HINT}>
												{m.AI_ACCOUNTS_COL_SPEND}
											</th>
										)}
									</tr>
								</thead>
								<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
									{rows.map((row) => (
										<tr key={row.id} className="text-stone-700 dark:text-stone-200">
											<td className="px-3 py-2">
												<EntityLink kind="person" name={row.userName} />
											</td>
											<td className="px-3 py-2">
												<EntityLink kind="computer" name={row.hostName} />
											</td>
											<td className="px-3 py-2">{m.AI_ACCOUNTS_TOOL_LABELS[row.tool] || row.tool}</td>
											<td className="px-3 py-2" title={row.planTier || undefined}>
												{planLabel(row.tool, row.planTier) || "—"}
											</td>
											<td className="px-3 py-2">
												<div className="flex flex-col gap-0.5">
													<Badge variant="outline" className={`w-fit font-normal ${KIND_STYLE[row.kind] || KIND_STYLE.unknown}`} title={m.AI_ACCOUNTS_REASON_LABELS[row.reason] || row.reason}>
														{m.AI_ACCOUNTS_KIND_LABELS[row.kind] || row.kind}
													</Badge>
													{row.kind === "company" && row.vendorOrgName ? (
														<span className="text-[11px] text-stone-500">{row.vendorOrgName}</span>
													) : row.vendorOrgId && row.kind === "other_org" ? (
														<span className="font-mono text-[11px] text-stone-500">{m.AI_ACCOUNTS_ORG_ID(row.vendorOrgId)}</span>
													) : null}
												</div>
											</td>
											<td className="px-3 py-2">
												<RevealCell row={row} canReveal={Boolean(data?.canReveal)} />
											</td>
											<td className="px-3 py-2 whitespace-nowrap">{formatDateTime(row.firstSeenAt)}</td>
											<td className="px-3 py-2 whitespace-nowrap">{formatDateTime(row.lastSeenAt)}</td>
											{showSpend && <td className="px-3 py-2 text-right tabular-nums">{row.listSpend ? money(row.listSpend) : "—"}</td>}
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</>
				)}
			</div>
		</div>
	);
}
