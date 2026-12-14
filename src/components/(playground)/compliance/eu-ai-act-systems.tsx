"use client";

/**
 * SHIELD: Compliance → EU AI Act → AI systems.
 *
 * Each AI system in scope (an application, an agent, or a high-risk tool in
 * use) with its class under the Regulation, the organisation's role for it,
 * its Annex III area, the Art. 50 transparency checklist, its EU database
 * registration, whether a fundamental rights impact assessment is needed and
 * complete, and, for a high-risk system it provides, the Annex IV items
 * still missing. A dialog records them; the technical documentation pack
 * downloads as JSON.
 */

import { useEffect, useState } from "react";
import { Download, Lock, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import type { SystemView } from "@/lib/platform/governance/eu-ai-act";
import {
	ANNEX_III_AREAS,
	ANNEX_IV_ITEMS,
	RISK_CLASSES,
	SYSTEM_LIMITS,
	SYSTEM_ROLES,
	TRANSPARENCY_ITEMS,
	type AnnexIiiArea,
	type AnnexIvItem,
	type RiskClass,
	type SystemRole,
	type Transparency,
} from "@/lib/platform/governance/eu-ai-act/types";
import { getRequestHeaders } from "@/utils/api";
import { formatDay } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const NONE = "__none__";

const CLASS_TONE: Record<RiskClass, string> = {
	unclassified: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	prohibited: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	high_risk: "bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300",
	limited: "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300",
	minimal: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
};

function ClassBadge({ value }: { value: RiskClass }) {
	const m = getMessage();
	return <span className={`inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ${CLASS_TONE[value]}`}>{m.EU_RISK_CLASS_LABELS[value]}</span>;
}

async function downloadPack(assetKey: string) {
	const m = getMessage();
	try {
		const response = await fetch(`/api/governance/eu-ai-act/technical-documentation?asset=${encodeURIComponent(assetKey)}`, { headers: getRequestHeaders() });
		if (!response.ok) throw new Error(String(response.status));
		const blob = await response.blob();
		const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || "shield360-annex-iv.json";
		const href = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = href;
		anchor.download = name;
		anchor.click();
		URL.revokeObjectURL(href);
	} catch {
		toast.error(m.EU_TECH_DOC_FAILED, { id: "eu-tech-doc" });
	}
}

type Form = {
	riskClass: RiskClass;
	systemRole: SystemRole;
	annexIiiArea: AnnexIiiArea | null;
	annexI: boolean;
	creditOrInsurance: boolean;
	rationale: string;
	transparency: Transparency;
	euDatabaseId: string;
	docRefs: Partial<Record<AnnexIvItem, string>>;
};

const formOf = (s: SystemView): Form => ({
	riskClass: s.riskClass,
	systemRole: s.systemRole,
	annexIiiArea: s.annexIiiArea,
	annexI: s.annexI,
	creditOrInsurance: s.creditOrInsurance,
	rationale: s.rationale,
	transparency: { ...s.transparency },
	euDatabaseId: s.euDatabaseId,
	docRefs: { ...s.docRefs },
});

function SystemDialog({ system, canManage, onClose, onSaved }: { system: SystemView | null; canManage: boolean; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState<Form | null>(system ? formOf(system) : null);
	const [err, setErr] = useState("");
	const [markReviewed, setMarkReviewed] = useState(false);
	const { fireRequest, isLoading } = useFetchWrapper<{ system: SystemView }>();
	useEffect(() => {
		setForm(system ? formOf(system) : null);
		setErr("");
		setMarkReviewed(false);
	}, [system]);
	if (!system || !form) return null;
	const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));
	const disabled = !canManage || isLoading;
	const needsRationale = !!form.annexIiiArea && (form.riskClass === "limited" || form.riskClass === "minimal") && !form.rationale.trim();
	const showDocs = form.riskClass === "high_risk" && form.systemRole !== "deployer";

	const save = () => {
		setErr("");
		fireRequest({
			requestType: "PATCH",
			url: "/api/governance/eu-ai-act/systems",
			responseDataKey: "data",
			body: JSON.stringify({ assetKey: system.assetKey, ...form, rationale: form.rationale.trim(), euDatabaseId: form.euDatabaseId.trim(), markReviewed }),
			successCb: () => {
				toast.success(m.EU_SYSTEM_SAVED, { id: "eu-system" });
				onSaved();
			},
			failureCb: (message?: string) => {
				setErr(message || m.EU_SAVE_FAILED);
				toast.error(message || m.EU_SAVE_FAILED, { id: "eu-system" });
			},
		});
	};

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{m.EU_SYSTEM_DIALOG_TITLE(system.assetName)}</DialogTitle>
					<DialogDescription>{m.EU_SYSTEM_DIALOG_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="flex flex-col gap-3">
					{!canManage ? (
						<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
							<Lock className="h-3.5 w-3.5" />
							{m.EU_READ_ONLY}
						</p>
					) : null}
					<div className="grid gap-3 sm:grid-cols-2">
						<div className="flex flex-col gap-1">
							<Label className="text-xs">{m.EU_FIELD_CLASS}</Label>
							<Select value={form.riskClass} disabled={disabled} onValueChange={(v) => set("riskClass", v as RiskClass)}>
								<SelectTrigger className="h-8 text-xs" aria-label={m.EU_FIELD_CLASS}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{RISK_CLASSES.map((c) => (
										<SelectItem key={c} value={c}>
											{m.EU_RISK_CLASS_LABELS[c]}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<div className="flex flex-col gap-1">
							<Label className="text-xs">{m.EU_FIELD_SYSTEM_ROLE}</Label>
							<Select value={form.systemRole} disabled={disabled} onValueChange={(v) => set("systemRole", v as SystemRole)}>
								<SelectTrigger className="h-8 text-xs" aria-label={m.EU_FIELD_SYSTEM_ROLE}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{SYSTEM_ROLES.map((r) => (
										<SelectItem key={r} value={r}>
											{m.EU_SYSTEM_ROLE_LABELS[r]}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<div className="flex flex-col gap-1 sm:col-span-2">
							<Label className="text-xs">{m.EU_FIELD_ANNEX_III}</Label>
							<Select value={form.annexIiiArea ?? NONE} disabled={disabled} onValueChange={(v) => set("annexIiiArea", v === NONE ? null : (v as AnnexIiiArea))}>
								<SelectTrigger className="h-8 text-xs" aria-label={m.EU_FIELD_ANNEX_III}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value={NONE}>{m.EU_ANNEX_III_NONE}</SelectItem>
									{ANNEX_III_AREAS.map((a) => (
										<SelectItem key={a} value={a}>
											{m.EU_ANNEX_III_LABELS[a]}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					</div>
					<div className="flex items-start gap-2">
						<Checkbox id="eu-annex-i" checked={form.annexI} disabled={disabled} onCheckedChange={(v) => set("annexI", v === true)} />
						<Label htmlFor="eu-annex-i" className="text-xs text-stone-700 dark:text-stone-300">
							{m.EU_FIELD_ANNEX_I}
						</Label>
					</div>
					<div className="flex items-start gap-2">
						<Checkbox id="eu-credit" checked={form.creditOrInsurance} disabled={disabled} onCheckedChange={(v) => set("creditOrInsurance", v === true)} />
						<Label htmlFor="eu-credit" className="text-xs text-stone-700 dark:text-stone-300">
							{m.EU_FIELD_CREDIT}
						</Label>
					</div>
					<div className="flex flex-col gap-1">
						<Label htmlFor="eu-rationale" className="text-xs">
							{m.EU_FIELD_RATIONALE}
						</Label>
						<Textarea id="eu-rationale" rows={3} maxLength={SYSTEM_LIMITS.rationale} disabled={disabled} value={form.rationale} onChange={(e) => set("rationale", e.target.value)} />
						<p className={`text-xs ${needsRationale ? "text-red-600 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`}>{m.EU_FIELD_RATIONALE_HINT}</p>
					</div>
					<fieldset className="flex flex-col gap-1.5 rounded-sm border border-stone-200 p-2 dark:border-stone-800">
						<legend className="px-1 text-xs font-medium text-stone-700 dark:text-stone-300">{m.EU_TRANSPARENCY_TITLE}</legend>
						{TRANSPARENCY_ITEMS.map((item) => (
							<div key={item.trigger} className="grid gap-1 sm:grid-cols-2">
								<div className="flex items-start gap-2">
									<Checkbox
										id={`eu-t-${item.trigger}`}
										checked={form.transparency[item.trigger] === true}
										disabled={disabled}
										onCheckedChange={(v) => set("transparency", { ...form.transparency, [item.trigger]: v === true })}
									/>
									<Label htmlFor={`eu-t-${item.trigger}`} className="text-xs text-stone-700 dark:text-stone-300">
										{m.EU_TRANSPARENCY_LABELS[item.trigger]} <span className="text-stone-400">({item.paragraph})</span>
									</Label>
								</div>
								<div className="flex items-start gap-2">
									<Checkbox
										id={`eu-t-${item.measure}`}
										checked={form.transparency[item.measure] === true}
										disabled={disabled || form.transparency[item.trigger] !== true}
										onCheckedChange={(v) => set("transparency", { ...form.transparency, [item.measure]: v === true })}
									/>
									<Label htmlFor={`eu-t-${item.measure}`} className="text-xs text-stone-700 dark:text-stone-300">
										{m.EU_TRANSPARENCY_LABELS[item.measure]}
									</Label>
								</div>
							</div>
						))}
					</fieldset>
					<div className="flex flex-col gap-1">
						<Label htmlFor="eu-db" className="text-xs">
							{m.EU_FIELD_EU_DATABASE}
						</Label>
						<Input id="eu-db" maxLength={SYSTEM_LIMITS.euDatabaseId} disabled={disabled} value={form.euDatabaseId} onChange={(e) => set("euDatabaseId", e.target.value)} />
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.EU_FIELD_EU_DATABASE_HINT}</p>
					</div>
					{showDocs ? (
						<fieldset className="flex flex-col gap-1.5 rounded-sm border border-stone-200 p-2 dark:border-stone-800">
							<legend className="px-1 text-xs font-medium text-stone-700 dark:text-stone-300">{m.EU_DOC_REFS_TITLE}</legend>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.EU_DOC_REFS_HINT}</p>
							{ANNEX_IV_ITEMS.map((item) => (
								<div key={item} className="grid items-center gap-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
									<Label htmlFor={`eu-doc-${item}`} className="text-xs text-stone-700 dark:text-stone-300">
										{m.EU_ANNEX_IV_TITLES[item]}
									</Label>
									<Input
										id={`eu-doc-${item}`}
										className="h-7 text-xs"
										maxLength={SYSTEM_LIMITS.docRef}
										disabled={disabled}
										placeholder={m.SOA_FIELD_EVIDENCE_PLACEHOLDER}
										value={form.docRefs[item] ?? ""}
										onChange={(e) => set("docRefs", { ...form.docRefs, [item]: e.target.value })}
									/>
								</div>
							))}
						</fieldset>
					) : null}
					<div className="flex items-center gap-2">
						<Checkbox id="eu-reviewed" checked={markReviewed} disabled={disabled} onCheckedChange={(v) => setMarkReviewed(v === true)} />
						<Label htmlFor="eu-reviewed" className="text-xs text-stone-700 dark:text-stone-300">
							{m.EU_MARK_REVIEWED}
						</Label>
					</div>
					{err ? <p className="text-xs text-red-600 dark:text-red-400">{err}</p> : null}
				</div>
				<DialogFooter>
					<Button variant="outline" size="sm" onClick={onClose}>
						{m.SOA_CANCEL}
					</Button>
					<Button size="sm" disabled={disabled || needsRationale} onClick={save}>
						{isLoading ? m.EU_SAVING : m.SOA_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** What a row says about Art. 50, Art. 27, Art. 49 and Annex IV, in a few words. */
function SystemNotes({ s }: { s: SystemView }) {
	const m = getMessage();
	const notes: string[] = [];
	const triggered = TRANSPARENCY_ITEMS.filter((i) => s.transparency[i.trigger] === true);
	if (triggered.length) notes.push(triggered.every((i) => s.transparency[i.measure] === true) ? m.EU_NOTE_TRANSPARENCY_OK : m.EU_NOTE_TRANSPARENCY_MISSING);
	if (s.friaRequired) notes.push(!s.friaMissing ? m.EU_NOTE_FRIA_NONE : s.friaMissing.length ? m.EU_NOTE_FRIA_MISSING(s.friaMissing.length) : m.EU_NOTE_FRIA_OK);
	if (s.registrationRequired) notes.push(s.euDatabaseId ? m.EU_NOTE_REGISTERED : m.EU_NOTE_NOT_REGISTERED);
	if (s.annexIv) {
		const missing = s.annexIv.filter((r) => r.state === "missing").length;
		notes.push(missing ? m.EU_NOTE_ANNEX_IV_MISSING(missing) : m.EU_NOTE_ANNEX_IV_OK);
	}
	return notes.length ? <span className="text-xs text-stone-500 dark:text-stone-400">{notes.join(" · ")}</span> : null;
}

export function EuSystems({ systems, canManage, onSaved }: { systems: SystemView[]; canManage: boolean; onSaved: () => void }) {
	const m = getMessage();
	const [editing, setEditing] = useState<string | null>(null);
	const current = systems.find((s) => s.assetKey === editing) ?? null;
	const unclassified = systems.filter((s) => s.riskClass === "unclassified").length;
	return (
		<Panel title={m.EU_SYSTEMS_TITLE(systems.length)}>
			{!systems.length ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.EU_SYSTEMS_EMPTY}</p>
			) : (
				<div className="flex flex-col gap-2">
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.EU_SYSTEMS_SUMMARY(systems.length, unclassified)}</p>
					<ul>
						{systems.map((s) => (
							<li key={s.assetKey} className="flex flex-wrap items-start gap-2 border-b border-stone-100 py-2.5 last:border-0 dark:border-stone-800/60">
								<span className="flex min-w-0 flex-1 flex-col gap-0.5">
									<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{s.assetName}</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">
										{[m.INVENTORY_TYPE_LABELS[s.assetType] || s.assetType, m.EU_SYSTEM_ROLE_LABELS[s.systemRole], s.annexIiiArea ? m.EU_ANNEX_III_LABELS[s.annexIiiArea] : "", s.reviewedAt ? m.EU_REVIEWED_ON(formatDay(s.reviewedAt)) : "", !s.inInventory ? m.EU_NOT_IN_INVENTORY : ""]
											.filter(Boolean)
											.join(" · ")}
									</span>
									<SystemNotes s={s} />
								</span>
								<ClassBadge value={s.riskClass} />
								{s.annexIv ? (
									<Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => downloadPack(s.assetKey)}>
										<Download className="mr-1 h-3.5 w-3.5" />
										{m.EU_TECH_DOC_DOWNLOAD}
									</Button>
								) : null}
								<Button size="sm" variant="ghost" className="h-7 px-2" aria-label={m.EU_SYSTEM_EDIT_LABEL(s.assetName)} onClick={() => setEditing(s.assetKey)}>
									{canManage ? <Pencil className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
								</Button>
							</li>
						))}
					</ul>
				</div>
			)}
			<SystemDialog
				system={current}
				canManage={canManage}
				onClose={() => setEditing(null)}
				onSaved={() => {
					setEditing(null);
					onSaved();
				}}
			/>
		</Panel>
	);
}
