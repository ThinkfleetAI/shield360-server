"use client";

// SHIELD: model testing — the unfair discrimination test, worked out in the
// browser. The person opens a CSV of decisions and names the group column,
// the outcome column and which outcome values are favourable (and, if there
// is one, a score column). Per group it shows the selection rate, the adverse
// impact ratio against the most favoured group with the four-fifths flag, and
// the standardized mean difference of the scores. Only the per-group counts
// and score statistics are attached to the validation: the file never leaves
// the browser.

import { useEffect, useMemo, useState } from "react";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import { column, parseCsv, type CsvTable } from "@/lib/platform/governance/model-testing/csv";
import { DEFAULT_FAVOURABLE, analyseGroups, summariseDecisions, type DiscriminationInput, type DiscriminationResult } from "@/lib/platform/governance/model-testing/discrimination";
import { LIMITS } from "@/lib/platform/governance/model-testing/types";
import { readText } from "./api";
import { Badge, ROW, SELECT_CLASS, TABLE, TD, TH } from "./fields";

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

export function DiscriminationTable({ result }: { result: DiscriminationResult }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto">
			<table className={TABLE} data-testid="mt-discrimination-table">
				<thead>
					<tr>
						<th className={TH}>{m.MODEL_TESTING_DISC_GROUP}</th>
						<th className={TH}>{m.MODEL_TESTING_DISC_DECISIONS}</th>
						<th className={TH}>{m.MODEL_TESTING_DISC_RATE}</th>
						<th className={TH}>{m.MODEL_TESTING_DISC_AIR}</th>
						<th className={TH}>{m.MODEL_TESTING_DISC_SMD}</th>
						<th className={TH} />
					</tr>
				</thead>
				<tbody>
					{result.groups.map((g) => (
						<tr key={g.group} className={ROW}>
							<td className={TD}>
								{g.group}
								{g.group === result.reference ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_DISC_REFERENCE}</span> : null}
							</td>
							<td className={`${TD} tabular-nums`}>{g.n.toLocaleString()}</td>
							<td className={`${TD} tabular-nums`}>{pct(g.rate)}</td>
							<td className={`${TD} tabular-nums`}>{g.air === null ? "—" : g.air.toFixed(3)}</td>
							<td className={`${TD} tabular-nums`}>{g.smd === null ? "—" : g.smd.toFixed(3)}</td>
							<td className={TD}>
								{g.flagged ? <Badge tone="bad">{m.MODEL_TESTING_DISC_FLAG}</Badge> : null}
								{g.smallSample ? <span className="ml-1"><Badge tone="warn">{m.MODEL_TESTING_DISC_SMALL}</Badge></span> : null}
							</td>
						</tr>
					))}
				</tbody>
			</table>
			<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_DISC_NOTE}</p>
		</div>
	);
}

export default function DiscriminationCalculator({ onChange }: { onChange: (input: DiscriminationInput | null) => void }) {
	const m = getMessage();
	const [table, setTable] = useState<CsvTable | null>(null);
	const [groupColumn, setGroupColumn] = useState("");
	const [outcomeColumn, setOutcomeColumn] = useState("");
	const [scoreColumn, setScoreColumn] = useState("");
	const [favourable, setFavourable] = useState<string[]>([]);

	const outcomes = useMemo(() => (table && outcomeColumn ? Array.from(new Set(column(table, outcomeColumn).filter(Boolean))).slice(0, 50) : []), [table, outcomeColumn]);
	useEffect(() => {
		setFavourable(outcomes.filter((o) => DEFAULT_FAVOURABLE.includes(o.toLowerCase())));
	}, [outcomes]);

	const input = useMemo(() => {
		if (!table || !groupColumn || !outcomeColumn || !favourable.length) return null;
		const summary = summariseDecisions(table, { groupColumn, outcomeColumn, scoreColumn: scoreColumn || null, favourableValues: favourable });
		return summary.groups.length && summary.groups.length <= LIMITS.groups ? summary : null;
	}, [table, groupColumn, outcomeColumn, scoreColumn, favourable]);
	useEffect(() => onChange(input), [input, onChange]);

	const tooMany = !!table && !!groupColumn && !!outcomeColumn && !!favourable.length && !input;
	const pick = async (file: File | undefined) => {
		if (!file) return;
		const parsed = parseCsv(await readText(file).catch(() => ""));
		setTable(parsed.headers.length ? parsed : null);
		setGroupColumn("");
		setOutcomeColumn("");
		setScoreColumn("");
	};
	const columnSelect = (id: string, label: string, value: string, set: (v: string) => void, optional = false) => (
		<div className="flex flex-col gap-1">
			<Label htmlFor={id} className="text-xs">{label}</Label>
			<select id={id} className={SELECT_CLASS} value={value} onChange={(e) => set(e.target.value)}>
				<option value="">{optional ? m.MODEL_TESTING_NONE : m.MODEL_TESTING_CHOOSE}</option>
				{table?.headers.map((h) => (
					<option key={h} value={h}>
						{h}
					</option>
				))}
			</select>
		</div>
	);

	return (
		<div className="flex flex-col gap-2 rounded-md border border-dashed border-stone-300 p-3 dark:border-stone-700" data-testid="mt-discrimination-calculator">
			<span className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.MODEL_TESTING_DISC_TITLE}</span>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_DISC_PRIVACY}</p>
			<input type="file" accept=".csv,text/csv" aria-label={m.MODEL_TESTING_DISC_FILE} className="text-sm" onChange={(e) => pick(e.target.files?.[0])} />
			{table ? (
				<>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_DISC_ROWS(table.rows.length)}</p>
					<div className="grid grid-cols-1 gap-2 md:grid-cols-3">
						{columnSelect("mt-disc-group", m.MODEL_TESTING_DISC_GROUP_COLUMN, groupColumn, setGroupColumn)}
						{columnSelect("mt-disc-outcome", m.MODEL_TESTING_DISC_OUTCOME_COLUMN, outcomeColumn, setOutcomeColumn)}
						{columnSelect("mt-disc-score", m.MODEL_TESTING_DISC_SCORE_COLUMN, scoreColumn, setScoreColumn, true)}
					</div>
					{outcomes.length ? (
						<div className="flex flex-col gap-1">
							<span className="text-xs text-stone-600 dark:text-stone-300">{m.MODEL_TESTING_DISC_FAVOURABLE}</span>
							<div className="flex flex-wrap gap-x-4 gap-y-1">
								{outcomes.map((o) => (
									<label key={o} className="flex items-center gap-1.5 text-sm text-stone-700 dark:text-stone-200">
										<input type="checkbox" className="h-4 w-4" checked={favourable.includes(o)} onChange={(e) => setFavourable((f) => (e.target.checked ? [...f, o] : f.filter((x) => x !== o)))} />
										{o}
									</label>
								))}
							</div>
						</div>
					) : null}
					{tooMany ? <p className="text-xs text-red-600 dark:text-red-400">{m.MODEL_TESTING_DISC_TOO_MANY(LIMITS.groups)}</p> : null}
					{input ? <DiscriminationTable result={analyseGroups(input.groups)} /> : null}
				</>
			) : null}
		</div>
	);
}
