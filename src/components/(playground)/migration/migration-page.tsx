"use client";

// SHIELD: migration — Engineering's "Migrate from Datadog or Grafana" page.
//
// 1. An export is uploaded (or read from a Datadog account with keys used
//    once), and the server translates it: every panel, monitor and SLO with
//    its status (ok / review / unsupported) and why.
// 2. The person compares each original with its translation side by side,
//    may ask the AI for the queries the rules could not map (each answer is
//    validated by the query engine and marked review), and picks what to import.
// 3. Import saves dashboards (query dashboards), alert rules and SLOs; the
//    collector configuration replacing the Datadog agent can be downloaded, and
//    "Your bill" estimates the cost against Shield360's published plans.
// Every link stays inside Engineering.

import { useMemo, useRef, useState } from "react";
import { ArrowRightLeft, Download, FileUp, KeyRound, Sparkles, Upload } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { Select } from "@/components/base/select/select";
import { Badge } from "@/components/base/badges/badges";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
import { DATADOG_SITES } from "@/lib/migration/datadog-pull";
import { MIGRATION_LIMITS, MIGRATION_MAX_BYTES, type AiRequestItem, type ImportResult, type ItemStatus, type MigrationPlan, type PanelItem } from "@/lib/migration/types";
import { importExport, previewExport, pullFromDatadog, translateWithAi } from "./api";
import BillEstimate from "./bill-estimate";

const STATUS_COLOR: Record<ItemStatus, "success" | "warning" | "gray"> = { ok: "success", review: "warning", unsupported: "gray" };

function StatusBadge({ status }: { status: ItemStatus }) {
	const m = getMessage();
	return (
		<Badge size="sm" color={STATUS_COLOR[status]}>
			{m.MIGUI_STATUS[status]}
		</Badge>
	);
}

function Code({ children }: { children: string }) {
	return <pre className="max-h-48 overflow-auto rounded-md bg-bg-secondary p-2 font-mono text-xs break-all whitespace-pre-wrap text-text-secondary ring-1 ring-border-secondary">{children}</pre>;
}

function Notes({ notes, reason }: { notes: string[]; reason?: string }) {
	if (!notes.length && !reason) return null;
	return (
		<ul className="flex flex-col gap-1 text-xs text-tertiary">
			{reason ? <li className="text-error-primary">{reason}</li> : null}
			{notes.map((n) => (
				<li key={n}>{n}</li>
			))}
		</ul>
	);
}

/** One panel: the original queries beside their translations. */
function PanelRow({ panel, selected }: { panel: PanelItem; selected: boolean }) {
	const m = getMessage();
	return (
		<div className={`grid gap-3 border-t border-border-secondary px-4 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] ${selected ? "" : "opacity-60"}`}>
			<div className="flex flex-col gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<p className="text-sm font-medium text-text-primary">{panel.title}</p>
					<StatusBadge status={panel.status} />
					<span className="text-xs text-tertiary">{m.MIGUI_PANEL_TYPE(panel.originalType, panel.viz ? m.QD_VIZ_LABEL[panel.viz] : null)}</span>
				</div>
				<p className="text-xs font-medium text-text-secondary">{m.MIGUI_ORIGINAL}</p>
				{panel.queries.length ? panel.queries.map((q) => <Code key={q.name}>{`${q.name}: ${q.original}`}</Code>) : <p className="text-xs text-tertiary">{m.MIGUI_NO_QUERY}</p>}
				{panel.formulas.map((f) => (
					<Code key={f.name}>{`${f.name} = ${f.original}`}</Code>
				))}
			</div>
			<div className="flex flex-col gap-2">
				<p className="text-xs font-medium text-text-secondary">{m.MIGUI_TRANSLATED}</p>
				{panel.queries.map((q) =>
					q.expr ? (
						<div key={q.name} className="flex flex-col gap-1">
							<Code>{`${q.name}: ${q.expr}`}</Code>
							{q.ai ? <span className="text-xs text-warning-primary">{m.MIGUI_AI_TRANSLATED}</span> : null}
						</div>
					) : (
						<p key={q.name} className="text-xs text-tertiary">
							{q.name}: {q.reason ?? m.MIGUI_NOT_TRANSLATED}
						</p>
					)
				)}
				{panel.formulas.map((f) => (f.expr ? <Code key={f.name}>{`${f.name} = ${f.expr}`}</Code> : null))}
				<Notes notes={panel.notes} reason={panel.status === "unsupported" ? panel.reason : undefined} />
			</div>
		</div>
	);
}

