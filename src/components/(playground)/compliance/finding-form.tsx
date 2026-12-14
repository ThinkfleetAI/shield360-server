"use client";

/**
 * SHIELD: Compliance → Findings — the badges and the dialog that raises a
 * finding, from the Findings page or from a suggestion on the Controls page
 * (pre-filled). The server checks the permission and every field again.
 */

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import {
	FINDING_LIMITS,
	FINDING_SEVERITIES,
	FINDING_SOURCES,
	SERVER_ONLY_SOURCES,
	SUGGESTED_SOURCES,
	type FindingSeverity,
	type FindingSource,
	type FindingStatus,
	type FindingSuggestion,
	type FindingView,
} from "@/lib/platform/governance/findings/types";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";

const SEVERITY_TONE: Record<FindingSeverity, string> = {
	low: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
	medium: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	high: "bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300",
	critical: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
};

const STATUS_TONE: Partial<Record<FindingStatus, string>> = {
	open: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	action_done: "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300",
	effectiveness_verified: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
	closed: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
	accepted: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
};
const STATUS_DEFAULT = "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300";

const BADGE = "inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium";

export function SeverityBadge({ severity }: { severity: FindingSeverity }) {
	const m = getMessage();
	return <span className={`${BADGE} ${SEVERITY_TONE[severity] || SEVERITY_TONE.low}`}>{m.FINDING_SEVERITY_LABELS[severity] || severity}</span>;
}

export function FindingStatusBadge({ status }: { status: FindingStatus }) {
	const m = getMessage();
	return <span className={`${BADGE} ${STATUS_TONE[status] || STATUS_DEFAULT}`}>{m.FINDING_STATUS_LABELS[status] || status}</span>;
}

export function FormField({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-1">
			<Label htmlFor={id} className="text-xs text-stone-700 dark:text-stone-300">
				{label}
			</Label>
			{children}
			{hint ? <p className="text-xs text-stone-500 dark:text-stone-400">{hint}</p> : null}
		</div>
	);
}

/** Today plus `days`, as yyyy-mm-dd (UTC), for a date input. */
export const dayFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/** Control ids typed as "A.6.2.7, A.7.5". */
export const parseControlList = (value: string) =>
	Array.from(new Set(value.split(/[\s,;]+/).map((v) => v.trim()).filter(Boolean)));

type Form = {
	title: string;
	description: string;
	severity: FindingSeverity;
	owner: string;
	dueDate: string;
	source: FindingSource;
	framework: string;
	controls: string;
	riskId: string;
};

export type RaisePrefill = FindingSuggestion["prefill"] & { controlTitle?: string };

const NONE = "__none__";

function formOf(prefill: RaisePrefill | null, framework: string): Form {
	return {
		title: prefill?.title ?? "",
		description: prefill?.description ?? "",
		severity: prefill?.severity ?? "medium",
		owner: "",
		dueDate: prefill?.dueDate ?? dayFromNow(30),
		source: prefill?.source ?? "manual",
		framework: prefill?.framework ?? framework,
		controls: (prefill?.controlIds ?? []).join(", "),
		riskId: "",
	};
}

