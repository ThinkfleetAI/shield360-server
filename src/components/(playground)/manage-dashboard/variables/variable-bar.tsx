"use client";

/**
 * SHIELD: dashboard variables — the bar above a board's widgets: one control
 * per variable, with the values the server says it can take. A choice here
 * is presentation only; the query-run route checks it again.
 */

import { ChevronDown, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";
import type { DashboardVariable, VariableSelection } from "@/lib/platform/manage-dashboard/variables";

export type VariableOptions = Record<string, { values: string[]; error?: string }>;

const ALL = "__all__";
const SELECT = "h-8 rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-800 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200";

function MultiPicker({ v, values, chosen, onChange }: { v: DashboardVariable; values: string[]; chosen: string[]; onChange: (next: string[]) => void }) {
	const m = getMessage();
	const summary = !chosen.length ? (v.includeAll ? m.DASHBOARD_VARIABLE_ALL : values[0] || m.DASHBOARD_VARIABLE_NONE) : chosen.length === 1 ? chosen[0] : m.DASHBOARD_VARIABLE_SELECTED(chosen.length);
	return (
		<Popover>
			<PopoverTrigger asChild>
				<button type="button" className={`${SELECT} inline-flex items-center gap-1`} aria-label={v.label}>
					<span className="max-w-48 truncate">{summary}</span>
					<ChevronDown className="h-3 w-3" aria-hidden />
				</button>
			</PopoverTrigger>
			<PopoverContent className="max-h-72 w-64 overflow-y-auto p-2">
				{v.includeAll ? (
					<label className="flex items-center gap-2 rounded-sm px-1 py-1 text-xs hover:bg-stone-100 dark:hover:bg-stone-800">
						<Checkbox checked={!chosen.length} onCheckedChange={() => onChange([])} />
						{m.DASHBOARD_VARIABLE_ALL}
					</label>
				) : null}
				{values.map((value) => (
					<label key={value} className="flex items-center gap-2 rounded-sm px-1 py-1 text-xs hover:bg-stone-100 dark:hover:bg-stone-800">
						<Checkbox
							checked={chosen.includes(value)}
							onCheckedChange={(on) => onChange(on ? [...chosen, value] : chosen.filter((x) => x !== value))}
						/>
						<span className="truncate">{value}</span>
					</label>
				))}
				{!values.length ? <p className="px-1 py-1 text-xs text-stone-500">{m.DASHBOARD_VARIABLE_NONE}</p> : null}
			</PopoverContent>
		</Popover>
	);
}

export default function VariableBar({
	variables,
	options,
	selection,
	onChange,
	onEdit,
}: {
	variables: DashboardVariable[];
	options: VariableOptions | null;
	selection: VariableSelection;
	onChange: (next: VariableSelection) => void;
	/** Opens the editor; without it (an embedded, read-only board) there is no edit button. */
	onEdit?: () => void;
}) {
	const m = getMessage();
	const set = (name: string, values: string[]) => onChange({ ...selection, [name]: values });
	return (
		<div role="group" aria-label={m.DASHBOARD_VARIABLES_BAR} className="flex flex-wrap items-center gap-3">
			{variables.map((v) => {
				const o = options?.[v.name];
				const values = o?.values || [];
				const chosen = (selection[v.name] || []).filter((x) => !o || values.includes(x));
				return (
					<div key={v.name} className="flex items-center gap-1.5">
						<span className="text-xs font-medium text-stone-600 dark:text-stone-300">{v.label}</span>
						{!options ? (
							<span className="text-xs text-stone-400">{m.DASHBOARD_VARIABLE_OPTIONS_LOADING}</span>
						) : o?.error ? (
							<span role="alert" className="text-xs text-rose-600 dark:text-rose-400">
								{m.DASHBOARD_VARIABLE_OPTIONS_FAILED(v.label)}
							</span>
						) : v.multi ? (
							<MultiPicker v={v} values={values} chosen={chosen} onChange={(next) => set(v.name, next)} />
						) : (
							<select
								className={SELECT}
								aria-label={v.label}
								value={chosen[0] || (v.includeAll ? ALL : values[0] || "")}
								onChange={(e) => set(v.name, e.target.value === ALL ? [] : [e.target.value])}
							>
								{v.includeAll ? <option value={ALL}>{m.DASHBOARD_VARIABLE_ALL}</option> : null}
								{values.map((value) => (
									<option key={value} value={value}>
										{value}
									</option>
								))}
								{!values.length && !v.includeAll ? <option value="">{m.DASHBOARD_VARIABLE_NONE}</option> : null}
							</select>
						)}
					</div>
				);
			})}
			{onEdit ? (
				<FeatureAccess access="dashboard.update" hideWhenDenied>
					<Button type="button" variant="ghost" size="sm" className="h-8 gap-1 text-xs" onClick={onEdit}>
						<SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
						{m.DASHBOARD_VARIABLES_BUTTON}
					</Button>
				</FeatureAccess>
			) : null}
		</div>
	);
}
