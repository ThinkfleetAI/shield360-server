"use client";

// SHIELD: transports — putting a new transport together. Pick the source and
// target environments; the changes not yet transported between them are
// listed (each prompt the source serves at another version, the approved
// model list, the policy overrides); tick the ones to carry, give it a title,
// and save it as a draft or submit it for approval. The server reads both
// environments again when it saves: what is listed here is only the choice.

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import { ArtifactTypeBadge, StepError, type EnvironmentOption } from "@/components/(playground)/compliance/transports/parts";
import getMessage from "@/constants/messages";
import type { PendingChange, PendingChanges } from "@/lib/platform/governance/transports/compare";
import { TRANSPORT_LIMITS } from "@/lib/platform/governance/transports/types";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const SELECT = "h-9 rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100";

const keyOf = (c: Pick<PendingChange, "artifactType" | "artifactKey">) => `${c.artifactType}:${c.artifactKey}`;

/** The default pair: the current environment as the target when something comes before it, else the next one up. */
function defaults(environments: EnvironmentOption[], current: string): [string, string] {
	const i = Math.max(0, environments.findIndex((e) => e.databaseConfigId === current));
	if (i > 0) return [environments[i - 1].databaseConfigId, environments[i].databaseConfigId];
	return [environments[0]?.databaseConfigId ?? "", environments[1]?.databaseConfigId ?? ""];
}

