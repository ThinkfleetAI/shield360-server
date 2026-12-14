"use client";

/**
 * SHIELD: collector protection — the environment's collector rules (custom
 * rules for coding-agent tool calls and AI proxy requests, in the runtime
 * protection rule language) and decoy credential settings, on Compliance →
 * Policies. Saved by its own button, not the page's Save.
 *
 * Expressions are checked as they are typed with the same parser the server
 * and the collector use. Whether the caller may change anything comes from
 * the server; the PUT route checks it again and re-validates everything.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import {
	CANARY_LIMITS,
	CANARY_PRESETS,
	COLLECTOR_RULE_ACTIONS,
	COLLECTOR_RULE_CONTEXTS,
	COLLECTOR_RULE_LIMITS,
	canaryInputMessage,
	collectorRuleIdFor,
	collectorRulesInputMessage,
	parseCanaryInput,
	parseCollectorRulesInput,
	type CanaryPreset,
	type CanarySettings,
	type CollectorRule,
	type CollectorRuleAction,
	type CollectorRuleContext,
} from "@/lib/platform/collector/protection";
import { exprErrorMessage } from "@/lib/security/rasp/custom-rules";
import { compileRuleExpr, ruleContextFields } from "@/lib/security/rasp/rule-expr";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type ProtectionResponse = { rules: CollectorRule[]; canary: CanarySettings; updatedAt: string | null; canManage: boolean };
type Draft = CollectorRule & { key: string };

const SELECT =
	"h-8 rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 disabled:cursor-not-allowed disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";
const HINT = "text-xs text-stone-500 dark:text-stone-400";
const LABEL = "text-xs font-medium text-stone-700 dark:text-stone-300";
const CHIP = "rounded-sm border border-stone-200 bg-stone-50 px-1.5 py-0.5 font-mono text-xs text-stone-700 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-300";

let nextKey = 0;
const toDraft = (r: CollectorRule): Draft => ({ ...r, key: `c${nextKey++}` });
const fromDraft = ({ key: _key, ...rule }: Draft): CollectorRule => rule;
const pathsOf = (text: string) =>
	text
		.split(/\r?\n/)
		.map((p) => p.trim())
		.filter(Boolean);

export default function CollectorProtectionSection() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const load = useFetchWrapper<ProtectionResponse>();
	const save = useFetchWrapper<{ rules: CollectorRule[]; canary: CanarySettings }>();
	const [drafts, setDrafts] = useState<Draft[] | null>(null);
	const [canary, setCanary] = useState<CanarySettings | null>(null);
	const [envPaths, setEnvPaths] = useState("");
	const [dirty, setDirty] = useState(false);
	const [saved, setSaved] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);

	const reload = useCallback(() => {
		setSaved(false);
		setDirty(false);
		setSaveError(null);
		load.fireRequest({
			url: "/api/collector/protection",
			requestType: "GET",
			responseDataKey: "data",
			successCb: (data?: ProtectionResponse) => {
				setDrafts((data?.rules || []).map(toDraft));
				setCanary(data?.canary || null);
				setEnvPaths((data?.canary?.envPaths || []).join("\n"));
			},
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		// The settings belong to the environment, so a project switch reloads them.
		if (pingStatus === "success") reload();
	}, [pingStatus, reload]);

	const exprErrors = useMemo(() => {
		const out: Record<string, string> = {};
		for (const d of drafts || []) {
			const r = compileRuleExpr(d.expression, d.context);
			if (!r.ok) out[d.key] = exprErrorMessage(r.error);
		}
		return out;
	}, [drafts]);

	if (pingStatus !== "success" || (!load.isFetched && load.isLoading)) return <IntermediateState type="loading" />;
	if (load.error || !load.data) {
		return (
			<div role="alert" className="flex items-center gap-3 text-sm text-red-600 dark:text-red-400">
				<span>{m.COLLECTOR_PROTECTION_LOAD_FAILED}</span>
				<Button size="sm" variant="outline" onClick={reload}>
					{m.COLLECTOR_PROTECTION_RETRY}
				</Button>
			</div>
		);
	}
	if (!drafts || !canary) return <IntermediateState type="loading" />;

	const canManage = load.data.canManage;
	const readOnly = !canManage || save.isLoading;

	const touched = () => {
		setDirty(true);
		setSaved(false);
		setSaveError(null);
	};
	const change = (next: Draft[]) => {
		setDrafts(next);
		touched();
	};
	const update = (key: string, patch: Partial<Draft>) => change(drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)));
	const add = () => {
		const id = collectorRuleIdFor(m.COLLECTOR_RULES_NEW_NAME, drafts.map((d) => d.id));
		change([...drafts, toDraft({ id, name: m.COLLECTOR_RULES_NEW_NAME, context: "agent_tool", expression: "", action: "warn", enabled: true })]);
	};
	const setCanaryField = (patch: Partial<CanarySettings>) => {
		setCanary({ ...canary, ...patch });
		touched();
	};
	const togglePreset = (preset: CanaryPreset, on: boolean) =>
		setCanaryField({ presets: on ? CANARY_PRESETS.filter((p) => p === preset || canary.presets.includes(p)) : canary.presets.filter((p) => p !== preset) });

	const onSave = () => {
		const rules = parseCollectorRulesInput(drafts.map(fromDraft));
		if (!rules.ok) {
			setSaveError(collectorRulesInputMessage(rules));
			return;
		}
		const decoys = parseCanaryInput({ ...canary, envPaths: pathsOf(envPaths) });
		if (!decoys.ok) {
			setSaveError(canaryInputMessage(decoys));
			return;
		}
		setSaveError(null);
		save.fireRequest({
			url: "/api/collector/protection",
			requestType: "PUT",
			body: JSON.stringify({ rules: rules.rules, canary: decoys.canary }),
			responseDataKey: "data",
			successCb: (data?: { rules: CollectorRule[]; canary: CanarySettings }) => {
				if (data?.rules) setDrafts(data.rules.map(toDraft));
				if (data?.canary) {
					setCanary(data.canary);
					setEnvPaths(data.canary.envPaths.join("\n"));
				}
				setDirty(false);
				setSaved(true);
			},
			failureCb: (message?: string) => setSaveError(message || m.COLLECTOR_PROTECTION_SAVE_FAILED),
		});
	};

	return (
		<div className="flex flex-col gap-4" data-testid="collector-protection">
			<p className={`max-w-3xl ${HINT}`}>{m.COLLECTOR_PROTECTION_INTRO}</p>
			{!canManage ? <p className={HINT}>{m.COLLECTOR_PROTECTION_READ_ONLY}</p> : null}

			<Panel
				title={m.COLLECTOR_RULES_TITLE}
				actions={
					canManage ? (
						<Button size="sm" variant="outline" onClick={add} disabled={readOnly || drafts.length >= COLLECTOR_RULE_LIMITS.rules}>
							<Plus className="mr-1 h-4 w-4" />
							{m.COLLECTOR_RULES_ADD}
						</Button>
					) : null
				}
			>
				{drafts.length === 0 ? (
					<p className="rounded-md border border-dashed border-stone-300 p-4 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">{m.COLLECTOR_RULES_EMPTY}</p>
				) : (
					<ol className="divide-y divide-stone-200 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
						{drafts.map((d) => {
							const fields = Object.keys(ruleContextFields(d.context) || {});
							return (
								<li key={d.key} className="flex flex-col gap-3 p-3" aria-label={d.name || d.id}>
									<div className="grid gap-3 md:grid-cols-[2fr_1fr_1fr_auto_auto_auto]">
										<div>
											<label htmlFor={`crule-name-${d.key}`} className={LABEL}>
												{m.COLLECTOR_RULES_NAME}
											</label>
											<Input id={`crule-name-${d.key}`} value={d.name} disabled={readOnly} maxLength={COLLECTOR_RULE_LIMITS.name} onChange={(e) => update(d.key, { name: e.target.value })} />
										</div>
										<div>
											<label htmlFor={`crule-id-${d.key}`} className={LABEL}>
												{m.COLLECTOR_RULES_ID}
											</label>
											<Input id={`crule-id-${d.key}`} value={d.id} disabled={readOnly} className="font-mono text-xs" onChange={(e) => update(d.key, { id: e.target.value.toLowerCase() })} />
										</div>
										<div>
											<label htmlFor={`crule-context-${d.key}`} className={`block ${LABEL}`}>
												{m.COLLECTOR_RULES_CONTEXT}
											</label>
											<select id={`crule-context-${d.key}`} className={`mt-1 ${SELECT}`} value={d.context} disabled={readOnly} onChange={(e) => update(d.key, { context: e.target.value as CollectorRuleContext })}>
												{COLLECTOR_RULE_CONTEXTS.map((c) => (
													<option key={c} value={c}>
														{m.COLLECTOR_RULES_CONTEXT_LABELS[c]}
													</option>
												))}
											</select>
										</div>
										<div>
											<label htmlFor={`crule-action-${d.key}`} className={`block ${LABEL}`}>
												{m.COLLECTOR_RULES_ACTION}
											</label>
											<select id={`crule-action-${d.key}`} className={`mt-1 ${SELECT}`} value={d.action} disabled={readOnly} onChange={(e) => update(d.key, { action: e.target.value as CollectorRuleAction })}>
												{COLLECTOR_RULE_ACTIONS.map((a) => (
													<option key={a} value={a}>
														{m.COLLECTOR_RULES_ACTION_LABELS[a]}
													</option>
												))}
											</select>
										</div>
										<div className="flex flex-col items-start gap-2">
											<label htmlFor={`crule-enabled-${d.key}`} className={LABEL}>
												{m.COLLECTOR_RULES_ENABLED}
											</label>
											<Switch id={`crule-enabled-${d.key}`} checked={d.enabled} disabled={readOnly} onCheckedChange={(v) => update(d.key, { enabled: v })} aria-label={m.COLLECTOR_RULES_ENABLED} />
										</div>
										{canManage ? (
											<div className="flex items-end">
												<Button size="sm" variant="ghost" onClick={() => change(drafts.filter((x) => x.key !== d.key))} disabled={readOnly} aria-label={m.COLLECTOR_RULES_REMOVE}>
													<Trash2 className="h-4 w-4" />
												</Button>
											</div>
										) : null}
									</div>
									<p className={HINT}>{m.COLLECTOR_RULES_ID_HINT}</p>
									<div>
										<label htmlFor={`crule-expr-${d.key}`} className={LABEL}>
											{m.COLLECTOR_RULES_EXPRESSION}
										</label>
										<Textarea
											id={`crule-expr-${d.key}`}
											rows={2}
											value={d.expression}
											disabled={readOnly}
											placeholder={m.COLLECTOR_RULES_EXPRESSION_PLACEHOLDER}
											spellCheck={false}
											className="font-mono text-xs"
											aria-invalid={exprErrors[d.key] ? true : undefined}
											aria-describedby={`crule-expr-status-${d.key}`}
											onChange={(e) => update(d.key, { expression: e.target.value })}
										/>
										<p id={`crule-expr-status-${d.key}`} className={`mt-1 text-xs ${exprErrors[d.key] ? "text-red-600 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`}>
											{exprErrors[d.key] || ""}
										</p>
									</div>
									<div>
										<p className={`mb-1 ${LABEL}`}>{m.COLLECTOR_RULES_FIELDS}</p>
										<ul className="flex flex-wrap gap-1.5">
											{fields.map((f) => (
												<li key={f} className={CHIP}>
													{f}
												</li>
											))}
										</ul>
										{d.context === "ai_proxy" ? <p className={`mt-1 ${HINT}`}>{m.COLLECTOR_RULES_TOKENS_HINT}</p> : null}
									</div>
								</li>
							);
						})}
					</ol>
				)}
			</Panel>

			<Panel title={m.CANARY_TITLE}>
				<div className="flex flex-col gap-3">
					<p className={`max-w-3xl ${HINT}`}>{m.CANARY_INTRO}</p>
					<p className="max-w-3xl text-xs text-amber-700 dark:text-amber-400">{m.CANARY_SAFETY}</p>
					<label className="flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
						<Switch checked={canary.enabled} disabled={readOnly} onCheckedChange={(v) => setCanaryField({ enabled: v })} aria-label={m.CANARY_ENABLED} />
						{m.CANARY_ENABLED}
					</label>
					<fieldset className="flex flex-col gap-1.5" disabled={readOnly || !canary.enabled}>
						<legend className={LABEL}>{m.CANARY_PRESETS_LABEL}</legend>
						{CANARY_PRESETS.map((p) => (
							<label key={p} className="flex items-center gap-2 text-sm text-stone-800 disabled:opacity-60 dark:text-stone-200">
								<input type="checkbox" checked={canary.presets.includes(p)} onChange={(e) => togglePreset(p, e.target.checked)} />
								{m.CANARY_PRESET_LABELS[p]}
							</label>
						))}
					</fieldset>
					<div>
						<label htmlFor="canary-env-paths" className={LABEL}>
							{m.CANARY_ENV_PATHS}
						</label>
						<Textarea
							id="canary-env-paths"
							rows={3}
							value={envPaths}
							disabled={readOnly || !canary.enabled}
							spellCheck={false}
							className="font-mono text-xs"
							onChange={(e) => {
								setEnvPaths(e.target.value);
								touched();
							}}
						/>
						<p className={`mt-1 ${HINT}`}>{m.CANARY_ENV_PATHS_HINT(CANARY_LIMITS.envPaths)}</p>
					</div>
				</div>
			</Panel>

			{canManage ? (
				<div className="flex items-center gap-3">
					<Button size="sm" onClick={onSave} disabled={save.isLoading || !dirty}>
						{save.isLoading ? m.COLLECTOR_PROTECTION_SAVING : m.COLLECTOR_PROTECTION_SAVE}
					</Button>
					{saveError ? (
						<span role="alert" className="text-sm text-red-600 dark:text-red-400">
							{saveError}
						</span>
					) : saved ? (
						<span className="text-sm text-emerald-700 dark:text-emerald-400">{m.COLLECTOR_PROTECTION_SAVED}</span>
					) : dirty ? (
						<span className={HINT}>{m.COLLECTOR_PROTECTION_UNSAVED}</span>
					) : null}
				</div>
			) : null}
		</div>
	);
}
