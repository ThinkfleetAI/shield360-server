"use client";

/**
 * SHIELD: feature flags — experiments: a flag's variations compared on one
 * primary metric, each against the control, from the spans stamped with
 * shield360.flag.<key>. Rates use a two-proportion z-test, means Welch's
 * t-test. Below the minimum sample in any arm the result says so and shows
 * no p-value: stopping the first time something looks significant inflates
 * false positives.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FlaskConical, LineChart, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Empty, Failed, Field, Forbidden, Loading, ReadOnlyNote, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { EXPERIMENT_METRIC_KINDS, isRateMetric, type ExperimentMetric, type ExperimentMetricKind, type ExperimentResult, type ExperimentView, type FlagView } from "@/lib/platform/flags/types";
import { EXPERIMENTS_URL, FlagApiError, flagChange, useFlagData, when } from "./api";
import NeedsFlagNote from "./needs-flag";

type ExperimentList = { experiments: ExperimentView[]; canManage: boolean };

const TH = "px-3 py-2 text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400";
const TD = "px-3 py-2 align-top text-stone-700 dark:text-stone-300";

/** A rate as a percentage, a mean with up to four significant digits. */
export function formatEstimate(metric: ExperimentMetric, value: number | null): string {
	if (value === null || !Number.isFinite(value)) return "—";
	if (isRateMetric(metric.kind)) return `${(value * 100).toFixed(2)}%`;
	if (metric.kind === "latency") return `${value.toFixed(1)} ms`;
	if (metric.kind === "cost") return `$${value.toPrecision(4)}`;
	return value.toPrecision(4);
}

const range = (metric: ExperimentMetric, ci: [number, number] | null) => (ci ? `${formatEstimate(metric, ci[0])} – ${formatEstimate(metric, ci[1])}` : "—");

