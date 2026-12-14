"use client";

/**
 * SHIELD: Settings → Data retention → Request and response contents. Whether
 * Shield360 keeps what is sent through Shield360 Edge (method, full path,
 * headers, bodies and the response), and whether the credentials in it go to
 * the encrypted credential store. Off by default. Presentation only: the
 * server checks the permissions (changing what is stored, and the owner-level
 * "Store captured credentials"), that an environment only captures less, and
 * applies the setting at ingest whatever any client sends.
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
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import {
	CAPTURE_MODES,
	type CaptureKey,
	type CaptureMode,
	type ContentCaptureOverride,
	type ContentCaptureSettings,
	effectiveCapture,
	widenedCaptureKeys,
} from "@/lib/platform/capture/model";
import { alertsApi, AlertsApiError, SELECT_CLASSES } from "../alerts/parts";
import { cn } from "@/lib/utils";

export type ContentCaptureView = {
	organisation: ContentCaptureSettings;
	environments: { databaseConfigId: string; name: string; projectName: string | null; override: ContentCaptureOverride; effective: ContentCaptureSettings }[];
	canKeepCredentials: boolean;
	defaults: ContentCaptureSettings;
	maxBodyBytes: number;
	maxCredentialDays: number;
};

const SECTION = "space-y-4 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
const HEADING = "text-sm font-semibold text-stone-900 dark:text-stone-100";
const HELP = "text-xs text-stone-500 dark:text-stone-400";
const LABEL = "text-sm font-medium text-stone-800 dark:text-stone-200";
const INPUT =
	"h-8 w-24 rounded-sm border border-stone-200 bg-white px-2 text-sm text-stone-800 disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200";
const WARNING = "rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300";
const rank = (mode: CaptureMode) => CAPTURE_MODES.indexOf(mode);

type Confirm = { keys: CaptureKey[]; run: () => Promise<void> };

export default function ContentCaptureSettingsSection<V extends { contentCapture: ContentCaptureView }>({
	view,
	canEdit,
	onSaved,
}: {
	view: V;
	canEdit: boolean;
	onSaved: (saved: V) => void;
}) {
	const m = getMessage();
	const c = view.contentCapture;
	const [draft, setDraft] = useState<ContentCaptureSettings>({ ...c.organisation });
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [confirm, setConfirm] = useState<Confirm | null>(null);

	useEffect(() => setDraft({ ...c.organisation }), [c.organisation]);

	const put = async (url: string, body: Record<string, unknown>) => {
		setSaving(true);
		setError(null);
		try {
			const saved = await alertsApi<V>(url, { method: "PUT", body: JSON.stringify(body) });
			onSaved(saved);
			toast.success(m.CONTENT_CAPTURE_SAVED);
		} catch (err) {
			const message = err instanceof AlertsApiError ? err.message : m.CONTENT_CAPTURE_SAVE_FAILED;
			setError(message);
			toast.error(message);
		} finally {
			setSaving(false);
			setConfirm(null);
		}
	};

	const dirty = (Object.keys(draft) as CaptureKey[]).some((k) => draft[k] !== c.organisation[k]);
	const saveOrganisation = () => {
		const run = (confirmed: boolean) => put("/api/data-retention/content-capture", { settings: draft, confirm: confirmed });
		const keys = widenedCaptureKeys(c.organisation, draft);
		if (keys.length) setConfirm({ keys, run: () => run(true) });
		else void run(false);
	};

	const saveEnvironment = (env: ContentCaptureView["environments"][number], override: ContentCaptureOverride) => {
		const run = (confirmed: boolean) => put(`/api/data-retention/environments/${encodeURIComponent(env.databaseConfigId)}/content-capture`, { override, confirm: confirmed });
		// Following the organization again can widen what this environment captures.
		const keys = widenedCaptureKeys(env.effective, effectiveCapture(c.organisation, override));
		if (keys.length) setConfirm({ keys, run: () => run(true) });
		else void run(false);
	};

	const locked = !canEdit || saving;
	const credentialsLocked = locked || (!c.canKeepCredentials && !c.organisation.storeCredentials);
	const kb = (bytes: number) => Math.round(bytes / 1024);
	const capturing = draft.mode !== "off";

	return (
		<section id="content-capture" className={SECTION} aria-labelledby="retention-content-capture" data-testid="content-capture-settings">
			<div className="space-y-1">
				<h2 id="retention-content-capture" className={HEADING}>
					{m.CONTENT_CAPTURE_TITLE}
				</h2>
				<p className={HELP}>{m.CONTENT_CAPTURE_INTRO}</p>
				{c.organisation.mode === "off" ? <p className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.CONTENT_CAPTURE_OFF_BY_DEFAULT}</p> : null}
				<p className={HELP}>{m.CONTENT_CAPTURE_EDGE_ONLY}</p>
			</div>

			<div className="space-y-1">
				<label htmlFor="capture-mode" className={LABEL}>
					{m.CONTENT_CAPTURE_MODE}
				</label>
				<select id="capture-mode" className={cn(SELECT_CLASSES, "w-full sm:w-96")} value={draft.mode} disabled={locked} onChange={(e) => setDraft((d) => ({ ...d, mode: e.target.value as CaptureMode }))}>
					{CAPTURE_MODES.map((mode) => (
						<option key={mode} value={mode}>
							{m.CONTENT_CAPTURE_MODE_LABELS[mode]}
						</option>
					))}
				</select>
				<p className={HELP}>{m.CONTENT_CAPTURE_MODE_HELP[draft.mode]}</p>
			</div>

			{capturing ? (
				<div className="grid gap-4 sm:grid-cols-2">
					{draft.mode === "sampled" ? (
						<div className="space-y-1">
							<label htmlFor="capture-sample" className={LABEL}>
								{m.CONTENT_CAPTURE_SAMPLE}
							</label>
							<input
								id="capture-sample"
								type="number"
								min={1}
								max={100}
								className={INPUT}
								value={draft.samplePercent}
								disabled={locked}
								onChange={(e) => setDraft((d) => ({ ...d, samplePercent: Math.max(1, Math.min(100, Math.round(Number(e.target.value) || 1))) }))}
							/>
							<p className={HELP}>{m.CONTENT_CAPTURE_SAMPLE_HELP}</p>
						</div>
					) : null}
					<div className="space-y-1">
						<label htmlFor="capture-body" className={LABEL}>
							{m.CONTENT_CAPTURE_BODY_BYTES}
						</label>
						<input
							id="capture-body"
							type="number"
							min={0}
							max={kb(c.maxBodyBytes)}
							className={INPUT}
							value={kb(draft.bodyBytes)}
							disabled={locked}
							onChange={(e) => setDraft((d) => ({ ...d, bodyBytes: Math.max(0, Math.min(c.maxBodyBytes, Math.round(Number(e.target.value) || 0) * 1024)) }))}
						/>
						<p className={HELP}>{m.CONTENT_CAPTURE_BODY_BYTES_HELP(kb(c.maxBodyBytes))}</p>
					</div>
					<p className={`${HELP} sm:col-span-2`}>{m.CONTENT_CAPTURE_PII_NOTE}</p>
				</div>
			) : null}

			<div className="space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
				<div className="flex items-start justify-between gap-4">
					<div className="space-y-0.5">
						<label htmlFor="capture-credentials" className={LABEL}>
							{m.CONTENT_CAPTURE_STORE_CREDENTIALS}
						</label>
						<p className={HELP}>{m.CONTENT_CAPTURE_STORE_CREDENTIALS_HELP}</p>
					</div>
					<Switch
						id="capture-credentials"
						aria-label={m.CONTENT_CAPTURE_STORE_CREDENTIALS}
						checked={draft.storeCredentials}
						disabled={credentialsLocked || !capturing}
						onCheckedChange={(v) => setDraft((d) => ({ ...d, storeCredentials: v }))}
					/>
				</div>
				{!c.canKeepCredentials ? <p className={HELP}>{m.CONTENT_CAPTURE_KEEP_CREDENTIALS_OWNER}</p> : null}
				{draft.storeCredentials ? (
					<>
						<p className={WARNING} role="note" data-testid="credentials-warning">
							{m.CONTENT_CAPTURE_CREDENTIALS_WARNING}
						</p>
						<div className="space-y-1">
							<label htmlFor="capture-credential-days" className={LABEL}>
								{m.CONTENT_CAPTURE_CREDENTIAL_DAYS}
							</label>
							<input
								id="capture-credential-days"
								type="number"
								min={1}
								max={c.maxCredentialDays}
								className={INPUT}
								value={draft.credentialDays}
								disabled={locked}
								onChange={(e) => setDraft((d) => ({ ...d, credentialDays: Math.max(1, Math.min(c.maxCredentialDays, Math.round(Number(e.target.value) || 1))) }))}
							/>
							<p className={HELP}>{m.CONTENT_CAPTURE_CREDENTIAL_DAYS_HELP(c.maxCredentialDays, c.defaults.credentialDays)}</p>
						</div>
					</>
				) : null}
			</div>

			{error ? (
				<p role="alert" className="text-xs text-rose-700 dark:text-rose-400">
					{error}
				</p>
			) : null}

			{canEdit ? (
				<div className="flex justify-end">
					<Button onClick={saveOrganisation} disabled={!dirty || saving}>
						{saving ? m.CONTENT_CAPTURE_SAVING : m.CONTENT_CAPTURE_SAVE}
					</Button>
				</div>
			) : null}

			{c.environments.length && c.organisation.mode !== "off" ? (
				<div className="space-y-2">
					<h3 className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.CONTENT_CAPTURE_ENVIRONMENTS}</h3>
					<p className={HELP}>{m.CONTENT_CAPTURE_ENVIRONMENTS_HELP}</p>
					<ul className="divide-y divide-stone-200 dark:divide-stone-800">
						{c.environments.map((env) => (
							<li key={env.databaseConfigId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
								<div className="min-w-0">
									<p className="truncate font-medium text-stone-800 dark:text-stone-200">
										{env.projectName ? `${env.projectName} / ` : ""}
										{env.name}
									</p>
									<p className={HELP}>{m.CONTENT_CAPTURE_ENV_SUMMARY(m.CONTENT_CAPTURE_MODE_LABELS[env.effective.mode], env.effective.storeCredentials)}</p>
								</div>
								<div className="flex flex-wrap items-center gap-2">
									<select
										aria-label={m.CONTENT_CAPTURE_ENV_MODE(env.name)}
										className={SELECT_CLASSES}
										value={env.override.mode ?? ""}
										disabled={locked}
										onChange={(e) => saveEnvironment(env, { ...env.override, mode: e.target.value ? (e.target.value as CaptureMode) : undefined })}
									>
										<option value="">{m.CONTENT_CAPTURE_FOLLOW}</option>
										{CAPTURE_MODES.filter((mode) => rank(mode) < rank(c.organisation.mode)).map((mode) => (
											<option key={mode} value={mode}>
												{m.CONTENT_CAPTURE_MODE_LABELS[mode]}
											</option>
										))}
									</select>
									{c.organisation.storeCredentials ? (
										<label className="flex items-center gap-2 text-xs text-stone-700 dark:text-stone-300">
											<input
												type="checkbox"
												className="h-4 w-4"
												checked={env.override.storeCredentials === false}
												disabled={locked}
												onChange={(e) => saveEnvironment(env, { ...env.override, storeCredentials: e.target.checked ? false : undefined })}
											/>
											{m.CONTENT_CAPTURE_ENV_CREDENTIALS_OFF(env.name)}
										</label>
									) : null}
								</div>
							</li>
						))}
					</ul>
				</div>
			) : null}

			<AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.CONTENT_CAPTURE_CONFIRM_TITLE}</AlertDialogTitle>
						<AlertDialogDescription>{m.CONTENT_CAPTURE_CONFIRM_BODY}</AlertDialogDescription>
					</AlertDialogHeader>
					<ul className="list-disc space-y-1 pl-5 text-sm text-stone-700 dark:text-stone-300">
						{(confirm?.keys || []).map((key) => (
							<li key={key}>{m.CONTENT_CAPTURE_CONFIRM_ITEM[key]}</li>
						))}
					</ul>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={saving}>{m.CONTENT_CAPTURE_CANCEL}</AlertDialogCancel>
						<AlertDialogAction disabled={saving} onClick={() => void confirm?.run()}>
							{m.CONTENT_CAPTURE_CONFIRM_ACCEPT}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</section>
	);
}
