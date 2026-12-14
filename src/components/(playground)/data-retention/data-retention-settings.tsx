"use client";

/**
 * SHIELD: Settings → Data retention. The organisation's default for what
 * telemetry content is stored, and each environment's stricter override.
 * Turning on anything that stores more asks for confirmation, listing what
 * will be stored. Only a role that may change what is stored can edit; the
 * server enforces that and that an environment can only store less.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import {
	type DataRetentionOverride,
	type DataRetentionSettings as Settings,
	isSecretKind,
	isStoreKey,
	keptKinds,
	PERSONAL_KINDS,
	type PersonalKind,
	RETENTION_KEYS,
	type RetentionKey,
	widenedKeys,
} from "@/lib/platform/retention/model";
// SHIELD: log retention — how long the trace and log tables keep rows.
import LogRetentionSettings, { type LogRetentionView } from "./log-retention-settings";
// SHIELD: runtime protection retention.
import RaspRetentionSettings, { type RaspRetentionView } from "./rasp-retention-settings";
// SHIELD: AI app security — how long findings are kept.
import AiSecurityRetentionSettings, { type AiSecurityRetentionView } from "./ai-security-retention-settings";
// SHIELD: content capture — request and response contents, and the credential store.
import ContentCaptureSettingsSection, { type ContentCaptureView } from "./content-capture-settings";
import { alertsApi, AlertsApiError, Empty, Failed, Forbidden, Loading, SELECT_CLASSES, useAlertsData } from "../alerts/parts";
import { cn } from "@/lib/utils";

type EnvironmentRow = {
	databaseConfigId: string;
	name: string;
	environment: string | null;
	projectName: string | null;
	override: DataRetentionOverride;
	effective: Settings;
};

type View = {
	organisation: Settings;
	noticeSince: string | null;
	updatedAt: string | null;
	environments: EnvironmentRow[];
	canEdit: boolean;
	/** SHIELD: sensitive-value reveal — whether this person may start keeping card numbers. */
	canKeepSecrets?: boolean;
	logRetention: LogRetentionView;
	raspRetention?: RaspRetentionView;
	aiSecurityRetention?: AiSecurityRetentionView;
	contentCapture?: ContentCaptureView;
};

const SECTION = "space-y-4 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
const HEADING = "text-sm font-semibold text-stone-900 dark:text-stone-100";
const HELP = "text-xs text-stone-500 dark:text-stone-400";

function labels(m: ReturnType<typeof getMessage>): Record<RetentionKey, [string, string]> {
	return {
		storeContent: [m.DATA_RETENTION_STORE_CONTENT, m.DATA_RETENTION_STORE_CONTENT_HELP],
		storeToolContent: [m.DATA_RETENTION_STORE_TOOL_CONTENT, m.DATA_RETENTION_STORE_TOOL_CONTENT_HELP],
		storeSensitiveValues: [m.DATA_RETENTION_STORE_SENSITIVE, m.DATA_RETENTION_STORE_SENSITIVE_HELP],
		storeFreeText: [m.DATA_RETENTION_STORE_FREE_TEXT, m.DATA_RETENTION_STORE_FREE_TEXT_HELP],
		storeActions: [m.DATA_RETENTION_STORE_ACTIONS, m.DATA_RETENTION_STORE_ACTIONS_HELP],
		maskPii: [m.DATA_RETENTION_MASK_PII, m.DATA_RETENTION_MASK_PII_HELP],
	};
}

function Toggle({ id, label, help, checked, disabled, onChange }: { id: string; label: string; help: string; checked: boolean; disabled: boolean; onChange: (v: boolean) => void }) {
	return (
		<div className="flex items-start justify-between gap-4">
			<div className="space-y-0.5 text-sm">
				<label htmlFor={id} className="font-medium text-stone-800 dark:text-stone-200">
					{label}
				</label>
				<p className={HELP}>{help}</p>
			</div>
			<Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={label} />
		</div>
	);
}

