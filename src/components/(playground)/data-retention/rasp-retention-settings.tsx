"use client";

/**
 * SHIELD: Settings → Data retention → Runtime protection data. How long the
 * organisation keeps apps' exploit attempts, reported packages and
 * matched-input snippets (snippets at most 30 days), and each environment's
 * shorter periods. Shortening first asks the server what it would remove (a
 * 409 listing the environments), shows it and applies only once confirmed.
 * The server checks the permission and the narrowing rule and removes the
 * older rows; this screen only presents it.
 */

import { useState } from "react";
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
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { RASP_RETENTION_KINDS, type RaspRetention, type RaspRetentionDays, type RaspRetentionKind } from "@/lib/platform/retention/rasp-retention";
import { getRequestHeaders } from "@/utils/api";

export type RaspRetentionEnvironmentView = { databaseConfigId: string; name: string; projectName: string | null; override: RaspRetention | null; effective: RaspRetentionDays };
export type RaspRetentionView = {
	organisation: RaspRetention;
	organisationDays: RaspRetentionDays;
	defaults: RaspRetentionDays;
	max: RaspRetentionDays;
	environments: RaspRetentionEnvironmentView[];
};

type PreviewRow = { databaseConfigId: string; name: string; projectName: string | null; before: RaspRetentionDays; after: RaspRetentionDays; shortened: Partial<RaspRetentionDays> };
type Pending = { url: string; body: Record<string, unknown>; rows: PreviewRow[] };
type Purged = { status: string };
type Draft = Record<RaspRetentionKind, string>;

const SECTION = "space-y-4 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
const HEADING = "text-sm font-semibold text-stone-900 dark:text-stone-100";
const HELP = "text-xs text-stone-500 dark:text-stone-400";

const envName = (env: { name: string; projectName: string | null }) => (env.projectName ? `${env.projectName} / ${env.name}` : env.name);
const draftOf = (value: RaspRetention | null): Draft => ({
	events: value?.events ? String(value.events) : "",
	components: value?.components ? String(value.components) : "",
	snippets: value?.snippets ? String(value.snippets) : "",
});
const bodyOf = (draft: Draft): Record<RaspRetentionKind, number | null> => ({
	events: draft.events.trim() ? Number(draft.events) : null,
	components: draft.components.trim() ? Number(draft.components) : null,
	snippets: draft.snippets.trim() ? Number(draft.snippets) : null,
});

async function put<T>(url: string, body: Record<string, unknown>): Promise<{ status: number; data?: T; err?: string; preview?: { environments: PreviewRow[] } }> {
	const response = await fetch(url, { method: "PUT", cache: "no-store", headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body) });
	const json = (await response.json().catch(() => ({}))) as { data?: T; err?: string; preview?: { environments: PreviewRow[] } };
	return { status: response.status, ...json };
}

function PeriodFields({ idPrefix, draft, setDraft, placeholders, max, disabled }: { idPrefix: string; draft: Draft; setDraft: (d: Draft) => void; placeholders: RaspRetentionDays; max: RaspRetentionDays; disabled: boolean }) {
	const m = getMessage();
	return (
		<div className="grid gap-3 sm:grid-cols-3">
			{RASP_RETENTION_KINDS.map((kind) => (
				<div key={kind} className="space-y-1">
					<label htmlFor={`${idPrefix}-${kind}`} className="text-xs font-medium text-stone-700 dark:text-stone-300">
						{m.RASP_RETENTION_KIND_LABELS[kind]}
					</label>
					<Input
						id={`${idPrefix}-${kind}`}
						type="number"
						inputMode="numeric"
						min={1}
						max={max[kind]}
						placeholder={m.RASP_RETENTION_DAYS_PLACEHOLDER(placeholders[kind])}
						value={draft[kind]}
						disabled={disabled}
						onChange={(e) => setDraft({ ...draft, [kind]: e.target.value })}
					/>
				</div>
			))}
		</div>
	);
}

