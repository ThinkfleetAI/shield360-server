"use client";

/**
 * SHIELD: the ingest pipeline settings — what happens to telemetry between
 * arrival and storage. Saved settings apply to the platform's own write path
 * at once and, for the database the bundled collector serves, are pushed to
 * every collector through the OpAMP server; each collector's answer is shown
 * below the form.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Trash2, Waypoints } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type Pattern = { name: string; regex: string };

type Policy = {
	mapVendorAttributes: boolean;
	redactSecrets: boolean;
	priceAtIngest: boolean;
	overwriteSdkCost: boolean;
	extraRedactionPatterns: Pattern[];
};

type AgentStatus = {
	id: string;
	status: "applied" | "applying" | "failed" | "unset" | "unknown";
	error?: string;
	current: boolean;
	healthy: boolean;
	instanceOverride: boolean;
};

type CollectorState =
	| { applies: false }
	| {
			applies: true;
			reachable: boolean;
			agents: AgentStatus[];
			pushed?: { ok: true; applied: number } | { ok: false; error: string };
	  };

type Payload = { policy: Policy; collector: CollectorState };

const DEFAULT_POLICY: Policy = {
	mapVendorAttributes: true,
	redactSecrets: true,
	priceAtIngest: true,
	overwriteSdkCost: false,
	extraRedactionPatterns: [],
};

const TOAST_ID = "ingest-pipeline";

function statusTone(agent: AgentStatus): string {
	if (agent.status === "failed") {
		return "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300";
	}
	if (agent.status === "applied" && agent.current) {
		return "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300";
	}
	return "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300";
}

export default function IngestPipelineSettings() {
	const m = getMessage();
	const [policy, setPolicy] = useState<Policy>(DEFAULT_POLICY);
	const [collector, setCollector] = useState<CollectorState>({ applies: false });

	const { data, fireRequest: load, isLoading } = useFetchWrapper<Payload>();
	const { fireRequest: save, isLoading: isSaving } = useFetchWrapper<Payload>();

	useEffect(() => {
		load({ requestType: "GET", url: "/api/ingest/pipeline" });
	}, [load]);

	useEffect(() => {
		if (!data) return;
		if (data.policy) setPolicy({ ...DEFAULT_POLICY, ...data.policy });
		if (data.collector) setCollector(data.collector);
	}, [data]);

	const update = useCallback((next: Partial<Policy>) => {
		setPolicy((current) => ({ ...current, ...next }));
	}, []);

	const updatePattern = (index: number, next: Partial<Pattern>) =>
		setPolicy((current) => ({
			...current,
			extraRedactionPatterns: current.extraRedactionPatterns.map((p, i) => (i === index ? { ...p, ...next } : p)),
		}));

	const removePattern = (index: number) =>
		setPolicy((current) => ({
			...current,
			extraRedactionPatterns: current.extraRedactionPatterns.filter((_, i) => i !== index),
		}));

	const addPattern = () =>
		setPolicy((current) => ({
			...current,
			extraRedactionPatterns: [...current.extraRedactionPatterns, { name: "", regex: "" }],
		}));

	const handleSave = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		save({
			requestType: "PUT",
			url: "/api/ingest/pipeline",
			body: JSON.stringify(policy),
			successCb: (response?: Payload) => {
				if (response?.policy) setPolicy({ ...DEFAULT_POLICY, ...response.policy });
				if (response?.collector) setCollector(response.collector);
				const pushed = response?.collector?.applies ? response.collector.pushed : undefined;
				if (pushed && !pushed.ok) {
					toast.warning(m.INGEST_PIPELINE_SAVED_NOT_PUSHED.replace("{error}", pushed.error), { id: TOAST_ID });
				} else {
					toast.success(m.INGEST_PIPELINE_SAVED, { id: TOAST_ID });
				}
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	if (isLoading && !data) {
		return (
			<div className="w-full max-w-3xl animate-pulse">
				<div className="h-48 bg-stone-100 dark:bg-stone-900" />
			</div>
		);
	}

	const toggles: { key: keyof Omit<Policy, "extraRedactionPatterns">; label: string; help: string; disabled?: boolean }[] = [
		{ key: "mapVendorAttributes", label: m.INGEST_PIPELINE_MAP_LABEL, help: m.INGEST_PIPELINE_MAP_HELP },
		{ key: "redactSecrets", label: m.INGEST_PIPELINE_REDACT_LABEL, help: m.INGEST_PIPELINE_REDACT_HELP },
		{ key: "priceAtIngest", label: m.INGEST_PIPELINE_PRICE_LABEL, help: m.INGEST_PIPELINE_PRICE_HELP },
		{
			key: "overwriteSdkCost",
			label: m.INGEST_PIPELINE_OVERWRITE_LABEL,
			help: m.INGEST_PIPELINE_OVERWRITE_HELP,
			disabled: !policy.priceAtIngest,
		},
	];

	return (
		<Card className="w-full max-w-3xl">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Waypoints className="h-4 w-4" />
					{m.INGEST_PIPELINE_TITLE}
				</CardTitle>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.INGEST_PIPELINE_DESCRIPTION}</p>
			</CardHeader>
			<CardContent className="flex flex-col gap-6">
				<div className="flex flex-col gap-4">
					{toggles.map((toggle) => (
						<div key={toggle.key} className="flex items-start justify-between gap-4">
							<div className="flex flex-col gap-1">
								<Label htmlFor={`ingest-${toggle.key}`} className="text-sm font-medium">
									{toggle.label}
								</Label>
								<p className="text-xs text-stone-500 dark:text-stone-400">{toggle.help}</p>
							</div>
							<Switch
								id={`ingest-${toggle.key}`}
								checked={policy[toggle.key]}
								disabled={toggle.disabled}
								onCheckedChange={(checked) => update({ [toggle.key]: checked } as Partial<Policy>)}
							/>
						</div>
					))}
				</div>

				<div className="flex flex-col gap-3 border-t border-stone-200 pt-4 dark:border-stone-800">
					<div className="flex items-center justify-between gap-2">
						<div className="flex flex-col gap-1">
							<span className="text-sm font-medium">{m.INGEST_PIPELINE_PATTERNS_TITLE}</span>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.INGEST_PIPELINE_PATTERNS_HELP}</p>
						</div>
						<Button type="button" variant="outline" size="sm" onClick={addPattern} disabled={!policy.redactSecrets}>
							<Plus className="mr-1 h-3.5 w-3.5" />
							{m.INGEST_PIPELINE_ADD_PATTERN}
						</Button>
					</div>
					{policy.extraRedactionPatterns.length === 0 ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.INGEST_PIPELINE_PATTERNS_NONE}</p>
					) : (
						<div className="flex flex-col gap-2">
							{policy.extraRedactionPatterns.map((pattern, index) => (
								<div key={index} className="flex flex-col gap-2 sm:flex-row sm:items-center">
									<Input
										aria-label={m.INGEST_PIPELINE_PATTERN_NAME}
										placeholder={m.INGEST_PIPELINE_PATTERN_NAME}
										value={pattern.name}
										disabled={!policy.redactSecrets}
										onChange={(e) => updatePattern(index, { name: e.target.value })}
										className="sm:w-48"
									/>
									<Input
										aria-label={m.INGEST_PIPELINE_PATTERN_REGEX}
										placeholder={m.INGEST_PIPELINE_PATTERN_REGEX}
										value={pattern.regex}
										disabled={!policy.redactSecrets}
										onChange={(e) => updatePattern(index, { regex: e.target.value })}
										className="font-mono text-xs"
									/>
									<Button
										type="button"
										variant="ghost"
										size="icon"
										aria-label={m.INGEST_PIPELINE_REMOVE_PATTERN}
										onClick={() => removePattern(index)}
									>
										<Trash2 className="h-4 w-4" />
									</Button>
								</div>
							))}
						</div>
					)}
				</div>

				<div className="flex flex-col gap-2 border-t border-stone-200 pt-4 dark:border-stone-800">
					<span className="text-sm font-medium">{m.INGEST_PIPELINE_COLLECTORS_TITLE}</span>
					{!collector.applies ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.INGEST_PIPELINE_COLLECTORS_NOT_BUNDLED}</p>
					) : !collector.reachable ? (
						<p className="text-xs text-amber-700 dark:text-amber-300">{m.INGEST_PIPELINE_COLLECTORS_UNREACHABLE}</p>
					) : collector.agents.length === 0 ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.INGEST_PIPELINE_COLLECTORS_NONE}</p>
					) : (
						<ul className="flex flex-col gap-1">
							{collector.agents.map((agent) => (
								<li key={agent.id} className="flex flex-wrap items-center gap-2 text-xs">
									<code className="text-stone-600 dark:text-stone-300">{agent.id.slice(0, 8)}</code>
									<Badge variant="outline" className={statusTone(agent)}>
										{agent.status === "applied" && agent.current
											? m.INGEST_PIPELINE_STATUS_APPLIED
											: agent.status === "failed"
												? m.INGEST_PIPELINE_STATUS_FAILED
												: m.INGEST_PIPELINE_STATUS_PENDING}
									</Badge>
									{agent.instanceOverride ? (
										<span className="text-stone-500 dark:text-stone-400">{m.INGEST_PIPELINE_STATUS_OVERRIDE}</span>
									) : null}
									{agent.error ? <span className="text-red-700 dark:text-red-300">{agent.error}</span> : null}
								</li>
							))}
						</ul>
					)}
				</div>

				<div className="flex justify-end">
					<Button type="button" onClick={handleSave} disabled={isSaving}>
						{isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
						{m.SAVE}
					</Button>
				</div>
			</CardContent>
		</Card>
	);
}
