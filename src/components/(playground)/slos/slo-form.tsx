"use client";

// SHIELD: service level objectives — the create and edit form. The target can
// be suggested from how the app actually did over the last 28 days.

import { useState } from "react";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import getMessage from "@/constants/messages";
import { alertsApi, Field, SELECT_CLASSES, useAlertsData } from "@/components/(playground)/alerts/parts";
import { DEFAULT_WINDOW_DAYS, SLO_INDICATORS, SLO_WINDOW_DAYS, type SloIndicator, type SloSuggestion, type SloView } from "@/lib/slo/shared";
import type { UptimeListView } from "@/lib/uptime/shared";
import type { ServicesOverview } from "@/lib/apm/shared";
import { percentText } from "./parts";

export type SloForm = {
	name: string;
	description: string;
	service: string;
	indicator: SloIndicator;
	latencyThresholdMs: string;
	uptimeMonitorId: string;
	target: string;
	windowDays: number;
};

export const blankSloForm = (service = ""): SloForm => ({
	name: "",
	description: "",
	service,
	indicator: "availability",
	latencyThresholdMs: "500",
	uptimeMonitorId: "",
	target: "99.9",
	windowDays: DEFAULT_WINDOW_DAYS,
});

export const sloFormOf = (s: SloView): SloForm => ({
	name: s.name,
	description: s.description,
	service: s.service,
	indicator: s.indicator,
	latencyThresholdMs: String(s.latencyThresholdMs ?? 500),
	uptimeMonitorId: s.uptimeMonitorId ?? "",
	target: String(s.target),
	windowDays: s.windowDays,
});

/** The request body for a form. */
export function sloBody(form: SloForm): Record<string, unknown> {
	return {
		name: form.name.trim(),
		description: form.description.trim(),
		service: form.service.trim(),
		indicator: form.indicator,
		target: Number(form.target),
		windowDays: form.windowDays,
		...(form.indicator === "latency" ? { latencyThresholdMs: Number(form.latencyThresholdMs) } : {}),
		...(form.indicator === "uptime" ? { uptimeMonitorId: form.uptimeMonitorId } : {}),
	};
}

function suggestUrl(form: SloForm): string {
	const q = new URLSearchParams({ indicator: form.indicator });
	if (form.indicator === "uptime") q.set("uptimeMonitorId", form.uptimeMonitorId);
	else q.set("service", form.service.trim());
	if (form.indicator === "latency") q.set("latencyThresholdMs", form.latencyThresholdMs);
	return `/api/telemetry/slos/suggest?${q.toString()}`;
}

