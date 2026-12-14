"use client";

/**
 * SHIELD: AI Defense — what people miss (Security → Detections → Missed
 * threats). The last hourly scan's findings for the current environment, each
 * as a plain sentence with its evidence and one next action, what could not
 * be checked and why, and the detectors' thresholds for this environment.
 * The routes authorize; this only shows and edits.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { DEFAULT_THRESHOLDS, THRESHOLD_BOUNDS, parseThresholdsInput, type MissedThresholds } from "@/lib/security/missed-threats/settings";
import { DETECTORS, type DetectorId, type MissedFinding, type MissedSeverity, type MissedThreatsView } from "@/lib/security/missed-threats/types";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const TONE: Record<MissedSeverity, string> = {
	critical: "border-red-300 text-red-700 dark:border-red-800 dark:text-red-400",
	warning: "border-amber-300 text-amber-700 dark:border-amber-800 dark:text-amber-400",
	info: "border-stone-300 text-stone-600 dark:border-stone-700 dark:text-stone-400",
};

type SettingsView = { thresholds: MissedThresholds; canManage: boolean; updatedAt: string | null };
/** Thresholds as edited: text until saved. Bytes are shown in MB. */
type Draft = Record<DetectorId, Record<string, string>>;
const MB = 1024 * 1024;

const toDraft = (t: MissedThresholds): Draft =>
	Object.fromEntries(DETECTORS.map((d) => [d, Object.fromEntries(Object.entries(t[d] as Record<string, number>).map(([k, v]) => [k, String(k === "minBytes" ? Math.round(v / MB) : v)]))])) as Draft;
const fromDraft = (d: Draft) => ({
	thresholds: Object.fromEntries(DETECTORS.map((det) => [det, Object.fromEntries(Object.entries(d[det]).map(([k, v]) => [k, k === "minBytes" ? Number(v) * MB : Number(v)]))])),
});

function FindingCard({ f }: { f: MissedFinding }) {
	const m = getMessage();
	return (
		<li className="space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
			<div className="flex flex-wrap items-center gap-2">
				<Badge variant="outline" className={TONE[f.severity]}>
					{m.MT_SEVERITY[f.severity]}
				</Badge>
				<span className={MUTED}>{m.MISSED_DETECTOR_LABELS[f.detector]}</span>
			</div>
			<p className="text-sm font-medium">{f.headline}</p>
			<p className="text-sm text-stone-600 dark:text-stone-300">{f.why}</p>
			{f.evidence.length ? (
				<dl className="flex flex-wrap gap-x-6 gap-y-1" aria-label={m.MT_EVIDENCE}>
					{f.evidence.map((e) => (
						<div key={e.label} className="flex gap-1.5 text-xs">
							<dt className="text-stone-500 dark:text-stone-400">{e.label}</dt>
							<dd className="font-medium tabular-nums">{e.value.toLocaleString()}</dd>
						</div>
					))}
				</dl>
			) : null}
			<div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-2 dark:border-stone-900">
				<p className="text-sm">
					<span className="font-medium">{m.MISSED_NEXT_STEP}: </span>
					{f.nextStep}
				</p>
				<Button asChild size="sm" variant="outline">
					<Link href={f.evidenceHref}>
						{m.MT_OPEN_EVIDENCE}
						<ArrowRight className="ml-1.5 size-3.5" />
					</Link>
				</Button>
			</div>
		</li>
	);
}