export default function DataRetentionSettings() {
	const m = getMessage();
	const text = labels(m);
	const [load, reload, update] = useAlertsData<View>("/api/data-retention");
	const [draft, setDraft] = useState<Settings | null>(null);
	const [saving, setSaving] = useState(false);
	const [confirm, setConfirm] = useState<{ keys: RetentionKey[]; kinds: PersonalKind[] } | null>(null);
	const [editing, setEditing] = useState<EnvironmentRow | null>(null);

	useEffect(() => {
		if (load.state === "ready") setDraft({ ...load.data.organisation });
	}, [load]);

	if (load.state === "loading" || (load.state === "ready" && !draft)) return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message || m.DATA_RETENTION_LOAD_FAILED} onRetry={reload} />;
	const view = load.data;
	const values = draft!;
	const readOnly = !view.canEdit;
	const sameKinds = (values.keepKinds ?? []).join() === (view.organisation.keepKinds ?? []).join();
	const dirty = RETENTION_KEYS.some((key) => values[key] !== view.organisation[key]) || !sameKinds;

	const send = async (confirmed: boolean) => {
		setSaving(true);
		try {
			const saved = await alertsApi<View>("/api/data-retention", { method: "PUT", body: JSON.stringify({ settings: values, confirm: confirmed }) });
			update(() => saved);
			toast.success(m.DATA_RETENTION_SAVED);
		} catch (err) {
			toast.error(err instanceof AlertsApiError ? err.message : m.DATA_RETENTION_SAVE_FAILED);
		} finally {
			setSaving(false);
			setConfirm(null);
		}
	};

	const save = () => {
		const widened = widenedKeys(view.organisation, values);
		// SHIELD: sensitive-value reveal — kinds newly kept while the rest stays masked.
		const was = keptKinds(view.organisation);
		const kinds = values.maskPii ? keptKinds(values).filter((kind) => !was.includes(kind)) : [];
		if (widened.length || kinds.length) setConfirm({ keys: widened, kinds });
		else void send(false);
	};

	return (
		<div className="flex max-w-3xl flex-col gap-4">
			{readOnly ? <p className={HELP}>{m.DATA_RETENTION_READ_ONLY}</p> : null}

			<section className={SECTION} aria-labelledby="retention-organisation">
				<div className="space-y-1">
					<h2 id="retention-organisation" className={HEADING}>
						{m.DATA_RETENTION_ORGANISATION_HEADING}
					</h2>
					<p className={HELP}>{m.DATA_RETENTION_ORGANISATION_HELP}</p>
				</div>
				{RETENTION_KEYS.map((key) => (
					<Toggle
						key={key}
						id={`retention-${key}`}
						label={text[key][0]}
						help={text[key][1]}
						checked={values[key]}
						disabled={readOnly || saving}
						onChange={(v) => setDraft((d) => (d ? { ...d, [key]: v } : d))}
					/>
				))}
				{values.maskPii ? (
					<KeptKinds
						value={values.keepKinds ?? []}
						saved={view.organisation.keepKinds ?? []}
						disabled={readOnly || saving}
						canKeepSecrets={view.canKeepSecrets === true}
						onChange={(keepKinds) => setDraft((d) => (d ? { ...d, keepKinds } : d))}
					/>
				) : null}
				{!readOnly ? (
					<div className="flex justify-end">
						<Button onClick={save} disabled={!dirty || saving}>
							{saving ? m.DATA_RETENTION_SAVING : m.DATA_RETENTION_SAVE}
						</Button>
					</div>
				) : null}
			</section>

			{view.logRetention ? <LogRetentionSettings view={view} canEdit={!readOnly} onSaved={(saved) => update(() => saved)} /> : null}
			{view.raspRetention ? <RaspRetentionSettings view={view as View & { raspRetention: RaspRetentionView }} canEdit={!readOnly} onSaved={(saved) => update(() => saved)} /> : null}

			{view.aiSecurityRetention ? (
				<AiSecurityRetentionSettings view={view as View & { aiSecurityRetention: AiSecurityRetentionView }} canEdit={!readOnly} onSaved={(saved) => update(() => saved)} />
			) : null}

			{view.contentCapture ? (
				<ContentCaptureSettingsSection view={view as View & { contentCapture: ContentCaptureView }} canEdit={!readOnly} onSaved={(saved) => update(() => saved)} />
			) : null}

			<section className={SECTION} aria-labelledby="retention-environments">
				<div className="space-y-1">
					<h2 id="retention-environments" className={HEADING}>
						{m.DATA_RETENTION_ENVIRONMENTS_HEADING}
					</h2>
					<p className={HELP}>{m.DATA_RETENTION_ENVIRONMENTS_HELP}</p>
				</div>
				{view.environments.length === 0 ? (
					<Empty>{m.DATA_RETENTION_ENVIRONMENTS_EMPTY}</Empty>
				) : (
					<ul className="divide-y divide-stone-200 dark:divide-stone-800">
						{view.environments.map((env) => {
							const count = Object.keys(env.override).length;
							return (
								<li key={env.databaseConfigId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
									<div className="min-w-0">
										<p className="truncate font-medium text-stone-800 dark:text-stone-200">
											{env.projectName ? `${env.projectName} / ` : ""}
											{env.name}
										</p>
										<p className={HELP}>{count ? m.DATA_RETENTION_OVERRIDDEN(count) : m.DATA_RETENTION_INHERITS}</p>
									</div>
									{!readOnly ? (
										<Button size="sm" variant="outline" onClick={() => setEditing(env)}>
											{m.DATA_RETENTION_EDIT_ENVIRONMENT}
										</Button>
									) : null}
								</li>
							);
						})}
					</ul>
				)}
			</section>

			<AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.DATA_RETENTION_CONFIRM_TITLE}</AlertDialogTitle>
						<AlertDialogDescription>{m.DATA_RETENTION_CONFIRM_BODY}</AlertDialogDescription>
					</AlertDialogHeader>
					<ul className="list-disc space-y-1 pl-5 text-sm text-stone-700 dark:text-stone-300">
						{(confirm?.keys || []).map((key) => (
							<li key={key}>{m.DATA_RETENTION_CONFIRM_ITEM[key]}</li>
						))}
						{(confirm?.kinds || []).map((kind) => (
							<li key={kind}>{m.DATA_RETENTION_CONFIRM_KEEP_KIND(m.SENSITIVE_REVEAL_KIND_LABELS[kind])}</li>
						))}
					</ul>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={saving}>{m.DATA_RETENTION_CANCEL}</AlertDialogCancel>
						<AlertDialogAction disabled={saving} onClick={() => void send(true)}>
							{m.DATA_RETENTION_CONFIRM_ACCEPT}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>

			{editing ? (
				<EnvironmentDialog
					env={editing}
					organisation={view.organisation}
					onClose={() => setEditing(null)}
					onSaved={(saved) => {
						update(() => saved);
						setEditing(null);
					}}
				/>
			) : null}
		</div>
	);
}