export default function TransportCreate({
	environments,
	currentDatabaseConfigId,
	onCancel,
	onCreated,
}: {
	environments: EnvironmentOption[];
	currentDatabaseConfigId: string;
	onCancel: () => void;
	onCreated: (id: string) => void;
}) {
	const m = getMessage();
	const [initialSource, initialTarget] = useMemo(() => defaults(environments, currentDatabaseConfigId), [environments, currentDatabaseConfigId]);
	const [source, setSource] = useState(initialSource);
	const [target, setTarget] = useState(initialTarget);
	const [picked, setPicked] = useState<Set<string>>(new Set());
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [err, setErr] = useState("");
	const changes = useFetchWrapper<PendingChanges>();
	const save = useFetchWrapper<{ transport: { id: string } }>();

	useEffect(() => {
		setPicked(new Set());
		if (!source || !target || source === target) return;
		changes.fireRequest({
			requestType: "GET",
			url: `/api/governance/transports/changes?source=${encodeURIComponent(source)}&target=${encodeURIComponent(target)}`,
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [source, target]);

	const envName = (id: string) => environments.find((e) => e.databaseConfigId === id)?.environment || "";
	const pending = (changes.data as PendingChanges | null)?.changes ?? [];
	const toggle = (key: string) =>
		setPicked((prev) => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else if (next.size < TRANSPORT_LIMITS.items) next.add(key);
			return next;
		});

	const submit = (submitNow: boolean) => {
		setErr("");
		const items = pending.filter((c) => picked.has(keyOf(c))).map((c) => ({ artifactType: c.artifactType, artifactKey: c.artifactKey }));
		save.fireRequest({
			requestType: "POST",
			url: "/api/governance/transports",
			responseDataKey: "data",
			body: JSON.stringify({ title: title.trim(), description: description.trim(), sourceDatabaseConfigId: source, targetDatabaseConfigId: target, items, submit: submitNow }),
			successCb: (data: { transport?: { id?: string } }) => {
				toast.success(submitNow ? m.TRANSPORT_UI_SUBMITTED : m.TRANSPORT_UI_SAVED_DRAFT, { id: "transport-create" });
				if (data?.transport?.id) onCreated(data.transport.id);
			},
			failureCb: (message?: string) => {
				setErr(message || m.TRANSPORT_UI_SAVE_FAILED);
				toast.error(message || m.TRANSPORT_UI_SAVE_FAILED, { id: "transport-create" });
			},
		});
	};

	const describe = (c: PendingChange) => {
		if (c.artifactType === "prompt") {
			if (c.kind === "pin") return m.TRANSPORT_UI_CHANGE_PIN(c.sourceVersion);
			return c.targetVersion ? m.TRANSPORT_UI_CHANGE_VERSION(c.targetVersion, c.sourceVersion) : m.TRANSPORT_UI_CHANGE_NEW(c.sourceVersion);
		}
		return m.TRANSPORT_UI_CHANGE_SETTINGS;
	};
	const label = (c: PendingChange) =>
		c.artifactType === "prompt" ? c.artifactKey : c.artifactType === "approved_models" ? m.TRANSPORT_ARTIFACT_APPROVED_MODELS : m.TRANSPORT_ARTIFACT_ENFORCEMENT;

	const ready = !!title.trim() && picked.size > 0 && source !== target && !save.isLoading;

	return (
		<Panel title={m.TRANSPORT_UI_NEW_TITLE}>
			<div className="flex flex-col gap-4" data-testid="transport-create">
				<div className="flex flex-wrap items-end gap-3">
					<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.TRANSPORT_UI_SOURCE}
						<select className={SELECT} value={source} onChange={(e) => setSource(e.target.value)} aria-label={m.TRANSPORT_UI_SOURCE}>
							{environments.map((e) => (
								<option key={e.databaseConfigId} value={e.databaseConfigId}>
									{e.environment}
								</option>
							))}
						</select>
					</label>
					<ArrowRight className="mb-2.5 h-4 w-4 text-stone-400" aria-hidden />
					<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.TRANSPORT_UI_TARGET}
						<select className={SELECT} value={target} onChange={(e) => setTarget(e.target.value)} aria-label={m.TRANSPORT_UI_TARGET}>
							{environments.map((e) => (
								<option key={e.databaseConfigId} value={e.databaseConfigId}>
									{e.environment}
								</option>
							))}
						</select>
					</label>
				</div>
				{source === target ? <p className="text-xs text-red-700 dark:text-red-400">{m.TRANSPORT_SAME_ENVIRONMENT}</p> : null}

				<div className="flex flex-col gap-2">
					<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.TRANSPORT_UI_PENDING(envName(source), envName(target))}</h3>
					{source === target ? null : changes.isLoading && !changes.data ? (
						<IntermediateState type="loading" />
					) : changes.error && !changes.data ? (
						<p className="text-xs text-red-700 dark:text-red-400">{typeof changes.error === "string" ? changes.error : m.TRANSPORT_UI_LOAD_FAILED}</p>
					) : !pending.length ? (
						<p className="text-xs text-stone-500 dark:text-stone-400" data-testid="transport-create-none">
							{m.TRANSPORT_UI_NO_PENDING}
						</p>
					) : (
						<ul className="flex flex-col divide-y divide-stone-200 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800" data-testid="transport-create-changes">
							{pending.map((c) => (
								<li key={keyOf(c)}>
									<label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm">
										<input type="checkbox" checked={picked.has(keyOf(c))} onChange={() => toggle(keyOf(c))} className="h-4 w-4" />
										<ArtifactTypeBadge type={c.artifactType} />
										<span className="min-w-0 flex-1 truncate font-medium text-stone-900 dark:text-stone-100">{label(c)}</span>
										<span className="text-xs text-stone-500 dark:text-stone-400">{describe(c)}</span>
									</label>
								</li>
							))}
						</ul>
					)}
					{(changes.data as PendingChanges | null)?.promptsUnavailable ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.TRANSPORT_UI_PROMPTS_UNAVAILABLE}</p> : null}
				</div>

				<div className="flex flex-col gap-1">
					<label htmlFor="transport-title" className="text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.TRANSPORT_UI_FIELD_TITLE}
					</label>
					<Input id="transport-title" value={title} maxLength={TRANSPORT_LIMITS.title} onChange={(e) => setTitle(e.target.value)} />
				</div>
				<div className="flex flex-col gap-1">
					<label htmlFor="transport-description" className="text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.TRANSPORT_UI_FIELD_DESCRIPTION}
					</label>
					<Textarea id="transport-description" rows={3} className="text-sm" value={description} maxLength={TRANSPORT_LIMITS.description} onChange={(e) => setDescription(e.target.value)} />
				</div>
				<StepError err={err} />
				<div className="flex flex-wrap gap-2">
					<DemoReadOnly>
						<Button size="sm" disabled={!ready} onClick={() => submit(true)}>
							{m.TRANSPORT_UI_SUBMIT_FOR_APPROVAL}
						</Button>
					</DemoReadOnly>
					<DemoReadOnly>
						<Button size="sm" variant="outline" disabled={!ready} onClick={() => submit(false)}>
							{m.TRANSPORT_UI_SAVE_DRAFT}
						</Button>
					</DemoReadOnly>
					<Button size="sm" variant="ghost" onClick={onCancel}>
						{m.TRANSPORT_UI_CANCEL}
					</Button>
				</div>
			</div>
		</Panel>
	);
}
