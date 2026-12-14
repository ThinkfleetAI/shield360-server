"use client";

import { useEffect, useMemo, useState } from "react";
import { Download, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { siemFields, siemTypeLabel, type SiemField } from "@/lib/platform/siem/fields";
import { wazuhRulesXml } from "@/lib/platform/siem/wazuh-rules";
import {
	SIEM_CATEGORIES,
	SIEM_DESTINATION_TYPES,
	type SiemCategory,
	type SiemDestinationType,
	type SiemDestinationView,
	type SiemScope,
} from "@/lib/platform/siem/types";
import { categoryLabel, siemApi } from "./shared";

type Props = {
	open: boolean;
	onClose: () => void;
	onSaved: (destination: SiemDestinationView) => void;
	/** Set to edit an existing destination; absent to add one. */
	destination?: SiemDestinationView | null;
	hasProject: boolean;
};

const DEFAULT_CATEGORIES: SiemCategory[] = ["data_protection", "audit", "authentication", "agent_gateway"];

function defaults(type: SiemDestinationType): Record<string, string> {
	const out: Record<string, string> = {};
	for (const field of siemFields(type)) if (field.kind !== "secret" && field.defaultValue) out[field.key] = field.defaultValue;
	return out;
}

function randomSecret(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const LABEL = "font-medium text-stone-800 dark:text-stone-200";
const HELP = "text-xs text-stone-500 dark:text-stone-400";

/** SHIELD: Wazuh — the rules file, built here from the same field names the sender uses. */
function WazuhRulesDownload() {
	const m = getMessage();
	const download = () => {
		const blob = new Blob([wazuhRulesXml({ generatedAt: new Date().toISOString() })], { type: "application/xml" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = "shield360_rules.xml";
		a.click();
		URL.revokeObjectURL(url);
	};
	return (
		<div className="space-y-1 rounded-md border border-stone-200 p-3 text-sm dark:border-stone-800">
			<p className={LABEL}>{m.SIEM_WAZUH_RULES_TITLE}</p>
			<p className={HELP}>{m.SIEM_WAZUH_RULES_HELP}</p>
			<Button type="button" size="sm" variant="outline" onClick={download}>
				<Download className="mr-1 h-3.5 w-3.5" aria-hidden />
				{m.SIEM_WAZUH_RULES_DOWNLOAD}
			</Button>
		</div>
	);
}

export default function DestinationForm({ open, onClose, onSaved, destination, hasProject }: Props) {
	const m = getMessage();
	const editing = !!destination;
	const [name, setName] = useState("");
	const [type, setType] = useState<SiemDestinationType>("splunk_hec");
	const [scope, setScope] = useState<SiemScope>("organisation");
	const [categories, setCategories] = useState<SiemCategory[]>(DEFAULT_CATEGORIES);
	const [settings, setSettings] = useState<Record<string, string>>(defaults("splunk_hec"));
	const [secrets, setSecrets] = useState<Record<string, string>>({});
	const [backfillFrom, setBackfillFrom] = useState("");
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (!open) return;
		if (destination) {
			setName(destination.name);
			setType(destination.type);
			setScope(destination.scope);
			setCategories(destination.categories);
			setSettings(Object.fromEntries(Object.entries(destination.settings).map(([k, v]) => [k, String(v ?? "")])));
		} else {
			setName("");
			setType("splunk_hec");
			setScope("organisation");
			setCategories(DEFAULT_CATEGORIES);
			setSettings(defaults("splunk_hec"));
		}
		setSecrets({});
		setBackfillFrom("");
	}, [open, destination]);

	const fields = useMemo(() => siemFields(type), [type]);

	const changeType = (next: SiemDestinationType) => {
		setType(next);
		setSettings(defaults(next));
		setSecrets({});
	};

	const toggleCategory = (category: SiemCategory, on: boolean) =>
		setCategories((list) => (on ? Array.from(new Set([...list, category])) : list.filter((c) => c !== category)));

	const submit = async () => {
		if (!categories.length) {
			toast.error(m.SIEM_FORM_NO_CATEGORIES);
			return;
		}
		setSaving(true);
		try {
			const filledSecrets = Object.fromEntries(Object.entries(secrets).filter(([, v]) => v.trim()));
			const saved = editing
				? await siemApi<SiemDestinationView>(`/api/integrations/siem/${destination!.id}`, {
						method: "PATCH",
						body: JSON.stringify({ name, categories, settings, secrets: filledSecrets }),
					})
				: await siemApi<SiemDestinationView>("/api/integrations/siem", {
						method: "POST",
						body: JSON.stringify({
							name,
							type,
							scope,
							categories,
							settings,
							secrets: filledSecrets,
							backfillFrom: backfillFrom ? new Date(`${backfillFrom}T00:00:00`).toISOString() : undefined,
						}),
					});
			toast.success(editing ? m.SIEM_SAVED_TOAST : m.SIEM_CREATED_TOAST);
			onSaved(saved);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.SIEM_ACTION_FAILED);
		} finally {
			setSaving(false);
		}
	};

	const renderField = (field: SiemField) => {
		const id = `siem-field-${field.key}`;
		const stored = editing && destination?.credentials?.[field.key];
		const control = (() => {
			if (field.kind === "secret") {
				return (
					<div className="flex gap-2">
						<Input
							id={id}
							type="password"
							autoComplete="new-password"
							value={secrets[field.key] || ""}
							onChange={(e) => setSecrets((s) => ({ ...s, [field.key]: e.target.value }))}
							placeholder={stored ? m.SIEM_FORM_SECRET_STORED : field.placeholder}
						/>
						{type === "webhook" && field.key === "signingSecret" ? (
							<Button type="button" variant="outline" size="sm" onClick={() => setSecrets((s) => ({ ...s, signingSecret: randomSecret() }))}>
								<KeyRound className="mr-1 h-3.5 w-3.5" />
								{m.SIEM_FORM_GENERATE}
							</Button>
						) : null}
					</div>
				);
			}
			if (field.kind === "select") {
				return (
					<Select value={settings[field.key] || ""} onValueChange={(v) => setSettings((s) => ({ ...s, [field.key]: v }))}>
						<SelectTrigger id={id}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{(field.options || []).map((o) => (
								<SelectItem key={o.value} value={o.value}>
									{o.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				);
			}
			if (field.kind === "textarea") {
				return (
					<Textarea
						id={id}
						rows={4}
						className="font-mono text-xs"
						value={settings[field.key] || ""}
						onChange={(e) => setSettings((s) => ({ ...s, [field.key]: e.target.value }))}
					/>
				);
			}
			return (
				<Input
					id={id}
					type={field.kind === "number" ? "number" : "text"}
					value={settings[field.key] || ""}
					onChange={(e) => setSettings((s) => ({ ...s, [field.key]: e.target.value }))}
					placeholder={field.placeholder}
				/>
			);
		})();
		// A secret field's value (even the webhook signing secret) is kept only
		// in this form's state and sent once; it is never read back.
		const shown = field.kind === "secret" && type === "webhook" && secrets[field.key];
		return (
			<div key={field.key} className="space-y-1 text-sm">
				<label htmlFor={id} className={LABEL}>
					{field.label}
				</label>
				{control}
				{shown ? <p className="break-all font-mono text-xs text-stone-600 dark:text-stone-300">{secrets[field.key]}</p> : null}
				{field.help ? <p className={HELP}>{field.help}</p> : null}
			</div>
		);
	};

	return (
		<Dialog open={open} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto overflow-x-hidden sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{editing ? m.SIEM_FORM_TITLE_EDIT(destination!.name) : m.SIEM_FORM_TITLE_CREATE}</DialogTitle>
					<DialogDescription>{m.SIEM_FORM_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<div className="space-y-4">
					<div className="space-y-1 text-sm">
						<label htmlFor="siem-name" className={LABEL}>
							{m.SIEM_FORM_NAME}
						</label>
						<Input id="siem-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={m.SIEM_FORM_NAME_PLACEHOLDER} />
					</div>

					<div className="space-y-1 text-sm">
						<label htmlFor="siem-type" className={LABEL}>
							{m.SIEM_FORM_TYPE}
						</label>
						<Select value={type} onValueChange={(v) => changeType(v as SiemDestinationType)} disabled={editing}>
							<SelectTrigger id="siem-type">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{SIEM_DESTINATION_TYPES.map((t) => (
									<SelectItem key={t} value={t}>
										{siemTypeLabel(t)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>

					{editing ? null : (
						<fieldset className="space-y-1 text-sm">
							<legend className={LABEL}>{m.SIEM_SCOPE_LABEL}</legend>
							{(["organisation", "project"] as SiemScope[]).map((value) => {
								const disabled = value === "project" && !hasProject;
								return (
									<label key={value} className={`flex items-start gap-2 ${disabled ? "opacity-50" : ""}`}>
										<input
											type="radio"
											name="siem-scope"
											className="mt-1"
											checked={scope === value}
											disabled={disabled}
											onChange={() => setScope(value)}
										/>
										<span>
											<span className="text-stone-800 dark:text-stone-200">
												{value === "organisation" ? m.SIEM_SCOPE_ORGANISATION : m.SIEM_SCOPE_PROJECT}
											</span>
											<span className={`block ${HELP}`}>
												{disabled ? m.SIEM_SCOPE_NO_PROJECT : value === "organisation" ? m.SIEM_SCOPE_ORGANISATION_HELP : m.SIEM_SCOPE_PROJECT_HELP}
											</span>
										</span>
									</label>
								);
							})}
						</fieldset>
					)}

					<div className="space-y-3 border-t border-stone-200 pt-3 dark:border-stone-800">
						{fields.map(renderField)}
						{editing ? <p className={HELP}>{m.SIEM_FORM_ENDPOINT_CHANGE_HINT}</p> : null}
						{/* SHIELD: Wazuh — the rules that turn Shield360 events into Wazuh alerts. */}
						{type === "wazuh" ? <WazuhRulesDownload /> : null}
					</div>

					<fieldset className="space-y-2 border-t border-stone-200 pt-3 text-sm dark:border-stone-800">
						<legend className={LABEL}>{m.SIEM_FORM_CATEGORIES}</legend>
						{SIEM_CATEGORIES.map((category) => (
							<label key={category} className="flex items-center gap-2 text-stone-700 dark:text-stone-300">
								<Checkbox checked={categories.includes(category)} onCheckedChange={(v) => toggleCategory(category, v === true)} />
								{categoryLabel(category, true)}
							</label>
						))}
					</fieldset>

					{editing ? null : (
						<div className="space-y-1 border-t border-stone-200 pt-3 text-sm dark:border-stone-800">
							<label htmlFor="siem-backfill" className={LABEL}>
								{m.SIEM_FORM_BACKFILL}
							</label>
							<Input id="siem-backfill" type="date" value={backfillFrom} onChange={(e) => setBackfillFrom(e.target.value)} />
							<p className={HELP}>{m.SIEM_FORM_BACKFILL_HELP}</p>
						</div>
					)}
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={onClose} disabled={saving}>
						{m.SIEM_CANCEL}
					</Button>
					<Button onClick={submit} disabled={saving || !name.trim() || !categories.length}>
						{saving ? m.SIEM_FORM_SAVING : editing ? m.SIEM_FORM_SAVE : m.SIEM_FORM_CREATE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