/**
 * SHIELD: sensitive-value reveal — which kinds of personal data keep their
 * original value (for an audited reveal) while the rest is masked. Card
 * numbers need the owner-level permission to turn on; one already on can be
 * turned off by anyone who may edit.
 */
function KeptKinds({ value, saved, disabled, canKeepSecrets, onChange }: { value: PersonalKind[]; saved: PersonalKind[]; disabled: boolean; canKeepSecrets: boolean; onChange: (kinds: PersonalKind[]) => void }) {
	const m = getMessage();
	const toggle = (kind: PersonalKind, on: boolean) => onChange(PERSONAL_KINDS.filter((k) => (k === kind ? on : value.includes(k))));
	return (
		<fieldset className="space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
			<legend className="px-1 text-sm font-medium text-stone-800 dark:text-stone-200">{m.DATA_RETENTION_KEEP_KINDS}</legend>
			<p className={HELP}>{m.DATA_RETENTION_KEEP_KINDS_HELP}</p>
			<div className="grid gap-2 sm:grid-cols-2">
				{PERSONAL_KINDS.map((kind) => {
					const locked = isSecretKind(kind) && !canKeepSecrets && !saved.includes(kind);
					return (
						<label key={kind} className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
							<input type="checkbox" className="h-4 w-4" checked={value.includes(kind)} disabled={disabled || locked} onChange={(e) => toggle(kind, e.target.checked)} />
							{m.SENSITIVE_REVEAL_KIND_LABELS[kind]}
							{locked ? <span className={HELP}>({m.DATA_RETENTION_KEEP_SECRETS_OWNER})</span> : null}
						</label>
					);
				})}
			</div>
			{value.some(isSecretKind) ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.DATA_RETENTION_KEEP_SECRETS_WARNING}</p> : null}
		</fieldset>
	);
}

