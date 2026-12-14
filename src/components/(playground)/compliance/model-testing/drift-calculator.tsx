"use client";

// SHIELD: model testing — the population stability index, worked out in the
// browser: from two binned distributions typed in, or from two columns of a
// CSV file (binned on the baseline's deciles). Only the bin counts are sent;
// the server computes the index again from them.

import { useEffect, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import { column, parseCsv, type CsvTable } from "@/lib/platform/governance/model-testing/csv";
import { binSamples, driftLevel, numbers, psi } from "@/lib/platform/governance/model-testing/drift";
import { LIMITS } from "@/lib/platform/governance/model-testing/types";
import { readText } from "./api";
import { Badge, SELECT_CLASS, optionLabel } from "./fields";

export type DriftBins = { expected: number[]; actual: number[]; labels: string[] };

const parseList = (text: string) =>
	text
		.split(/[,;\s]+/)
		.map((t) => t.trim())
		.filter(Boolean)
		.map(Number);

export default function DriftCalculator({ warnAt, actAt, onChange }: { warnAt: number; actAt: number; onChange: (bins: DriftBins | null) => void }) {
	const m = getMessage();
	const [mode, setMode] = useState<"bins" | "file">("bins");
	const [expectedText, setExpectedText] = useState("");
	const [actualText, setActualText] = useState("");
	const [table, setTable] = useState<CsvTable | null>(null);
	const [baselineColumn, setBaselineColumn] = useState("");
	const [currentColumn, setCurrentColumn] = useState("");

	const bins: DriftBins | null = useMemo(() => {
		if (mode === "bins") {
			const expected = parseList(expectedText);
			const actual = parseList(actualText);
			if (expected.length < 2 || expected.length !== actual.length || expected.length > LIMITS.bins || [...expected, ...actual].some((v) => !Number.isFinite(v) || v < 0)) return null;
			return { expected, actual, labels: expected.map((_, i) => String(i + 1)) };
		}
		if (!table || !baselineColumn || !currentColumn) return null;
		const { labels, expected, actual } = binSamples(numbers(column(table, baselineColumn)), numbers(column(table, currentColumn)));
		return expected.length >= 2 ? { expected, actual, labels } : null;
	}, [mode, expectedText, actualText, table, baselineColumn, currentColumn]);

	const result = bins ? psi(bins.expected, bins.actual, bins.labels) : null;
	useEffect(() => onChange(bins && psi(bins.expected, bins.actual) ? bins : null), [bins, onChange]);

	const pick = async (file: File | undefined) => {
		if (!file) return;
		const parsed = parseCsv(await readText(file).catch(() => ""));
		setTable(parsed.headers.length ? parsed : null);
		setBaselineColumn(parsed.headers[0] ?? "");
		setCurrentColumn(parsed.headers[1] ?? "");
	};

	const level = result ? driftLevel(result.value, warnAt, actAt) : null;
	return (
		<div className="flex flex-col gap-2 rounded-md border border-dashed border-stone-300 p-3 dark:border-stone-700" data-testid="mt-drift-calculator">
			<div className="flex items-center justify-between gap-2">
				<span className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.MODEL_TESTING_DRIFT_TITLE}</span>
				<select className={`${SELECT_CLASS} w-auto`} value={mode} onChange={(e) => setMode(e.target.value as "bins" | "file")} aria-label={m.MODEL_TESTING_DRIFT_MODE}>
					<option value="bins">{m.MODEL_TESTING_DRIFT_MODE_BINS}</option>
					<option value="file">{m.MODEL_TESTING_DRIFT_MODE_FILE}</option>
				</select>
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_DRIFT_PRIVACY}</p>
			{mode === "bins" ? (
				<div className="grid grid-cols-1 gap-2 md:grid-cols-2">
					<div className="flex flex-col gap-1">
						<Label htmlFor="mt-drift-expected" className="text-xs">{m.MODEL_TESTING_DRIFT_EXPECTED}</Label>
						<Input id="mt-drift-expected" placeholder="120, 340, 410, 130" value={expectedText} onChange={(e) => setExpectedText(e.target.value)} />
					</div>
					<div className="flex flex-col gap-1">
						<Label htmlFor="mt-drift-actual" className="text-xs">{m.MODEL_TESTING_DRIFT_ACTUAL}</Label>
						<Input id="mt-drift-actual" placeholder="100, 300, 450, 150" value={actualText} onChange={(e) => setActualText(e.target.value)} />
					</div>
				</div>
			) : (
				<div className="grid grid-cols-1 gap-2 md:grid-cols-3">
					<input type="file" accept=".csv,text/csv" aria-label={m.MODEL_TESTING_DRIFT_FILE} className="text-sm" onChange={(e) => pick(e.target.files?.[0])} />
					{table ? (
						<>
							<select className={SELECT_CLASS} value={baselineColumn} onChange={(e) => setBaselineColumn(e.target.value)} aria-label={m.MODEL_TESTING_DRIFT_BASELINE_COLUMN}>
								{table.headers.map((h) => (
									<option key={h} value={h}>
										{m.MODEL_TESTING_DRIFT_BASELINE_COLUMN}: {h}
									</option>
								))}
							</select>
							<select className={SELECT_CLASS} value={currentColumn} onChange={(e) => setCurrentColumn(e.target.value)} aria-label={m.MODEL_TESTING_DRIFT_CURRENT_COLUMN}>
								{table.headers.map((h) => (
									<option key={h} value={h}>
										{m.MODEL_TESTING_DRIFT_CURRENT_COLUMN}: {h}
									</option>
								))}
							</select>
						</>
					) : null}
				</div>
			)}
			{result && level ? (
				<p className="flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
					{m.MODEL_TESTING_DRIFT_RESULT(result.value.toFixed(4), result.bins.length)}
					<Badge tone={level === "act" ? "bad" : level === "watch" ? "warn" : "good"}>{optionLabel("level", level)}</Badge>
				</p>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.MODEL_TESTING_DRIFT_NEEDS}</p>
			)}
		</div>
	);
}