export default function SloFormDialog({ initial, service, onClose, onSaved }: { initial: SloView | null; service?: string; onClose: () => void; onSaved: (slo: SloView) => void }) {
	const m = getMessage();
	const [form, setForm] = useState<SloForm>(initial ? sloFormOf(initial) : blankSloForm(service));
	const [saving, setSaving] = useState(false);
	const [suggesting, setSuggesting] = useState(false);
	const [suggestion, setSuggestion] = useState<SloSuggestion | null>(null);
	const [services] = useAlertsData<ServicesOverview>("/api/telemetry/services?range=24h");
	const [monitors] = useAlertsData<UptimeListView>(form.indicator === "uptime" ? "/api/telemetry/uptime" : null);
	const set = <K extends keyof SloForm>(k: K, v: SloForm[K]) => {
		setForm((f) => ({ ...f, [k]: v }));
		if (k !== "name" && k !== "description" && k !== "target" && k !== "windowDays") setSuggestion(null);
	};

	const suggest = async () => {
		setSuggesting(true);
		try {
			setSuggestion(await alertsApi<SloSuggestion>(suggestUrl(form)));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setSuggesting(false);
		}
	};

	const save = async () => {
		setSaving(true);
		try {
			const body = JSON.stringify(sloBody(form));
			const saved = initial
				? await alertsApi<SloView>(`/api/telemetry/slos/${encodeURIComponent(initial.id)}`, { method: "PATCH", body })
				: await alertsApi<SloView>("/api/telemetry/slos", { method: "POST", body });
			toast.success(m.SLO_SAVED);
			onSaved(saved);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setSaving(false);
		}
	};

	const canSuggest = form.indicator === "uptime" ? !!form.uptimeMonitorId : !!form.service.trim();
	const ready = form.name.trim() && form.service.trim() && form.target.trim() && (form.indicator !== "uptime" || form.uptimeMonitorId);
	const pickMonitor = (id: string) => {
		const mon = monitors.state === "ready" ? monitors.data.items.find((i) => i.id === id) : undefined;
		setForm((f) => ({ ...f, uptimeMonitorId: id, service: f.service || mon?.service || "" }));
		setSuggestion(null);
	};

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{initial ? m.SLO_EDIT : m.SLO_NEW}</DialogTitle>
					<DialogDescription>{m.SLO_FORM_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="space-y-3">
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.SLO_FIELD_NAME}>
							<Input value={form.name} maxLength={120} placeholder={m.SLO_FIELD_NAME_PLACEHOLDER} onChange={(e) => set("name", e.target.value)} />
						</Field>
						<Field label={m.SLO_FIELD_SERVICE} help={m.SLO_FIELD_SERVICE_HELP}>
							<Input value={form.service} maxLength={256} list="slo-services" onChange={(e) => set("service", e.target.value)} />
							<datalist id="slo-services">
								{services.state === "ready" ? services.data.services.map((s) => <option key={`${s.service}|${s.environment}`} value={s.service} />) : null}
							</datalist>
						</Field>
					</div>
					<Field label={m.SLO_FIELD_DESCRIPTION}>
						<Input value={form.description} maxLength={500} onChange={(e) => set("description", e.target.value)} />
					</Field>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.SLO_FIELD_INDICATOR} help={m.SLO_INDICATOR_HELP[form.indicator]}>
							<select className={SELECT_CLASSES} value={form.indicator} onChange={(e) => set("indicator", e.target.value as SloIndicator)}>
								{SLO_INDICATORS.map((i) => (
									<option key={i} value={i}>
										{m.SLO_INDICATOR_LABELS[i]}
									</option>
								))}
							</select>
						</Field>
						{form.indicator === "latency" ? (
							<Field label={m.SLO_FIELD_THRESHOLD}>
								<Input type="number" min={1} max={600000} value={form.latencyThresholdMs} onChange={(e) => set("latencyThresholdMs", e.target.value)} />
							</Field>
						) : null}
						{form.indicator === "uptime" ? (
							<Field label={m.SLO_FIELD_MONITOR}>
								<select className={SELECT_CLASSES} value={form.uptimeMonitorId} onChange={(e) => pickMonitor(e.target.value)}>
									<option value="">{monitors.state === "loading" ? m.ALERTS_LOADING : m.SLO_PICK_MONITOR}</option>
									{monitors.state === "ready"
										? monitors.data.items.map((mon) => (
												<option key={mon.id} value={mon.id}>
													{mon.name}
												</option>
											))
										: null}
								</select>
							</Field>
						) : null}
					</div>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.SLO_FIELD_TARGET} help={m.SLO_FIELD_TARGET_HELP}>
							<Input type="number" min={50} max={99.999} step="0.001" value={form.target} onChange={(e) => set("target", e.target.value)} />
						</Field>
						<Field label={m.SLO_FIELD_WINDOW}>
							<select className={SELECT_CLASSES} value={form.windowDays} onChange={(e) => set("windowDays", Number(e.target.value))}>
								{SLO_WINDOW_DAYS.map((d) => (
									<option key={d} value={d}>
										{m.SLO_WINDOW_LABEL(d)}
									</option>
								))}
							</select>
						</Field>
					</div>
					<div className="rounded-md border border-stone-200 p-3 text-sm dark:border-stone-800" aria-live="polite">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span className="text-stone-600 dark:text-stone-300">{m.SLO_SUGGEST_HINT}</span>
							<Button size="sm" variant="outline" disabled={!canSuggest || suggesting} onClick={suggest}>
								<Sparkles className="mr-1 h-4 w-4" aria-hidden />
								{suggesting ? m.ALERTS_LOADING : m.SLO_SUGGEST}
							</Button>
						</div>
						{suggestion ? (
							suggestion.observed === null ? (
								<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.SLO_SUGGEST_NONE}</p>
							) : (
								<div className="mt-2 flex flex-wrap items-center justify-between gap-2">
									<p className="text-xs text-stone-600 dark:text-stone-300">
										{m.SLO_SUGGEST_OBSERVED(percentText(suggestion.observed), suggestion.total.toLocaleString("en-US"), m.SLO_SUGGEST_BASIS[suggestion.basis])}
									</p>
									{suggestion.suggestedTarget !== null ? (
										<Button size="sm" variant="secondary" onClick={() => set("target", String(suggestion.suggestedTarget))}>
											{m.SLO_SUGGEST_USE(suggestion.suggestedTarget)}
										</Button>
									) : (
										<span className="text-xs text-amber-700 dark:text-amber-400">{m.SLO_SUGGEST_LOW}</span>
									)}
								</div>
							)
						) : null}
					</div>
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.ALERTS_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !ready}>
						{m.ALERTS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
