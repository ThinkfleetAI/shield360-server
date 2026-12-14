"use client";

/**
 * SHIELD: resource merging — the "Sources" line of a host's, node's or pod's
 * detail: which sources reported it (SDK, collector, Kubernetes, eBPF, Edge,
 * browser, device collector), the other names it was reported under (each
 * opens its own view), and its merged attributes with every conflicting
 * value shown beside the sources that sent it.
 */

import { Loader2 } from "lucide-react";
import getMessage from "@/constants/messages";
import { useAlertsData } from "@/components/(playground)/alerts/parts";
import type { DetailTarget } from "@/lib/infrastructure/shared";
import type { Resource, ResourceSource } from "@/lib/resources/identity";
import type { ResourceView } from "@/lib/resources/shared";

const CHIP = "inline-flex items-center rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] font-medium text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200";

export function SourceChips({ sources }: { sources: readonly ResourceSource[] }) {
	const m = getMessage();
	return (
		<span className="inline-flex flex-wrap gap-1">
			{sources.map((s) => (
				<span key={s} className={CHIP}>
					{m.RESOURCE_SOURCE_LABELS[s] || s}
				</span>
			))}
		</span>
	);
}

/**
 * The other views of the same resource: its other names, and — for a
 * machine that is also a Kubernetes node — its node or host view under the
 * same name. Pods have one view.
 */
export function aliasesOf(resource: Resource, target: DetailTarget): DetailTarget[] {
	if (target.kind === "pod") return [];
	const valuesOf = (key: string) => new Set(resource.attributes.find((a) => a.key === key)?.values.map((v) => v.value) || []);
	const nodes = valuesOf("k8s.node.name");
	const hosts = valuesOf("host.name");
	const out: DetailTarget[] = [];
	const add = (t: DetailTarget) => {
		if (t.kind === target.kind && t.name.toLowerCase() === target.name.toLowerCase()) return;
		if (!out.some((x) => x.kind === t.kind && x.name === t.name)) out.push(t);
	};
	for (const name of resource.names) {
		if (hosts.has(name)) add({ kind: "host", name });
		if (nodes.has(name)) add({ kind: "node", name });
	}
	return out;
}

export default function ResourceSources({ target, onOpen }: { target: DetailTarget; onOpen: (t: DetailTarget) => void }) {
	const m = getMessage();
	const qs = new URLSearchParams({ kind: target.kind, name: target.name });
	if (target.namespace) qs.set("namespace", target.namespace);
	const [load, reload] = useAlertsData<ResourceView>(`/api/telemetry/infrastructure/resource?${qs.toString()}`);

	if (load.state === "loading") {
		return (
			<p className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
				<Loader2 className="h-3 w-3 animate-spin" aria-hidden />
				{m.RESOURCE_SOURCES_LOADING}
			</p>
		);
	}
	// Presentation only: a caller who may not read telemetry sees the tabs say so.
	if (load.state === "forbidden") return null;
	if (load.state === "error") {
		return (
			<p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-red-700 dark:text-red-300">
				{m.RESOURCE_SOURCES_FAILED}
				<button type="button" className="underline underline-offset-2" onClick={reload}>
					{m.RESOURCE_SOURCES_RETRY}
				</button>
			</p>
		);
	}
	const view = load.data;
	const r = view.resource;
	if (!r) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.RESOURCE_SOURCES_EMPTY}</p>;
	const aliases = aliasesOf(r, target);
	const conflicts = r.attributes.filter((a) => a.conflict).length;

	return (
		<section className="space-y-2 rounded-lg border border-stone-200 p-3 text-xs dark:border-stone-800" aria-label={m.RESOURCE_SOURCES_LABEL}>
			<div className="flex flex-wrap items-center gap-2">
				<span className="font-medium text-stone-700 dark:text-stone-200">{m.RESOURCE_SOURCES_LABEL}</span>
				<SourceChips sources={r.sources} />
			</div>
			{aliases.length ? (
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-stone-500 dark:text-stone-400">{m.RESOURCE_ALSO_REPORTED_AS}</span>
					{aliases.map((t) => (
						<button key={`${t.kind}:${t.name}`} type="button" className="break-all text-left text-primary hover:underline" onClick={() => onOpen(t)}>
							{`${t.name} (${m.INFRA_DETAIL_KIND_LABELS[t.kind]})`}
						</button>
					))}
				</div>
			) : null}
			{r.services.length ? (
				<p className="text-stone-600 dark:text-stone-300">
					<span className="text-stone-500 dark:text-stone-400">{`${m.RESOURCE_SERVICES_LABEL}: `}</span>
					{r.services.join(", ")}
				</p>
			) : null}
			{r.matchedByName ? <p className="text-stone-500 dark:text-stone-400">{m.RESOURCE_MATCHED_BY_NAME}</p> : null}
			{r.ambiguous ? <p className="text-amber-700 dark:text-amber-300">{m.RESOURCE_AMBIGUOUS}</p> : null}
			{view.others.length ? <p className="text-amber-700 dark:text-amber-300">{m.RESOURCE_OTHERS(view.others.length)}</p> : null}
			{view.partial?.length ? <p className="text-stone-500 dark:text-stone-400">{m.RESOURCE_PARTIAL(view.partial.map((t) => m.RESOURCE_TABLE_LABELS[t] || t).join(", "))}</p> : null}
			{r.attributes.length ? (
				<details className="group" open={conflicts > 0}>
					<summary className="cursor-pointer text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100">{m.RESOURCE_ATTRIBUTES_SUMMARY(r.attributes.length, conflicts)}</summary>
					<div className="mt-2 overflow-x-auto">
						<table className="w-full text-left">
							<thead className="text-stone-500">
								<tr>
									<th className="px-2 py-1 font-medium">{m.RESOURCE_ATTRIBUTE_COL_KEY}</th>
									<th className="px-2 py-1 font-medium">{m.RESOURCE_ATTRIBUTE_COL_VALUES}</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
								{r.attributes.map((a) => (
									<tr key={a.key} className={a.conflict ? "bg-amber-50/60 dark:bg-amber-950/20" : undefined}>
										<td className="whitespace-nowrap px-2 py-1 align-top font-mono text-stone-600 dark:text-stone-300">
											{a.key}
											{a.conflict ? <span className="ml-2 font-sans text-amber-700 dark:text-amber-300">{m.RESOURCE_ATTRIBUTE_CONFLICT}</span> : null}
										</td>
										<td className="px-2 py-1 align-top">
											<ul className="space-y-1">
												{a.values.map((v) => (
													<li key={v.value} className="flex flex-wrap items-center gap-2">
														<span className="break-all font-mono text-stone-800 dark:text-stone-100">{v.value}</span>
														{a.conflict ? <SourceChips sources={v.sources} /> : null}
													</li>
												))}
											</ul>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
					<p className="mt-2 text-stone-500 dark:text-stone-400">{m.RESOURCE_SOURCES_WINDOW}</p>
				</details>
			) : null}
		</section>
	);
}