type Source = { kind: "file"; name: string } | { kind: "datadog" };

/** AI results written into the plan in the browser, for the preview; the server checks them again on import. */
function withAi(plan: MigrationPlan, ai: Record<string, string>): MigrationPlan {
	const dashboards = plan.dashboards.map((d) => ({
		...d,
		panels: d.panels.map((p) => {
			if (p.status !== "unsupported" || !p.viz) return p;
			const queries = p.queries.map((q) => {
				const expr = !q.expr && q.aiCandidate ? ai[`${p.id}#${q.name}`] : undefined;
				return expr ? { ...q, expr, ai: true, reason: undefined } : q;
			});
			const done = queries.every((q) => q.expr) && p.formulas.every((f) => f.expr);
			return done && queries.some((q) => q.ai) ? { ...p, queries, status: "review" as const, reason: undefined } : { ...p, queries };
		}),
	}));
	const monitors = plan.monitors.map((item) => {
		const expr = item.status === "unsupported" && item.query?.aiCandidate ? ai[item.id] : undefined;
		return expr && item.query ? { ...item, status: "review" as const, query: { ...item.query, expr, ai: true }, reason: undefined } : item;
	});
	return { ...plan, dashboards, monitors };
}

function aiCandidates(plan: MigrationPlan, done: Record<string, string>): AiRequestItem[] {
	const out: AiRequestItem[] = [];
	for (const d of plan.dashboards) {
		for (const p of d.panels) {
			if (!p.viz) continue;
			for (const q of p.queries) {
				const id = `${p.id}#${q.name}`;
				if (!q.expr && q.aiCandidate && q.original && !done[id]) out.push({ id, dialect: d.source, text: q.original.slice(0, MIGRATION_LIMITS.aiQueryLength) });
			}
		}
	}
	for (const item of plan.monitors) {
		if (item.query && !item.query.expr && item.query.aiCandidate && !done[item.id]) out.push({ id: item.id, dialect: "datadog", text: item.original.slice(0, MIGRATION_LIMITS.aiQueryLength) });
	}
	return out;
}