function Thresholds({ reloadKey }: { reloadKey: string }) {
	const m = getMessage();
	const [draft, setDraft] = useState<Draft | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const { data, error, isLoading, fireRequest } = useFetchWrapper<SettingsView>();
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<SettingsView>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: "/api/security/missed-threats/settings" }), [fireRequest]);
	useEffect(() => {
		load();
	}, [load, reloadKey]);
	useEffect(() => {
		if (data) setDraft(toDraft(data.thresholds));
	}, [data]);

	if (isLoading && !data) return <div className="h-16 animate-pulse bg-stone-100 dark:bg-stone-900" />;
	if (error && !data) return <p className="text-sm text-red-600 dark:text-red-400">{m.MT_SETTINGS_LOAD_FAILED}</p>;
	if (!data || !draft) return null;
	const disabled = !data.canManage || saving;

	const onSave = () => {
		const body = fromDraft(draft);
		const parsed = parseThresholdsInput(body);
		if (!parsed.ok) {
			setProblem(m.MT_INVALID(parsed.field));
			return;
		}
		setProblem(null);
		save({
			requestType: "PUT",
			url: "/api/security/missed-threats/settings",
			body: JSON.stringify(body),
			successCb: (res?: SettingsView) => {
				if (res) setDraft(toDraft(res.thresholds));
				toast.success(m.MT_SAVED);
			},
			failureCb: (err?: string) => setProblem(err || m.OPERATION_FAILED),
		});
	};

	return (
		<div className="space-y-4">
			<p className={MUTED}>{data.canManage ? m.MT_SETTINGS_HINT : m.MT_SETTINGS_READ_ONLY}</p>
			{DETECTORS.map((d) => (
				<fieldset key={d} className="space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" aria-label={m.MISSED_DETECTOR_LABELS[d]}>
					<legend className="px-1 text-sm font-medium">{m.MISSED_DETECTOR_LABELS[d]}</legend>
					<div className="grid gap-3 sm:grid-cols-2">
						{Object.keys(DEFAULT_THRESHOLDS[d]).map((field) => {
							const id = `mt-${d}-${field}`;
							const bound = (THRESHOLD_BOUNDS[d] as Record<string, { min: number; max: number }>)[field];
							const scale = field === "minBytes" ? MB : 1;
							return (
								<div key={field} className="space-y-1">
									<Label htmlFor={id}>{m.MT_FIELD_LABELS[field] ?? field}</Label>
									<Input id={id} type="number" min={bound.min / scale} max={bound.max / scale} value={draft[d][field]} disabled={disabled} onChange={(e) => setDraft({ ...draft, [d]: { ...draft[d], [field]: e.target.value } })} />
									<p className={MUTED}>{m.MT_DEFAULT((DEFAULT_THRESHOLDS[d] as Record<string, number>)[field] / scale)}</p>
								</div>
							);
						})}
					</div>
				</fieldset>
			))}
			{problem ? (
				<p role="alert" className="text-sm text-red-600 dark:text-red-400">
					{problem}
				</p>
			) : null}
			{data.canManage ? (
				<div className="flex justify-between">
					<Button size="sm" variant="outline" onClick={() => setDraft(toDraft(JSON.parse(JSON.stringify(DEFAULT_THRESHOLDS)) as MissedThresholds))} disabled={saving}>
						<RotateCcw className="mr-1.5 size-3.5" />
						{m.MT_RESET}
					</Button>
					<Button size="sm" onClick={onSave} disabled={saving}>
						{saving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
						{m.MT_SAVE}
					</Button>
				</div>
			) : null}
		</div>
	);
}

export default function MissedThreats({ reloadKey = "" }: { reloadKey?: string }) {
	const m = getMessage();
	const { data, error, isLoading, fireRequest } = useFetchWrapper<MissedThreatsView>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: "/api/security/missed-threats", responseDataKey: "data" }), [fireRequest]);
	useEffect(() => {
		load();
	}, [load, reloadKey]);

	return (
		<div className="w-full max-w-5xl space-y-4">
			<Card>
				<CardHeader className="pb-3">
					<CardTitle className="text-base">{m.MT_FINDINGS_TITLE}</CardTitle>
					{data ? <p className="text-sm font-normal text-stone-600 dark:text-stone-300">{data.headline}</p> : null}
					{data?.scannedAt ? <p className={MUTED}>{m.MT_SCANNED_AT(new Date(data.scannedAt).toLocaleString())}</p> : null}
				</CardHeader>
				<CardContent className="space-y-3">
					{isLoading && !data ? (
						<div className="h-24 animate-pulse bg-stone-100 dark:bg-stone-900" />
					) : error && !data ? (
						<div className="flex items-center justify-between gap-4">
							<p className="text-sm text-red-600 dark:text-red-400">{m.MT_LOAD_FAILED}</p>
							<Button size="sm" variant="outline" onClick={load}>
								{m.MT_RETRY}
							</Button>
						</div>
					) : data ? (
						<>
							{data.unavailable.map((u) => (
								<p key={u.detector} role="status" className="text-sm text-amber-700 dark:text-amber-400">
									{m.MT_UNAVAILABLE(m.MISSED_DETECTOR_LABELS[u.detector], m.MISSED_UNAVAILABLE[u.reason])}
								</p>
							))}
							{data.findings.length ? (
								<ul className="space-y-3">
									{data.findings.map((f) => (
										<FindingCard key={f.fingerprint} f={f} />
									))}
								</ul>
							) : (
								<p className={MUTED}>{data.scannedAt ? m.MT_EMPTY : m.MISSED_HEADLINE_NOT_YET}</p>
							)}
						</>
					) : null}
				</CardContent>
			</Card>
			<Card>
				<CardHeader className="pb-3">
					<CardTitle className="text-base">{m.MT_SETTINGS_TITLE}</CardTitle>
					<p className="text-sm font-normal text-stone-500 dark:text-stone-400">{m.MT_SETTINGS_DESCRIPTION}</p>
				</CardHeader>
				<CardContent>
					<Thresholds reloadKey={reloadKey} />
				</CardContent>
			</Card>
		</div>
	);
}