const FOLLOW = "";

function EnvironmentDialog({ env, organisation, onClose, onSaved }: { env: EnvironmentRow; organisation: Settings; onClose: () => void; onSaved: (view: View) => void }) {
	const m = getMessage();
	const text = labels(m);
	const [override, setOverride] = useState<DataRetentionOverride>({ ...env.override });
	const [saving, setSaving] = useState(false);

	const save = async (next: DataRetentionOverride) => {
		setSaving(true);
		try {
			const saved = await alertsApi<View>(`/api/data-retention/environments/${encodeURIComponent(env.databaseConfigId)}`, {
				method: "PUT",
				body: JSON.stringify({ override: next }),
			});
			toast.success(m.DATA_RETENTION_SAVED);
			onSaved(saved);
		} catch (err) {
			toast.error(err instanceof AlertsApiError ? err.message : m.DATA_RETENTION_SAVE_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{m.DATA_RETENTION_ENVIRONMENT_DIALOG_TITLE(env.name)}</DialogTitle>
				</DialogHeader>
				<p className={HELP}>{m.DATA_RETENTION_ENVIRONMENTS_HELP}</p>
				<div className="space-y-3">
					{RETENTION_KEYS.map((key) => {
						// Only the stricter value can be chosen: off for a store switch the
						// organisation has on, on for masking the organisation has off.
						const stricter = isStoreKey(key) ? false : true;
						// SHIELD: sensitive-value reveal — masking every kind is stricter than keeping some.
						const possible = organisation[key] !== stricter || (key === "maskPii" && keptKinds(organisation).length > 0);
						const value = override[key];
						return (
							<div key={key} className="flex items-center justify-between gap-4 text-sm">
								<label htmlFor={`env-${key}`} className="text-stone-800 dark:text-stone-200">
									{text[key][0]}
								</label>
								<select
									id={`env-${key}`}
									className={cn(SELECT_CLASSES, "w-56")}
									value={value === undefined ? FOLLOW : String(value)}
									disabled={!possible || saving}
									onChange={(e) =>
										setOverride((o) => {
											const next = { ...o };
											if (e.target.value === FOLLOW) delete next[key];
											else next[key] = e.target.value === "true";
											return next;
										})
									}
								>
									<option value={FOLLOW}>
										{m.DATA_RETENTION_INHERITS} ({organisation[key] ? m.DATA_RETENTION_ON : m.DATA_RETENTION_OFF})
									</option>
									{possible ? <option value={String(stricter)}>{stricter ? m.DATA_RETENTION_ON : m.DATA_RETENTION_OFF}</option> : null}
								</select>
							</div>
						);
					})}
				</div>
				<DialogFooter className="gap-2">
					<Button variant="outline" disabled={saving} onClick={() => void save({})}>
						{m.DATA_RETENTION_RESET_ENVIRONMENT}
					</Button>
					<Button disabled={saving} onClick={() => void save(override)}>
						{saving ? m.DATA_RETENTION_SAVING : m.DATA_RETENTION_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