export function RaiseFindingDialog({
	open,
	prefill,
	frameworks,
	defaultFramework,
	onClose,
	onRaised,
}: {
	open: boolean;
	prefill: RaisePrefill | null;
	/** Framework ids and names the controls can come from. */
	frameworks: { id: string; name: string }[];
	defaultFramework: string;
	onClose: () => void;
	onRaised: (finding: FindingView) => void;
}) {
	const m = getMessage();
	const [form, setForm] = useState<Form>(() => formOf(prefill, defaultFramework));
	const [err, setErr] = useState("");
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<{ finding: FindingView }>();
	// The risk register, to link a risk. Hidden when it cannot be read.
	const risksFetch = useFetchWrapper<{ risks: { id: string; title: string }[] }>();

	useEffect(() => {
		if (!open) return;
		setForm(formOf(prefill, defaultFramework));
		setErr("");
		risksFetch.fireRequest({ requestType: "GET", url: "/api/governance/risks", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open, prefill, defaultFramework]);

	const risks = useMemo(() => ((risksFetch.data as { risks?: { id: string; title: string }[] } | null)?.risks ?? []).slice(0, 500), [risksFetch.data]);
	const suggested = !!prefill && (SUGGESTED_SOURCES as readonly string[]).includes(prefill.source);
	const controlIds = parseControlList(form.controls);
	const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
	const problem = !form.title.trim()
		? m.FINDING_TITLE_REQUIRED
		: !form.dueDate
			? m.FINDING_INVALID_DUE_DATE(FINDING_LIMITS.dueMaxDays)
			: controlIds.length > FINDING_LIMITS.controls
				? m.FINDING_INVALID_CONTROLS(FINDING_LIMITS.controls)
				: "";

	const submit = () => {
		setErr("");
		save({
			requestType: "POST",
			url: "/api/governance/findings",
			responseDataKey: "data",
			body: JSON.stringify({
				source: form.source,
				title: form.title.trim(),
				description: form.description.trim(),
				severity: form.severity,
				owner: form.owner.trim(),
				dueDate: form.dueDate,
				framework: controlIds.length ? form.framework : undefined,
				controlIds,
				riskId: form.riskId || null,
				suggestionKey: prefill?.suggestionKey,
			}),
			successCb: (data?: { finding?: FindingView }) => {
				toast.success(m.FINDING_RAISED, { id: "finding-raise" });
				if (data?.finding) onRaised(data.finding);
			},
			failureCb: (message?: string) => {
				setErr(message || m.FINDING_SAVE_FAILED);
				toast.error(message || m.FINDING_SAVE_FAILED, { id: "finding-raise" });
			},
		});
	};

	if (!open) return null;
	// SHIELD: security cases — a case escalated to a finding is raised by the server, never from this form.
	const sources = suggested ? [form.source] : FINDING_SOURCES.filter((s) => !(SUGGESTED_SOURCES as readonly string[]).includes(s) && !(SERVER_ONLY_SOURCES as readonly string[]).includes(s));

	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{suggested ? m.FINDING_RAISE_FROM_SUGGESTION : m.FINDING_RAISE_TITLE}</DialogTitle>
					<DialogDescription>{m.FINDING_RAISE_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					<p className="rounded-sm border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
						{m.FINDING_TEXT_GUIDANCE}
					</p>
					<FormField id="finding-title" label={m.FINDING_FIELD_TITLE}>
						<Input id="finding-title" className="h-8 text-sm" value={form.title} onChange={(e) => set("title", e.target.value)} maxLength={FINDING_LIMITS.title} disabled={saving} />
					</FormField>
					<FormField id="finding-description" label={m.FINDING_FIELD_DESCRIPTION}>
						<Textarea
							id="finding-description"
							className="text-sm"
							rows={3}
							value={form.description}
							onChange={(e) => set("description", e.target.value)}
							maxLength={FINDING_LIMITS.description}
							disabled={saving}
						/>
					</FormField>
					<div className="grid gap-3 sm:grid-cols-3">
						<FormField id="finding-source" label={m.FINDING_FIELD_SOURCE}>
							<Select value={form.source} onValueChange={(v) => set("source", v as FindingSource)} disabled={saving || suggested}>
								<SelectTrigger id="finding-source" className="h-8 text-xs">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{sources.map((s) => (
										<SelectItem key={s} value={s}>
											{m.FINDING_SOURCE_LABELS[s]}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</FormField>
						<FormField id="finding-severity" label={m.FINDING_FIELD_SEVERITY}>
							<Select value={form.severity} onValueChange={(v) => set("severity", v as FindingSeverity)} disabled={saving}>
								<SelectTrigger id="finding-severity" className="h-8 text-xs">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{FINDING_SEVERITIES.map((s) => (
										<SelectItem key={s} value={s}>
											{m.FINDING_SEVERITY_LABELS[s]}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</FormField>
						<FormField id="finding-due" label={m.FINDING_FIELD_DUE}>
							<Input id="finding-due" type="date" className="h-8 text-sm" value={form.dueDate} min={dayFromNow(0)} onChange={(e) => set("dueDate", e.target.value)} disabled={saving} />
						</FormField>
					</div>
					<FormField id="finding-owner" label={m.FINDING_FIELD_OWNER} hint={m.FINDING_FIELD_OWNER_HINT}>
						<Input id="finding-owner" className="h-8 text-sm" value={form.owner} onChange={(e) => set("owner", e.target.value)} maxLength={FINDING_LIMITS.owner} disabled={saving} />
					</FormField>
					<div className="grid gap-3 sm:grid-cols-3">
						<FormField id="finding-framework" label={m.FINDING_FIELD_FRAMEWORK}>
							<Select value={form.framework} onValueChange={(v) => set("framework", v)} disabled={saving || suggested}>
								<SelectTrigger id="finding-framework" className="h-8 text-xs">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{frameworks.map((f) => (
										<SelectItem key={f.id} value={f.id}>
											{f.name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</FormField>
						<div className="sm:col-span-2">
							<FormField id="finding-controls" label={m.FINDING_FIELD_CONTROLS} hint={m.FINDING_FIELD_CONTROLS_HINT}>
								<Input id="finding-controls" className="h-8 font-mono text-sm" value={form.controls} onChange={(e) => set("controls", e.target.value)} disabled={saving || suggested} />
							</FormField>
						</div>
					</div>
					{risks.length ? (
						<FormField id="finding-risk" label={m.FINDING_FIELD_RISK}>
							<Select value={form.riskId || NONE} onValueChange={(v) => set("riskId", v === NONE ? "" : v)} disabled={saving}>
								<SelectTrigger id="finding-risk" className="h-8 text-xs">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value={NONE}>{m.FINDING_NO_RISK}</SelectItem>
									{risks.map((r) => (
										<SelectItem key={r.id} value={r.id}>
											{r.title}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</FormField>
					) : null}
					{problem || err ? (
						<p role="alert" className="text-xs text-red-700 dark:text-red-400">
							{err || problem}
						</p>
					) : null}
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" size="sm" onClick={onClose}>
						{m.FINDING_CANCEL}
					</Button>
					<DemoReadOnly>
						<Button type="button" size="sm" disabled={!!problem || saving} onClick={submit}>
							{saving ? m.FINDING_SAVING : m.FINDING_RAISE}
						</Button>
					</DemoReadOnly>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
