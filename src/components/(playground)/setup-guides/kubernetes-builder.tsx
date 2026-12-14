"use client";

/**
 * SHIELD: one-command Kubernetes install — what to collect and which
 * namespaces to trace, turned into the exact commands for the published
 * chart (lib/platform/connect/kubernetes-install.ts). Nothing here holds a
 * key: the commands read it from SHIELD360_API_KEY.
 */

import { useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import CodeBlock from "@/components/common/code-block";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import {
	DEFAULT_KUBERNETES_INSTALL,
	KUBERNETES_LANGUAGES,
	agentsWanted,
	kubernetesInstallSnippets,
	kubernetesName,
	type KubernetesInstall,
	type KubernetesLanguage,
} from "@/lib/platform/connect/kubernetes-install";
import { cn } from "@/lib/utils";

const HINT = "text-xs text-stone-500 dark:text-stone-400";
type Toggle = "logs" | "metrics" | "cost" | "runtimeSecurity";

export default function KubernetesBuilder({ url, environment }: { url: string; environment: string }) {
	const m = getMessage();
	const [k, setK] = useState<KubernetesInstall>(DEFAULT_KUBERNETES_INSTALL);
	const snippets = useMemo(() => kubernetesInstallSnippets({ url, environment }, k), [url, environment, k]);
	const nothing = !agentsWanted(k) && !k.instrument.some((i) => kubernetesName(i.namespace) && i.languages.length);

	const toggles: { key: Toggle; label: string; hint: string }[] = [
		{ key: "logs", label: m.K8S_BUILDER_LOGS, hint: m.K8S_BUILDER_LOGS_HINT },
		{ key: "metrics", label: m.K8S_BUILDER_METRICS, hint: m.K8S_BUILDER_METRICS_HINT },
		{ key: "cost", label: m.K8S_BUILDER_COST, hint: m.K8S_BUILDER_COST_HINT },
		{ key: "runtimeSecurity", label: m.K8S_BUILDER_SECURITY, hint: m.K8S_BUILDER_SECURITY_HINT },
	];
	const setRow = (index: number, patch: Partial<KubernetesInstall["instrument"][number]>) =>
		setK({ ...k, instrument: k.instrument.map((row, i) => (i === index ? { ...row, ...patch } : row)) });
	const toggleLanguage = (index: number, language: KubernetesLanguage) => {
		const current = k.instrument[index].languages;
		setRow(index, { languages: current.includes(language) ? current.filter((l) => l !== language) : [...current, language] });
	};

	return (
		<div className="flex flex-col gap-4" data-testid="kubernetes-builder">
			<label className="flex max-w-sm flex-col gap-1 text-xs font-medium text-stone-700 dark:text-stone-300">
				{m.K8S_BUILDER_CLUSTER}
				<Input className="h-8 text-sm" maxLength={63} placeholder="production-us-east" value={k.clusterName} onChange={(e) => setK({ ...k, clusterName: e.target.value })} />
				<span className={HINT}>{m.K8S_BUILDER_CLUSTER_HINT}</span>
			</label>

			<fieldset className="flex flex-col gap-2">
				<legend className="mb-1 text-xs font-medium text-stone-700 dark:text-stone-300">{m.K8S_BUILDER_COLLECT}</legend>
				<div className="grid gap-3 sm:grid-cols-2">
					{toggles.map((t) => (
						<div key={t.key} className="flex items-start justify-between gap-3 rounded-md border border-stone-200 p-2.5 dark:border-stone-800">
							<div>
								<label htmlFor={`k8s-${t.key}`} className="text-sm font-medium text-stone-900 dark:text-stone-100">
									{t.label}
								</label>
								<p className={HINT}>{t.hint}</p>
							</div>
							<Switch id={`k8s-${t.key}`} checked={k[t.key]} onCheckedChange={(v) => setK({ ...k, [t.key]: v })} aria-label={t.label} />
						</div>
					))}
				</div>
				<p className={HINT}>{m.K8S_BUILDER_AGENTS_NOTE}</p>
			</fieldset>

			<fieldset className="flex flex-col gap-2">
				<legend className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.K8S_BUILDER_INSTRUMENT}</legend>
				<p className={HINT}>{m.K8S_BUILDER_INSTRUMENT_HINT}</p>
				{k.instrument.map((row, index) => {
					const invalid = row.namespace.trim() !== "" && !kubernetesName(row.namespace);
					return (
						<div key={index} className="flex flex-wrap items-center gap-2">
							<Input
								aria-label={m.K8S_BUILDER_NAMESPACE}
								aria-invalid={invalid}
								className={cn("h-8 w-48 text-sm", invalid && "border-red-400")}
								placeholder="orders"
								maxLength={63}
								value={row.namespace}
								onChange={(e) => setRow(index, { namespace: e.target.value })}
							/>
							<div className="flex flex-wrap gap-1.5" role="group" aria-label={m.K8S_BUILDER_LANGUAGE}>
								{KUBERNETES_LANGUAGES.map((language) => (
									<button
										key={language}
										type="button"
										aria-pressed={row.languages.includes(language)}
										onClick={() => toggleLanguage(index, language)}
										className={cn(
											"rounded-md border px-2 py-1 text-xs",
											row.languages.includes(language)
												? "border-primary bg-primary/10 text-primary"
												: "border-stone-200 text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
										)}
									>
										{m.K8S_BUILDER_LANGUAGES[language]}
									</button>
								))}
							</div>
							<Button size="sm" variant="ghost" aria-label={m.K8S_BUILDER_REMOVE_NAMESPACE(row.namespace)} onClick={() => setK({ ...k, instrument: k.instrument.filter((_, i) => i !== index) })}>
								<X className="h-3.5 w-3.5" />
							</Button>
							{invalid ? <p className="w-full text-xs text-red-600 dark:text-red-400">{m.K8S_BUILDER_NAMESPACE_INVALID}</p> : null}
						</div>
					);
				})}
				<div>
					<Button size="sm" variant="outline" onClick={() => setK({ ...k, instrument: [...k.instrument, { namespace: "", languages: ["nodejs"] }] })}>
						<Plus className="mr-1 h-3.5 w-3.5" />
						{m.K8S_BUILDER_ADD_NAMESPACE}
					</Button>
				</div>
			</fieldset>

			{nothing ? (
				<p className={HINT}>{m.K8S_BUILDER_NOTHING}</p>
			) : (
				<div className="flex flex-col gap-3">
					{snippets.map((snippet) => (
						<div key={snippet.id} className="flex flex-col gap-1">
							<p className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.SETUP_GUIDES_SNIPPETS[snippet.id]}</p>
							<CodeBlock className="text-xs" code={snippet.code} language={snippet.language} />
						</div>
					))}
				</div>
			)}
		</div>
	);
}
