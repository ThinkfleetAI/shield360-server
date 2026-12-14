"use client";

// SHIELD: log groups — the Groups view of the log stream: the lines under the
// current filter grouped by one field (service, severity, scope, or any log
// or resource attribute), each group with its count and share. A row drills
// down: its value becomes a filter clause and the stream comes back.

import { useMemo, useState } from "react";
import getMessage from "@/constants/messages";
import { FILTER_KEY_PATTERN, MAX_FILTER_KEY, type FilterScope } from "@/lib/platform/filter-query/model";
import { GROUP_FIELDS, type GroupField, type ModeWindow, type PartialReason } from "@/lib/platform/triage/model";
import { fieldLabel } from "@/components/(playground)/filter-bar/labels";
import { ModeFailed, ModeLoading, ModeNote, PartialNote } from "@/components/(playground)/triage/mode-parts";
import { useModeQuery } from "@/components/(playground)/triage/use-mode-query";

export type GroupsResponse = {
	unsupported?: boolean;
	window?: ModeWindow;
	total?: number;
	withValue?: number;
	sampleLimit?: number;
	groups?: { value: string; count: number }[];
	partial?: PartialReason[];
};

const SELECT_CLASSES =
	"h-7 rounded-md border border-stone-200 bg-white px-1.5 text-xs text-stone-900 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100";

export default function LogGroups({
	body,
	onDrill,
}: {
	body: Record<string, unknown> | null;
	/** Adds the value as a filter clause and goes back to the stream; absent outside a list with the filter bar. */
	onDrill?: (target: { scope: FilterScope; key: string; value: string }) => void;
}) {
	const m = getMessage();
	const [field, setField] = useState<GroupField>({ scope: "field", key: "service" });
	const [attrScope, setAttrScope] = useState<"attribute" | "resource">("attribute");
	const [attrKey, setAttrKey] = useState("");
	const request = useMemo(() => (body ? { ...body, field } : null), [body, field]);
	const result = useModeQuery<GroupsResponse>("/api/telemetry/logs/groups", request);
	const data = result.data;
	const groups = data?.groups || [];
	const total = data?.total || 0;
	const keyValid = !!attrKey && attrKey.length <= MAX_FILTER_KEY && FILTER_KEY_PATTERN.test(attrKey);

	const picker = (
		<div className="flex flex-wrap items-center gap-1.5 text-xs">
			<label className="flex items-center gap-1.5">
				<span className="text-stone-500 dark:text-stone-400">{m.LOG_GROUPS_BY}</span>
				<select
					className={SELECT_CLASSES}
					value={field.scope === "field" ? field.key : "__attribute"}
					onChange={(e) => {
						const value = e.target.value;
						if (value !== "__attribute") setField({ scope: "field", key: value });
					}}
				>
					{GROUP_FIELDS.logs.map((key) => (
						<option key={key} value={key}>
							{fieldLabel("field", key)}
						</option>
					))}
					{field.scope !== "field" ? <option value="__attribute">{field.key}</option> : null}
				</select>
			</label>
			<form
				className="flex items-center gap-1"
				onSubmit={(e) => {
					e.preventDefault();
					if (keyValid) setField({ scope: attrScope, key: attrKey });
				}}
			>
				<select aria-label={m.LOG_GROUPS_ATTRIBUTE_SCOPE} className={SELECT_CLASSES} value={attrScope} onChange={(e) => setAttrScope(e.target.value as "attribute" | "resource")}>
					<option value="attribute">{m.LOG_GROUPS_SCOPE_ATTRIBUTE}</option>
					<option value="resource">{m.LOG_GROUPS_SCOPE_RESOURCE}</option>
				</select>
				<input
					aria-label={m.LOG_GROUPS_ATTRIBUTE_KEY}
					placeholder={m.LOG_GROUPS_ATTRIBUTE_PLACEHOLDER}
					value={attrKey}
					maxLength={MAX_FILTER_KEY}
					onChange={(e) => setAttrKey(e.target.value.trim())}
					className="h-7 w-40 rounded-md border border-stone-200 bg-white px-1.5 font-mono text-xs text-stone-900 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100"
				/>
				<button type="submit" disabled={!keyValid} className="h-7 rounded-md border border-stone-200 px-2 text-xs font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50 dark:border-stone-700 dark:text-stone-200 dark:hover:bg-stone-800">
					{m.LOG_GROUPS_APPLY}
				</button>
			</form>
		</div>
	);

	let content;
	if (!body || result.state === "idle" || (result.state === "loading" && !data)) content = <ModeLoading />;
	else if (result.state === "error") content = <ModeFailed message={result.error} onRetry={result.retry} />;
	else if (data?.unsupported) content = <ModeNote>{m.LOG_MODES_UNSUPPORTED}</ModeNote>;
	else if (!groups.length) content = <ModeNote>{total ? m.LOG_GROUPS_NO_VALUES(fieldLabel(field.scope, field.key)) : m.LOG_STREAM_EMPTY}</ModeNote>;
	else
		content = (
			<table className="w-full text-sm" aria-busy={result.state === "loading"}>
				<thead>
					<tr className="border-b border-stone-200 text-left text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
						<th className="py-1.5 pl-2 pr-3 font-medium">{fieldLabel(field.scope, field.key)}</th>
						<th className="py-1.5 pr-3 text-right font-medium">{m.LOG_GROUPS_COUNT}</th>
						<th className="py-1.5 pr-2 text-right font-medium">{m.LOG_GROUPS_SHARE}</th>
					</tr>
				</thead>
				<tbody>
					{groups.map((g) => {
						const share = total ? g.count / total : 0;
						const cell = <span className="break-all font-mono text-xs">{g.value}</span>;
						return (
							<tr key={g.value} data-group-row className="border-b border-stone-100 dark:border-stone-900">
								<td className="py-1.5 pl-2 pr-3">
									{onDrill ? (
										<button
											type="button"
											onClick={() => onDrill({ scope: field.scope, key: field.key, value: g.value })}
											title={m.LOG_GROUPS_DRILL}
											aria-label={m.LOG_MODES_ADD_FILTER_FOR(fieldLabel(field.scope, field.key), g.value)}
											className="text-left text-sky-700 hover:underline dark:text-sky-400"
										>
											{cell}
										</button>
									) : (
										cell
									)}
									<div className="mt-1 h-1 w-full max-w-xs overflow-hidden rounded-sm bg-stone-100 dark:bg-stone-800" aria-hidden>
										<div className="h-full bg-sky-500" style={{ width: `${Math.max(1, Math.round(share * 100))}%` }} />
									</div>
								</td>
								<td className="py-1.5 pr-3 text-right tabular-nums">{g.count.toLocaleString("en-US")}</td>
								<td className="py-1.5 pr-2 text-right tabular-nums text-stone-500 dark:text-stone-400">{(share * 100).toFixed(1)}%</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		);

	return (
		<section aria-label={m.LOG_GROUPS_TITLE} className="flex min-w-0 flex-col gap-2 rounded-md border border-stone-200 bg-white p-2 dark:border-stone-800 dark:bg-stone-950">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-xs text-stone-600 dark:text-stone-300">{m.LOG_GROUPS_PURPOSE}</p>
				{picker}
			</div>
			{data && total ? (
				<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.LOG_GROUPS_TOTALS(total, data.withValue || 0)}</p>
			) : null}
			{data ? <PartialNote partial={data.partial} sampleLimit={data.sampleLimit || 0} /> : null}
			{content}
		</section>
	);
}