function ExperimentEditor({ open, flags, onClose, onSaved }: { open: boolean; flags: FlagView[]; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const [flagId, setFlagId] = useState("");
	const [name, setName] = useState("");
	const [hypothesis, setHypothesis] = useState("");
	const [kind, setKind] = useState<ExperimentMetricKind>("cost");
	const [attribute, setAttribute] = useState("");
	const [value, setValue] = useState("");
	const [evaluation, setEvaluation] = useState("");
	const [control, setControl] = useState("");
	const [minSample, setMinSample] = useState("100");
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const flag = flags.find((f) => f.id === flagId) ?? null;

	useEffect(() => {
		if (!open) return;
		const first = flags[0] ?? null;
		setFlagId(first?.id ?? "");
		setControl(first?.variations[0]?.key ?? "");
		setName("");
		setHypothesis("");
		setKind("cost");
		setAttribute("");
		setValue("");
		setEvaluation("");
		setMinSample("100");
		setProblem(null);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);

	const save = async () => {
		if (!flag) return setProblem(m.FLAGS_PICK_FLAG);
		setBusy(true);
		setProblem(null);
		try {
			await flagChange(EXPERIMENTS_URL, "POST", {
				flagId: flag.id,
				name: name.trim(),
				hypothesis: hypothesis.trim(),
				controlVariation: control,
				minSample: Number(minSample),
				metric: {
					kind,
					...(kind === "conversion_evaluation" && evaluation.trim() ? { evaluation: evaluation.trim() } : {}),
					...(kind === "conversion_attribute" || kind === "attribute" ? { attribute: attribute.trim() } : {}),
					...(kind === "conversion_attribute" ? { value } : {}),
				},
			});
			toast.success(m.FLAGS_EXPERIMENT_CREATED_TOAST, { id: "flags" });
			onSaved();
			onClose();
		} catch (e) {
			const where = e instanceof FlagApiError && e.detail?.path ? ` (${e.detail.path})` : "";
			setProblem(e instanceof Error ? `${e.message}${where}` : m.FLAGS_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
			<DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{m.FLAGS_EXPERIMENT_NEW_TITLE}</DialogTitle>
					<DialogDescription>{m.FLAGS_EXPERIMENT_EDITOR_HELP}</DialogDescription>
				</DialogHeader>
				<div className="space-y-4">
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.FLAGS_FIELD_NAME}>
							<Input value={name} maxLength={120} disabled={busy} onChange={(e) => setName(e.target.value)} />
						</Field>
						<Field label={m.FLAGS_FLAG}>
							<select
								className={SELECT_CLASSES}
								value={flagId}
								disabled={busy}
								onChange={(e) => {
									setFlagId(e.target.value);
									setControl(flags.find((f) => f.id === e.target.value)?.variations[0]?.key ?? "");
								}}
							>
								{flags.map((f) => (
									<option key={f.id} value={f.id}>
										{f.name} ({f.key})
									</option>
								))}
							</select>
						</Field>
						<Field label={m.FLAGS_EXPERIMENT_CONTROL} help={m.FLAGS_EXPERIMENT_CONTROL_HELP}>
							<select className={SELECT_CLASSES} value={control} disabled={busy || !flag} onChange={(e) => setControl(e.target.value)}>
								{(flag?.variations ?? []).map((v) => (
									<option key={v.key} value={v.key}>
										{v.name ? `${v.name} (${v.key})` : v.key}
									</option>
								))}
							</select>
						</Field>
						<Field label={m.FLAGS_EXPERIMENT_MIN_SAMPLE} help={m.FLAGS_EXPERIMENT_MIN_SAMPLE_HELP}>
							<Input type="number" min={30} value={minSample} disabled={busy} onChange={(e) => setMinSample(e.target.value)} />
						</Field>
						<Field label={m.FLAGS_EXPERIMENT_METRIC}>
							<select className={SELECT_CLASSES} value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as ExperimentMetricKind)}>
								{EXPERIMENT_METRIC_KINDS.map((k) => (
									<option key={k} value={k}>
										{m.FLAGS_METRIC_LABELS[k]}
									</option>
								))}
							</select>
						</Field>
						{kind === "conversion_evaluation" ? (
							<Field label={m.FLAGS_EXPERIMENT_EVALUATION} help={m.FLAGS_EXPERIMENT_EVALUATION_HELP}>
								<Input value={evaluation} disabled={busy} onChange={(e) => setEvaluation(e.target.value)} placeholder="manual_feedback" />
							</Field>
						) : null}
						{kind === "conversion_attribute" || kind === "attribute" ? (
							<Field label={m.FLAGS_EXPERIMENT_ATTRIBUTE}>
								<Input value={attribute} disabled={busy} onChange={(e) => setAttribute(e.target.value)} placeholder="app.converted" />
							</Field>
						) : null}
						{kind === "conversion_attribute" ? (
							<Field label={m.FLAGS_EXPERIMENT_VALUE}>
								<Input value={value} disabled={busy} onChange={(e) => setValue(e.target.value)} placeholder="true" />
							</Field>
						) : null}
					</div>
					<Field label={m.FLAGS_EXPERIMENT_HYPOTHESIS}>
						<Textarea value={hypothesis} rows={2} maxLength={500} disabled={busy} onChange={(e) => setHypothesis(e.target.value)} />
					</Field>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.FLAGS_EXPERIMENT_METHOD_NOTE}</p>
					{problem ? (
						<p role="alert" className="text-sm text-red-700 dark:text-red-400">
							{problem}
						</p>
					) : null}
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" disabled={busy} onClick={onClose}>
						{m.FLAGS_CANCEL}
					</Button>
					<Button type="button" disabled={busy || !flag} onClick={save}>
						{busy ? m.FLAGS_SAVING : m.FLAGS_EXPERIMENT_CREATE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function ExperimentResultView({ result }: { result: ExperimentResult }) {
	const m = getMessage();
	const metric = result.experiment.metric;
	return (
		<div className="space-y-3">
			<p className="text-xs text-stone-500 dark:text-stone-400">
				{m.FLAGS_EXPERIMENT_WINDOW(when(result.from), when(result.to))} · {m.FLAGS_TEST_LABELS[result.test]} · α = {result.alpha}
			</p>
			{!result.sufficient ? (
				<p role="status" className="rounded-md border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
					{m.FLAGS_EXPERIMENT_INSUFFICIENT(result.experiment.minSample)}
				</p>
			) : null}
			<div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
				<table className="w-full text-left text-sm">
					<thead>
						<tr>
							<th className={TH}>{m.FLAGS_VARIATION}</th>
							<th className={TH}>{m.FLAGS_SAMPLE}</th>
							<th className={TH}>{m.FLAGS_METRIC_LABELS[metric.kind]}</th>
							<th className={TH}>{m.FLAGS_CI}</th>
							<th className={TH}>{m.FLAGS_DIFFERENCE}</th>
							<th className={TH}>{m.FLAGS_P_VALUE}</th>
							<th className={TH}>{m.FLAGS_VERDICT}</th>
						</tr>
					</thead>
					<tbody>
						{result.arms.map((arm) => (
							<tr key={arm.variation} className="border-t border-stone-200 dark:border-stone-800">
								<td className={TD}>
									<code>{arm.variation}</code>
									{arm.variation === result.experiment.controlVariation ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">{m.FLAGS_CONTROL}</span> : null}
								</td>
								<td className={TD}>{arm.n.toLocaleString()}</td>
								<td className={TD}>{formatEstimate(metric, arm.estimate)}</td>
								<td className={`${TD} text-xs`}>{range(metric, arm.ci)}</td>
								<td className={`${TD} text-xs`}>
									{arm.difference === null ? "—" : `${formatEstimate(metric, arm.difference)} (${range(metric, arm.differenceCi)})`}
								</td>
								<td className={TD}>{arm.pValue === null ? "—" : arm.pValue < 0.0001 ? "< 0.0001" : arm.pValue.toFixed(4)}</td>
								<td className={`${TD} text-xs`}>
									{arm.variation === result.experiment.controlVariation
										? ""
										: !arm.sufficient
											? m.FLAGS_VERDICT_INSUFFICIENT
											: arm.significant
												? arm.better
													? m.FLAGS_VERDICT_BETTER
													: m.FLAGS_VERDICT_WORSE
												: m.FLAGS_VERDICT_NO_DIFFERENCE}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}

function ResultDialog({ experiment, onClose }: { experiment: ExperimentView | null; onClose: () => void }) {
	const m = getMessage();
	const [load, reload] = useFlagData<ExperimentResult>(experiment ? `${EXPERIMENTS_URL}/${encodeURIComponent(experiment.id)}` : null);
	return (
		<Dialog open={!!experiment} onOpenChange={(next) => (!next ? onClose() : undefined)}>
			<DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{experiment?.name}</DialogTitle>
					<DialogDescription>{experiment?.hypothesis || m.FLAGS_EXPERIMENT_RESULT_HELP}</DialogDescription>
				</DialogHeader>
				{load.state === "loading" ? <Loading /> : null}
				{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
				{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
				{load.state === "ready" && load.data?.arms ? <ExperimentResultView result={load.data} /> : null}
			</DialogContent>
		</Dialog>
	);
}

export default function ExperimentsPanel({ flags, onCreateFlag }: { flags: FlagView[]; onCreateFlag?: () => void }) {
	const m = getMessage();
	const [load, reload] = useFlagData<ExperimentList>(EXPERIMENTS_URL);
	const [creating, setCreating] = useState(false);
	const [viewing, setViewing] = useState<ExperimentView | null>(null);
	const experiments = load.state === "ready" && Array.isArray(load.data?.experiments) ? load.data.experiments : [];
	const canManage = load.state === "ready" && load.data.canManage;

	const stop = async (e: ExperimentView) => {
		try {
			await flagChange(`${EXPERIMENTS_URL}/${encodeURIComponent(e.id)}/stop`, "POST", {});
			toast.success(m.FLAGS_EXPERIMENT_STOPPED_TOAST, { id: "flags" });
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.FLAGS_SAVE_FAILED, { id: "flags" });
		}
	};

	const body = () => {
		if (load.state === "loading") return <Loading />;
		if (load.state === "forbidden") return <Forbidden message={load.message} />;
		if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
		if (!experiments.length) return <Empty>{m.FLAGS_EXPERIMENTS_EMPTY}</Empty>;
		return (
			<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
				<table className="w-full text-left text-sm">
					<thead>
						<tr>
							<th className={TH}>{m.FLAGS_EXPERIMENT_COLUMN}</th>
							<th className={TH}>{m.FLAGS_EXPERIMENT_METRIC}</th>
							<th className={TH}>{m.FLAGS_COLUMN_STATE}</th>
							<th className={TH}>
								<span className="sr-only">{m.ACTIONS}</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{experiments.map((e) => (
							<tr key={e.id} className="border-t border-stone-200 dark:border-stone-800">
								<td className={TD}>
									<div className="font-medium text-stone-900 dark:text-stone-100">{e.name}</div>
									<code className="text-xs text-stone-500 dark:text-stone-400">{e.flagKey}</code>
								</td>
								<td className={`${TD} text-xs`}>
									{m.FLAGS_METRIC_LABELS[e.metric.kind]}
									{e.metric.attribute ? ` · ${e.metric.attribute}` : ""}
									{e.metric.evaluation ? ` · ${e.metric.evaluation}` : ""}
								</td>
								<td className={`${TD} text-xs`}>
									{e.status === "running" ? m.FLAGS_EXPERIMENT_RUNNING(when(e.startedAt)) : m.FLAGS_EXPERIMENT_STOPPED_AT(when(e.stoppedAt))}
								</td>
								<td className={`${TD} whitespace-nowrap`}>
									<div className="flex items-center gap-1">
										<Button size="icon" variant="ghost" aria-label={m.FLAGS_EXPERIMENT_RESULTS_LABEL(e.name)} onClick={() => setViewing(e)}>
											{/* noDrill: an icon on the results button, not a chart. */}
											<LineChart className="size-4" aria-hidden />
										</Button>
										{canManage && e.status === "running" ? (
											<Button size="icon" variant="ghost" aria-label={m.FLAGS_EXPERIMENT_STOP_LABEL(e.name)} onClick={() => stop(e)}>
												<Square className="size-4" aria-hidden />
											</Button>
										) : null}
									</div>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		);
	};

	return (
		<div className="space-y-3">
			<div className="flex items-start justify-between gap-3">
				<p className="max-w-2xl text-sm text-stone-600 dark:text-stone-300">{m.FLAGS_EXPERIMENTS_HELP}</p>
				{canManage ? (
					<Button size="sm" disabled={!flags.length} onClick={() => setCreating(true)}>
						<FlaskConical className="mr-1 size-3.5" aria-hidden />
						{m.FLAGS_EXPERIMENT_NEW}
					</Button>
				) : null}
			</div>
			{load.state === "ready" && !canManage ? <ReadOnlyNote /> : null}
			{canManage && !flags.length ? <NeedsFlagNote what="experiments" onCreateFlag={onCreateFlag} /> : null}
			{body()}
			<ExperimentEditor open={creating} flags={flags.filter((f) => !f.archived)} onClose={() => setCreating(false)} onSaved={reload} />
			<ResultDialog experiment={viewing} onClose={() => setViewing(null)} />
		</div>
	);
}