export default function RaspRetentionSettings<V extends { raspRetention: RaspRetentionView }>({ view, canEdit, onSaved }: { view: V; canEdit: boolean; onSaved: (view: V) => void }) {
	const m = getMessage();
	const rasp = view.raspRetention;
	const [draft, setDraft] = useState<Draft>(draftOf(rasp.organisation));
	const [busy, setBusy] = useState(false);
	const [pending, setPending] = useState<Pending | null>(null);
	const [editing, setEditing] = useState<string | null>(null);
	const [envDraft, setEnvDraft] = useState<Draft>(draftOf(null));

	const finish = (data: V & { purged?: Purged[] }) => {
		if (data.purged?.some((p) => p.status === "failed" || p.status === "busy")) toast.warning(m.RASP_RETENTION_PURGE_PARTIAL);
		else toast.success(m.RASP_RETENTION_SAVED);
		setDraft(draftOf(data.raspRetention.organisation));
		setEditing(null);
		onSaved(data);
	};

	const request = async (url: string, body: Record<string, unknown>) => {
		setBusy(true);
		try {
			const res = await put<V & { purged?: Purged[] }>(url, body);
			if (res.status === 409 && res.preview) setPending({ url, body, rows: res.preview.environments });
			else if (res.status >= 200 && res.status < 300 && res.data) finish(res.data);
			else toast.error(res.err || m.RASP_RETENTION_SAVE_FAILED);
		} catch {
			toast.error(m.RASP_RETENTION_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const confirm = async () => {
		if (!pending) return;
		const { url, body } = pending;
		setPending(null);
		await request(url, { ...body, confirm: true });
	};

	return (
		<section id="rasp-retention" className={SECTION} aria-labelledby="retention-rasp">
			<div className="space-y-1">
				<h2 id="retention-rasp" className={HEADING}>
					{m.RASP_RETENTION_HEADING}
				</h2>
				<p className={HELP}>{m.RASP_RETENTION_HELP}</p>
				<p className="text-sm text-stone-800 dark:text-stone-200">{m.RASP_RETENTION_ORGANISATION(rasp.organisationDays.events, rasp.organisationDays.components, rasp.organisationDays.snippets)}</p>
			</div>

			<PeriodFields idPrefix="rasp-retention-org" draft={draft} setDraft={setDraft} placeholders={rasp.defaults} max={rasp.max} disabled={!canEdit || busy} />
			{canEdit ? (
				<Button size="sm" disabled={busy} onClick={() => void request("/api/data-retention/rasp-retention", bodyOf(draft))}>
					{m.RASP_RETENTION_SAVE}
				</Button>
			) : (
				<p className={HELP}>{m.DATA_RETENTION_READ_ONLY}</p>
			)}

			{rasp.environments.length ? (
				<ul className="divide-y divide-stone-200 dark:divide-stone-800">
					{rasp.environments.map((env) => (
						<li key={env.databaseConfigId} className="space-y-2 py-2 text-sm">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="min-w-0">
									<p className="truncate font-medium text-stone-800 dark:text-stone-200">{envName(env)}</p>
									<p className={HELP}>
										{m.RASP_RETENTION_ENV_EFFECTIVE(env.effective.events, env.effective.components, env.effective.snippets)}
										{env.override ? ` (${m.LOG_RETENTION_ENV_NARROWED})` : ""}
									</p>
								</div>
								{canEdit && editing !== env.databaseConfigId ? (
									<Button
										size="sm"
										variant="outline"
										disabled={busy}
										onClick={() => {
											setEnvDraft(draftOf(env.override));
											setEditing(env.databaseConfigId);
										}}
									>
										{m.RASP_RETENTION_ENV_EDIT}
									</Button>
								) : null}
							</div>
							{editing === env.databaseConfigId ? (
								<div className="space-y-2">
									<PeriodFields idPrefix={`rasp-retention-${env.databaseConfigId}`} draft={envDraft} setDraft={setEnvDraft} placeholders={rasp.organisationDays} max={rasp.organisationDays} disabled={busy} />
									<div className="flex gap-2">
										<Button size="sm" disabled={busy} onClick={() => void request(`/api/data-retention/environments/${encodeURIComponent(env.databaseConfigId)}/rasp-retention`, bodyOf(envDraft))}>
											{m.LOG_RETENTION_ENV_APPLY}
										</Button>
										<Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>
											{m.DATA_RETENTION_CANCEL}
										</Button>
									</div>
								</div>
							) : null}
						</li>
					))}
				</ul>
			) : null}

			<AlertDialog open={pending !== null} onOpenChange={(open) => !open && !busy && setPending(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.RASP_RETENTION_CONFIRM_TITLE}</AlertDialogTitle>
						<AlertDialogDescription>{m.RASP_RETENTION_CONFIRM_BODY}</AlertDialogDescription>
					</AlertDialogHeader>
					<ul className="max-h-48 space-y-1 overflow-y-auto text-xs text-stone-700 dark:text-stone-300">
						{pending?.rows.map((row) => (
							<li key={row.databaseConfigId} className="flex flex-wrap justify-between gap-2">
								<span className="truncate">{envName(row)}</span>
								<span>
									{(Object.keys(row.shortened) as RaspRetentionKind[]).map((kind) => m.RASP_RETENTION_SHORTENED(m.RASP_RETENTION_KIND_LABELS[kind], row.before[kind], row.after[kind])).join(" · ")}
								</span>
							</li>
						))}
					</ul>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={busy}>{m.DATA_RETENTION_CANCEL}</AlertDialogCancel>
						<AlertDialogAction disabled={busy} onClick={() => void confirm()}>
							{m.RASP_RETENTION_CONFIRM_ACCEPT}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</section>
	);
}