function DatadogPull({ onPulled, busy, setBusy }: { onPulled: (document: string, plan: MigrationPlan, config: string) => void; busy: boolean; setBusy: (b: boolean) => void }) {
	const m = getMessage();
	const [site, setSite] = useState<string>(DATADOG_SITES[0]);
	const [apiKey, setApiKey] = useState("");
	const [appKey, setAppKey] = useState("");
	const [what, setWhat] = useState({ dashboards: true, monitors: true, slos: true });
	const [error, setError] = useState<string | null>(null);
	const pull = async () => {
		setError(null);
		setBusy(true);
		const res = await pullFromDatadog({ site, apiKey: apiKey.trim(), appKey: appKey.trim(), ...what });
		setBusy(false);
		// The keys are not kept once the request is done.
		setApiKey("");
		setAppKey("");
		if (!res.ok) return setError(res.err);
		onPulled(res.data.document, res.data.plan, res.data.collectorConfig);
	};
	return (
		<div className="flex flex-col gap-3">
			<p className="text-xs text-tertiary">{m.MIGUI_KEYS_NOTICE}</p>
			<div className="grid gap-3 md:grid-cols-3">
				<Select size="sm" label={m.MIGUI_SITE} selectedKey={site} onSelectionChange={(k) => k && setSite(String(k))} items={DATADOG_SITES.map((s) => ({ id: s, label: s }))}>
					{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
				</Select>
				<Input size="sm" label={m.MIGUI_API_KEY} type="password" value={apiKey} onChange={setApiKey} autoComplete="off" />
				<Input size="sm" label={m.MIGUI_APP_KEY} type="password" value={appKey} onChange={setAppKey} autoComplete="off" />
			</div>
			<div className="flex flex-wrap gap-4">
				{(["dashboards", "monitors", "slos"] as const).map((k) => (
					<Checkbox key={k} label={m.MIGUI_PULL_WHAT[k]} isSelected={what[k]} onChange={(v) => setWhat((w) => ({ ...w, [k]: v }))} />
				))}
			</div>
			{error ? (
				<p role="alert" className="text-sm text-error-primary">
					{error}
				</p>
			) : null}
			<div>
				<Button size="sm" color="primary" iconLeading={KeyRound} isLoading={busy} isDisabled={!apiKey || !appKey} onPress={pull}>
					{m.MIGUI_PULL}
				</Button>
			</div>
		</div>
	);
}

export default function MigrationPage() {
	const m = getMessage();
	const fileInput = useRef<HTMLInputElement>(null);
	const [mode, setMode] = useState<"upload" | "datadog">("upload");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [document, setDocument] = useState<string | null>(null);
	const [source, setSource] = useState<Source | null>(null);
	const [basePlan, setBasePlan] = useState<MigrationPlan | null>(null);
	const [collectorConfig, setCollectorConfig] = useState("");
	const [ai, setAi] = useState<Record<string, string>>({});
	const [aiState, setAiState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });
	const [selection, setSelection] = useState<{ dashboards: Set<string>; monitors: Set<string>; slos: Set<string> }>({ dashboards: new Set(), monitors: new Set(), slos: new Set() });
	const [result, setResult] = useState<ImportResult | null>(null);
	const [importing, setImporting] = useState(false);

	const plan = useMemo(() => (basePlan ? withAi(basePlan, ai) : null), [basePlan, ai]);
	const pending = useMemo(() => (basePlan ? aiCandidates(basePlan, ai) : []), [basePlan, ai]);

	const loaded = (doc: string, next: MigrationPlan, config: string, from: Source) => {
		setDocument(doc);
		setSource(from);
		setBasePlan(next);
		setCollectorConfig(config);
		setAi({});
		setResult(null);
		setSelection({
			dashboards: new Set(next.dashboards.filter((d) => d.panels.some((p) => p.status !== "unsupported")).map((d) => d.key)),
			monitors: new Set(next.monitors.filter((x) => x.status !== "unsupported").map((x) => x.id)),
			slos: new Set(next.slos.filter((x) => x.status !== "unsupported").map((x) => x.id)),
		});
	};

	const onFile = async (file: File | undefined) => {
		setError(null);
		if (!file) return;
		if (file.size > MIGRATION_MAX_BYTES) return setError(m.MIG_INPUT_TOO_LARGE(MIGRATION_MAX_BYTES / 1024 / 1024));
		const text = await file.text();
		setBusy(true);
		const res = await previewExport(text);
		setBusy(false);
		if (!res.ok) return setError(res.err);
		loaded(text, res.data.plan, res.data.collectorConfig, { kind: "file", name: file.name.slice(0, 120) });
	};

	const runAi = async () => {
		const items = pending.slice(0, MIGRATION_LIMITS.aiQueries);
		if (!items.length) return;
		setAiState({ busy: true, message: null });
		const res = await translateWithAi(items);
		if (!res.ok) return setAiState({ busy: false, message: res.err });
		const accepted = res.data.results.filter((r) => r.expr);
		setAi((prev) => ({ ...prev, ...Object.fromEntries(accepted.map((r) => [r.id, r.expr as string])) }));
		setAiState({ busy: false, message: m.MIGUI_AI_DONE(accepted.length, items.length) });
	};

	const toggle = (kind: "dashboards" | "monitors" | "slos", id: string, on: boolean) =>
		setSelection((s) => {
			const next = new Set(s[kind]);
			if (on) next.add(id);
			else next.delete(id);
			return { ...s, [kind]: next };
		});

	const runImport = async () => {
		if (!document) return;
		setImporting(true);
		const res = await importExport(document, { dashboards: Array.from(selection.dashboards), monitors: Array.from(selection.monitors), slos: Array.from(selection.slos) }, ai);
		setImporting(false);
		if (!res.ok) return setError(res.err);
		setResult(res.data);
	};

	const download = () => {
		const blob = new Blob([collectorConfig], { type: "text/yaml" });
		const url = URL.createObjectURL(blob);
		const a = window.document.createElement("a");
		a.href = url;
		a.download = "shield360-collector.yaml";
		a.click();
		URL.revokeObjectURL(url);
	};

	const counts = plan ? countOf(plan) : null;
	const selectedCount = selection.dashboards.size + selection.monitors.size + selection.slos.size;

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-bg-secondary">
			<FeaturePageHeader title={m.MIGUI_TITLE} description={m.MIGUI_DESCRIPTION} icon={<ArrowRightLeft className="size-4" />} />
			<div className="flex flex-col gap-4 p-4">
				<section className="flex flex-col gap-3 rounded-xl bg-bg-primary p-4 ring-1 ring-border-secondary">
					<div className="flex flex-wrap items-center gap-2">
						<Button size="sm" color={mode === "upload" ? "primary" : "secondary"} iconLeading={Upload} onPress={() => setMode("upload")}>
							{m.MIGUI_MODE_UPLOAD}
						</Button>
						<Button size="sm" color={mode === "datadog" ? "primary" : "secondary"} iconLeading={KeyRound} onPress={() => setMode("datadog")}>
							{m.MIGUI_MODE_DATADOG}
						</Button>
					</div>
					{mode === "upload" ? (
						<div className="flex flex-col gap-2">
							<p className="text-sm text-text-secondary">{m.MIGUI_UPLOAD_HINT(MIGRATION_MAX_BYTES / 1024 / 1024)}</p>
							<input ref={fileInput} type="file" accept="application/json,.json" className="sr-only" aria-label={m.MIGUI_CHOOSE_FILE} onChange={(e) => onFile(e.target.files?.[0])} />
							<div>
								<Button size="sm" color="secondary" iconLeading={FileUp} isLoading={busy} onPress={() => fileInput.current?.click()}>
									{m.MIGUI_CHOOSE_FILE}
								</Button>
							</div>
						</div>
					) : (
						<DatadogPull busy={busy} setBusy={setBusy} onPulled={(doc, next, config) => loaded(doc, next, config, { kind: "datadog" })} />
					)}
					{error ? (
						<p role="alert" className="text-sm text-error-primary">
							{error}
						</p>
					) : null}
				</section>

				{!plan ? (
					<div className="flex flex-col items-center gap-2 rounded-xl bg-bg-primary px-6 py-12 text-center ring-1 ring-border-secondary">
						<ArrowRightLeft aria-hidden="true" className="size-6 text-fg-quaternary" />
						<p className="text-sm font-medium text-text-primary">{m.MIGUI_EMPTY_TITLE}</p>
						<p className="max-w-xl text-sm text-tertiary">{m.MIGUI_EMPTY_HINT}</p>
					</div>
				) : (
					<>
						<section className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-bg-primary p-4 ring-1 ring-border-secondary">
							<div className="flex flex-col gap-1">
								<p className="text-sm font-medium text-text-primary">{source?.kind === "file" ? m.MIGUI_FROM_FILE(source.name) : m.MIGUI_FROM_DATADOG}</p>
								<p className="text-sm text-tertiary">{counts ? m.MIGUI_COUNTS(counts.ok, counts.review, counts.unsupported) : null}</p>
							</div>
							<div className="flex flex-wrap gap-2">
								{pending.length ? (
									<Button size="sm" color="secondary" iconLeading={Sparkles} isLoading={aiState.busy} onPress={runAi}>
										{m.MIGUI_AI_BUTTON(Math.min(pending.length, MIGRATION_LIMITS.aiQueries))}
									</Button>
								) : null}
								<Button size="sm" color="primary" isLoading={importing} isDisabled={!selectedCount} onPress={runImport}>
									{m.MIGUI_IMPORT(selectedCount)}
								</Button>
							</div>
							{aiState.message ? <p className="w-full text-xs text-tertiary">{aiState.message}</p> : null}
							{pending.length ? <p className="w-full text-xs text-tertiary">{m.MIGUI_AI_HINT}</p> : null}
						</section>

						{result ? <ImportSummary result={result} /> : null}

						{plan.dashboards.map((d) => (
							<section key={d.key} className="overflow-hidden rounded-xl bg-bg-primary ring-1 ring-border-secondary">
								<div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
									<Checkbox label={m.MIGUI_DASHBOARD_LABEL(d.title, d.panels.length)} isSelected={selection.dashboards.has(d.key)} onChange={(v) => toggle("dashboards", d.key, v)} />
									<span className="text-xs text-tertiary">{d.source === "grafana" ? "Grafana" : "Datadog"}</span>
								</div>
								{d.notes.length ? (
									<div className="px-4 pb-2">
										<Notes notes={d.notes} />
									</div>
								) : null}
								{d.panels.map((p) => (
									<PanelRow key={p.id} panel={p} selected={selection.dashboards.has(d.key) && p.status !== "unsupported"} />
								))}
							</section>
						))}

						{plan.monitors.length ? (
							<section className="overflow-hidden rounded-xl bg-bg-primary ring-1 ring-border-secondary">
								<h2 className="px-4 py-3 text-sm font-semibold text-text-primary">{m.MIGUI_MONITORS(plan.monitors.length)}</h2>
								{plan.monitors.map((item) => (
									<div key={item.id} className="grid gap-3 border-t border-border-secondary px-4 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
										<div className="flex flex-col gap-2">
											<div className="flex flex-wrap items-center gap-2">
												<Checkbox label={item.name} isSelected={selection.monitors.has(item.id)} isDisabled={item.status === "unsupported" && !item.query?.ai} onChange={(v) => toggle("monitors", item.id, v)} />
												<StatusBadge status={item.status} />
												<span className="text-xs text-tertiary">{item.originalType}</span>
											</div>
											<Code>{item.original || "—"}</Code>
										</div>
										<div className="flex flex-col gap-2">
											{item.query?.expr ? <Code>{item.query.expr}</Code> : null}
											{item.query?.ai ? <span className="text-xs text-warning-primary">{m.MIGUI_AI_TRANSLATED}</span> : null}
											{item.rules.map((r) => (
												<p key={r.name} className="text-xs text-text-secondary">
													{m.MIGUI_RULE_SUMMARY(r.name, r.severity, String(r.params.reduce), Number(r.params.windowMinutes), String(r.params.op), Number(r.params.threshold))}
												</p>
											))}
											<Notes notes={item.notes} reason={item.status === "unsupported" ? item.reason : undefined} />
										</div>
									</div>
								))}
							</section>
						) : null}

						{plan.slos.length ? (
							<section className="overflow-hidden rounded-xl bg-bg-primary ring-1 ring-border-secondary">
								<h2 className="px-4 py-3 text-sm font-semibold text-text-primary">{m.MIGUI_SLOS(plan.slos.length)}</h2>
								{plan.slos.map((item) => (
									<div key={item.id} className="grid gap-3 border-t border-border-secondary px-4 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
										<div className="flex flex-col gap-2">
											<div className="flex flex-wrap items-center gap-2">
												<Checkbox label={item.name} isSelected={selection.slos.has(item.id)} isDisabled={!item.slo} onChange={(v) => toggle("slos", item.id, v)} />
												<StatusBadge status={item.status} />
											</div>
											<Code>{item.original || "—"}</Code>
										</div>
										<div className="flex flex-col gap-2">
											{item.slo ? <p className="text-xs text-text-secondary">{m.MIGUI_SLO_SUMMARY(item.slo.service, item.slo.indicator, item.slo.target, item.slo.windowDays, item.slo.latencyThresholdMs)}</p> : null}
											<Notes notes={item.notes} reason={item.status === "unsupported" ? item.reason : undefined} />
										</div>
									</div>
								))}
							</section>
						) : null}

						{plan.skipped.length ? (
							<section className="rounded-xl bg-bg-primary p-4 ring-1 ring-border-secondary">
								<h2 className="mb-2 text-sm font-semibold text-text-primary">{m.MIGUI_SKIPPED}</h2>
								<ul className="flex flex-col gap-1 text-xs text-tertiary">
									{plan.skipped.map((s, i) => (
										<li key={`${s.what}-${i}`}>
											{s.what}: {s.reason}
										</li>
									))}
								</ul>
							</section>
						) : null}

						<section className="flex flex-col gap-3 rounded-xl bg-bg-primary p-4 ring-1 ring-border-secondary">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div>
									<h2 className="text-sm font-semibold text-text-primary">{m.MIGUI_COLLECTOR_TITLE}</h2>
									<p className="text-xs text-tertiary">{m.MIGUI_COLLECTOR_HINT}</p>
								</div>
								<Button size="sm" color="secondary" iconLeading={Download} onPress={download}>
									{m.MIGUI_COLLECTOR_DOWNLOAD}
								</Button>
							</div>
							<pre className="max-h-96 overflow-auto rounded-md bg-bg-secondary p-3 font-mono text-xs text-text-secondary ring-1 ring-border-secondary">{collectorConfig}</pre>
						</section>
					</>
				)}

				<BillEstimate detected={plan?.detected ?? null} />
			</div>
		</div>
	);
}

function countOf(plan: MigrationPlan): Record<ItemStatus, number> {
	const c: Record<ItemStatus, number> = { ok: 0, review: 0, unsupported: 0 };
	for (const d of plan.dashboards) for (const p of d.panels) c[p.status]++;
	for (const x of plan.monitors) c[x.status]++;
	for (const x of plan.slos) c[x.status]++;
	return c;
}

function ImportSummary({ result }: { result: ImportResult }) {
	const m = getMessage();
	return (
		<section className="flex flex-col gap-2 rounded-xl bg-bg-primary p-4 ring-1 ring-border-secondary">
			<h2 className="text-sm font-semibold text-text-primary">{m.MIGUI_IMPORTED(result.dashboards.length, result.rules.length, result.slos.length)}</h2>
			<ul className="flex flex-col gap-1 text-sm">
				{result.dashboards.map((d) => (
					<li key={d.id}>
						<Button size="sm" color="link-color" href={`/telemetry/dashboards?board=${encodeURIComponent(d.id)}`}>
							{d.title}
						</Button>
						<span className="ml-2 text-xs text-tertiary">{m.MIGUI_IMPORTED_PANELS(d.panels, d.skipped.length)}</span>
					</li>
				))}
			</ul>
			{result.rules.length ? (
				<div>
					<Button size="sm" color="link-color" href="/alerts/rules">
						{m.MIGUI_OPEN_RULES}
					</Button>
				</div>
			) : null}
			{result.slos.length ? (
				<div>
					<Button size="sm" color="link-color" href="/telemetry/slos">
						{m.MIGUI_OPEN_SLOS}
					</Button>
				</div>
			) : null}
			{result.failed.length ? (
				<ul className="flex flex-col gap-1 text-xs text-error-primary">
					{result.failed.map((f, i) => (
						<li key={`${f.name}-${i}`}>
							{f.name}: {f.reason}
						</li>
					))}
				</ul>
			) : null}
		</section>
	);
}
