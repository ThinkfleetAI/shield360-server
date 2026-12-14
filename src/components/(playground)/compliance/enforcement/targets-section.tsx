"use client";

/**
 * SHIELD: policy targeting — Compliance → Policies → People and groups. The
 * enforcement policy for a directory group (SCIM) or one person, on top of
 * the policy the rest of the page edits. Each target is saved on its own,
 * through change control like the rest of the page. Nothing here decides what
 * may be changed: the route checks permissions and validates everything.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, User, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Failed, Forbidden, Loading } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { AI_TOOL_ACTIONS, AI_TOOLS_DEFAULT, AI_WEB_VENDORS } from "@/lib/platform/collector/ai-guard";
import { type EnforcementSettings, type EnforcementValue, CHANNEL_ACTIONS, type SensitiveLayer, aiToolKey, sensitiveKey } from "@/lib/platform/collector/enforcement-settings";
import { type TargetKind, targetPersonKey } from "@/lib/platform/collector/enforcement-targets";
import { modeLabel } from "@/lib/platform/collector/policy-overview";
import { CELL_SELECT, HINT, SECTION } from "@/components/(playground)/compliance/enforcement/controls";
import { getRequestHeaders } from "@/utils/api";
// SHIELD: change control — the change comment, and a save that waits for approval.
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { commentModeOf, notifyChangeControl, useChangeControl } from "@/components/(playground)/compliance/change-control/api";
import { ChangeCommentField, commentMissing } from "@/components/(playground)/compliance/change-control/parts";

export const TARGETS_URL = "/api/compliance/enforcement-policy/targets";

type TargetView = { kind: TargetKind; key: string; label: string; overrides: EnforcementSettings; updatedAt: string | null; missing: boolean };
type GroupView = { id: string; displayName: string; members: number };
type TargetsView = { targets: TargetView[]; groups: GroupView[]; maxTargets: number; canEdit: boolean };
type Load = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: TargetsView };

class TargetsApiError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

async function targetsApi(init?: RequestInit): Promise<TargetsView & { submittedForApproval?: boolean }> {
	const response = await fetch(TARGETS_URL, { ...init, cache: "no-store", headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined) });
	const body = (await response.json().catch(() => ({}))) as TargetsView & { err?: string; submittedForApproval?: boolean };
	if (!response.ok) throw new TargetsApiError(body.err || getMessage().ENFORCEMENT_TARGET_LOAD_FAILED, response.status);
	return body;
}

const INHERIT = "";

const CHANNELS: { layer: SensitiveLayer; label: () => string }[] = [
	{ layer: "all", label: () => getMessage().ENFORCEMENT_TARGETS_CHANNEL_ALL },
	{ layer: "browser", label: () => getMessage().ENFORCEMENT_TARGETS_CHANNEL_BROWSER },
	{ layer: "proxy", label: () => getMessage().ENFORCEMENT_TARGETS_CHANNEL_PROXY },
	{ layer: "coding_agents", label: () => getMessage().ENFORCEMENT_TARGETS_CHANNEL_CODING },
];

const LEVELS = ["off", "warn", "block"] as const;

/** The keys the editor shows; any other key a target holds is kept as it is. */
function editorKeys(): string[] {
	return [
		aiToolKey(AI_TOOLS_DEFAULT),
		...AI_WEB_VENDORS.map(aiToolKey),
		...CHANNELS.map((c) => sensitiveKey(c.layer, "default")),
		"aiWarnOverride",
		"approvedModelsMode",
		"fileUploadUninspectable",
		"injectionMode",
	];
}

function SettingSelect({
	label,
	value,
	options,
	onChange,
	disabled,
}: {
	label: string;
	value: EnforcementValue | undefined;
	options: { value: string; label: string }[];
	onChange: (value: string) => void;
	disabled?: boolean;
}) {
	const m = getMessage();
	const current = value === undefined ? INHERIT : String(value);
	return (
		<label className="flex items-center justify-between gap-3 py-1 text-sm text-stone-700 dark:text-stone-300">
			<span>{label}</span>
			<select aria-label={label} className={`${CELL_SELECT} max-w-48`} value={current} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
				<option value={INHERIT}>{m.ENFORCEMENT_TARGETS_INHERIT}</option>
				{options.map((o) => (
					<option key={o.value} value={o.value}>
						{o.label}
					</option>
				))}
			</select>
		</label>
	);
}

type Editing = { kind: TargetKind; key: string; label: string; overrides: EnforcementSettings; isNew: boolean };

function TargetEditor({
	editing,
	groups,
	taken,
	onClose,
	onSaved,
}: {
	editing: Editing;
	groups: GroupView[];
	taken: Set<string>;
	onClose: () => void;
	onSaved: (data: TargetsView) => void;
}) {
	const m = getMessage();
	const [control] = useChangeControl();
	const commentMode = commentModeOf(control);
	const [kind] = useState<TargetKind>(editing.kind);
	const [key, setKey] = useState(editing.key);
	const [draft, setDraft] = useState<EnforcementSettings>({ ...editing.overrides });
	const [comment, setComment] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");

	const shown = useMemo(() => new Set(editorKeys()), []);
	const otherKeys = Object.keys(draft).filter((k) => !shown.has(k)).length;
	const set = (settingKey: string, value: string, parse: (v: string) => EnforcementValue = (v) => v) => {
		setDraft((current) => {
			const next = { ...current };
			if (value === INHERIT) delete next[settingKey];
			else next[settingKey] = parse(value);
			return next;
		});
	};

	const groupOptions = groups.filter((g) => !editing.isNew || !taken.has(`group:${g.id}`));
	const personKey = kind === "person" ? targetPersonKey(key) : key;
	const duplicate = editing.isNew && !!personKey && taken.has(`${kind}:${personKey}`);
	const nothing = !Object.keys(draft).length;
	const blocked = !personKey || duplicate || nothing || commentMissing(commentMode, comment) || saving;

	const save = async () => {
		setSaving(true);
		setError("");
		try {
			// A person keeps the name they were added under; the server keys it.
			const named = kind === "person" ? (editing.isNew ? key.trim() : editing.label) : key;
			const body: Record<string, unknown> = { kind, key: named, overrides: draft };
			if (comment.trim()) body[CHANGE_COMMENT_FIELD] = comment.trim();
			const data = await targetsApi({ method: "PUT", body: JSON.stringify(body) });
			notifyChangeControl();
			if (data.submittedForApproval) {
				toast.success(m.CHANGE_SUBMITTED_TOAST);
				onClose();
				return;
			}
			toast.success(m.ENFORCEMENT_TARGETS_SAVED);
			onSaved(data);
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : m.OPERATION_FAILED);
		} finally {
			setSaving(false);
		}
	};

	const actionOptions = (layer: SensitiveLayer) => CHANNEL_ACTIONS[layer].map((a) => ({ value: a, label: modeLabel(a) }));
	const toolOptions = AI_TOOL_ACTIONS.map((a) => ({ value: a, label: modeLabel(a) }));
	const levelOptions = LEVELS.map((l) => ({ value: l, label: modeLabel(l) }));

	return (
		<Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
			<DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{editing.isNew ? m.ENFORCEMENT_TARGETS_DIALOG_NEW : m.ENFORCEMENT_TARGETS_DIALOG_TITLE(editing.label)}</DialogTitle>
					<DialogDescription>{m.ENFORCEMENT_TARGETS_DIALOG_HINT}</DialogDescription>
				</DialogHeader>
				{editing.isNew ? (
					kind === "group" ? (
						<label className="block space-y-1 text-xs font-medium text-stone-600 dark:text-stone-300">
							<span>{m.ENFORCEMENT_TARGETS_GROUP_LABEL}</span>
							<select aria-label={m.ENFORCEMENT_TARGETS_GROUP_LABEL} className={`${CELL_SELECT} w-full`} value={key} onChange={(e) => setKey(e.target.value)}>
								<option value="">{m.ENFORCEMENT_TARGETS_GROUP_PLACEHOLDER}</option>
								{groupOptions.map((g) => (
									<option key={g.id} value={g.id}>
										{`${g.displayName} (${m.ENFORCEMENT_TARGETS_GROUP_MEMBERS(g.members)})`}
									</option>
								))}
							</select>
						</label>
					) : (
						<label className="block space-y-1 text-xs font-medium text-stone-600 dark:text-stone-300">
							<span>{m.ENFORCEMENT_TARGETS_PERSON_LABEL}</span>
							<Input value={key} maxLength={256} placeholder={m.ENFORCEMENT_TARGETS_PERSON_PLACEHOLDER} onChange={(e) => setKey(e.target.value)} />
							<span className={`block font-normal ${HINT}`}>{m.ENFORCEMENT_TARGETS_PERSON_HINT}</span>
						</label>
					)
				) : null}
				<div className="space-y-3">
					<fieldset className="space-y-0.5">
						<legend className="text-xs font-semibold text-stone-900 dark:text-stone-100">{m.ENFORCEMENT_TARGETS_SECTION_TOOLS}</legend>
						<SettingSelect label={m.ENFORCEMENT_TARGETS_TOOL_DEFAULT} value={draft[aiToolKey(AI_TOOLS_DEFAULT)]} options={toolOptions} onChange={(v) => set(aiToolKey(AI_TOOLS_DEFAULT), v)} disabled={saving} />
						{AI_WEB_VENDORS.map((vendor) => (
							<SettingSelect
								key={vendor}
								label={m.COLLECTOR_POLICY_AI_VENDOR_LABELS[vendor] || vendor}
								value={draft[aiToolKey(vendor)]}
								options={toolOptions}
								onChange={(v) => set(aiToolKey(vendor), v)}
								disabled={saving}
							/>
						))}
					</fieldset>
					<fieldset className="space-y-0.5">
						<legend className="text-xs font-semibold text-stone-900 dark:text-stone-100">{m.ENFORCEMENT_TARGETS_SECTION_SENSITIVE}</legend>
						{CHANNELS.map((c) => (
							<SettingSelect
								key={c.layer}
								label={c.label()}
								value={draft[sensitiveKey(c.layer, "default")]}
								options={actionOptions(c.layer)}
								onChange={(v) => set(sensitiveKey(c.layer, "default"), v)}
								disabled={saving}
							/>
						))}
					</fieldset>
					<fieldset className="space-y-0.5">
						<legend className="text-xs font-semibold text-stone-900 dark:text-stone-100">{m.ENFORCEMENT_TARGETS_SECTION_OTHER}</legend>
						<SettingSelect
							label={m.ENFORCEMENT_TARGETS_WARN_OVERRIDE}
							value={draft.aiWarnOverride}
							options={[
								{ value: "true", label: m.CENTRAL_POLICY_ON },
								{ value: "false", label: m.CENTRAL_POLICY_OFF },
							]}
							onChange={(v) => set("aiWarnOverride", v, (x) => x === "true")}
							disabled={saving}
						/>
						<SettingSelect label={m.ENFORCEMENT_TARGETS_APPROVED_MODELS} value={draft.approvedModelsMode} options={levelOptions} onChange={(v) => set("approvedModelsMode", v)} disabled={saving} />
						<SettingSelect label={m.ENFORCEMENT_TARGETS_UPLOAD_UNINSPECTABLE} value={draft.fileUploadUninspectable} options={levelOptions} onChange={(v) => set("fileUploadUninspectable", v)} disabled={saving} />
						<SettingSelect label={m.ENFORCEMENT_TARGETS_INJECTION} value={draft.injectionMode} options={levelOptions} onChange={(v) => set("injectionMode", v)} disabled={saving} />
					</fieldset>
					{otherKeys ? <p className={HINT}>{m.ENFORCEMENT_TARGETS_OTHER_KEYS(otherKeys)}</p> : null}
				</div>
				<ChangeCommentField mode={commentMode} value={comment} onChange={setComment} disabled={saving} />
				{nothing ? <p className={HINT}>{m.ENFORCEMENT_TARGETS_NOTHING_SET}</p> : null}
				{error ? (
					<p role="alert" className="text-xs text-red-700 dark:text-red-400">
						{error}
					</p>
				) : null}
				<DialogFooter className="gap-2">
					<Button variant="outline" disabled={saving} onClick={onClose}>
						{m.ENFORCEMENT_TARGETS_CANCEL}
					</Button>
					<Button disabled={blocked} onClick={() => void save()}>
						{saving ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
						{m.ENFORCEMENT_TARGETS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function RemoveDialog({ target, onClose, onRemoved }: { target: TargetView; onClose: () => void; onRemoved: (data: TargetsView) => void }) {
	const m = getMessage();
	const [control] = useChangeControl();
	const commentMode = commentModeOf(control);
	const [comment, setComment] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const remove = async () => {
		setSaving(true);
		setError("");
		try {
			const body: Record<string, unknown> = { kind: target.kind, key: target.key };
			if (comment.trim()) body[CHANGE_COMMENT_FIELD] = comment.trim();
			const data = await targetsApi({ method: "DELETE", body: JSON.stringify(body) });
			notifyChangeControl();
			if (data.submittedForApproval) toast.success(m.CHANGE_SUBMITTED_TOAST);
			else {
				toast.success(m.ENFORCEMENT_TARGETS_REMOVED);
				onRemoved(data);
			}
			onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : m.OPERATION_FAILED);
		} finally {
			setSaving(false);
		}
	};
	return (
		<Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
			<DialogContent className="max-w-md">
				<DialogHeader>
					<DialogTitle>{m.ENFORCEMENT_TARGETS_REMOVE}</DialogTitle>
					<DialogDescription>{m.ENFORCEMENT_TARGETS_REMOVE_CONFIRM(target.label)}</DialogDescription>
				</DialogHeader>
				<ChangeCommentField mode={commentMode} value={comment} onChange={setComment} disabled={saving} />
				{error ? (
					<p role="alert" className="text-xs text-red-700 dark:text-red-400">
						{error}
					</p>
				) : null}
				<DialogFooter className="gap-2">
					<Button variant="outline" disabled={saving} onClick={onClose}>
						{m.ENFORCEMENT_TARGETS_CANCEL}
					</Button>
					<Button variant="destructive" disabled={saving || commentMissing(commentMode, comment)} onClick={() => void remove()}>
						{saving ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
						{m.ENFORCEMENT_TARGETS_REMOVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export default function TargetsSection() {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [editing, setEditing] = useState<Editing | null>(null);
	const [removing, setRemoving] = useState<TargetView | null>(null);

	const reload = useCallback(() => {
		setLoad({ state: "loading" });
		targetsApi()
			.then((data) => setLoad({ state: "ready", data }))
			.catch((err) => {
				const message = err instanceof Error ? err.message : m.ENFORCEMENT_TARGET_LOAD_FAILED;
				setLoad(err instanceof TargetsApiError && err.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [m]);
	useEffect(() => reload(), [reload]);

	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;

	const { targets, groups, canEdit, maxTargets } = load.data;
	const taken = new Set(targets.map((t) => `${t.kind}:${t.key}`));
	const full = targets.length >= maxTargets;
	const ready = (data: TargetsView) => setLoad({ state: "ready", data });

	return (
		<section className={SECTION} data-testid="policy-targets">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="space-y-1">
					<p className={HINT}>{m.ENFORCEMENT_TARGETS_HELP}</p>
					<p className={HINT}>{m.ENFORCEMENT_TARGETS_WHERE}</p>
				</div>
				<div className="flex flex-wrap gap-2">
					<Button
						size="sm"
						variant="outline"
						disabled={!canEdit || full || !groups.length}
						onClick={() => setEditing({ kind: "group", key: "", label: "", overrides: {}, isNew: true })}
					>
						<Users className="mr-1.5 size-3.5" aria-hidden />
						{m.ENFORCEMENT_TARGETS_ADD_GROUP}
					</Button>
					<Button size="sm" variant="outline" disabled={!canEdit || full} onClick={() => setEditing({ kind: "person", key: "", label: "", overrides: {}, isNew: true })}>
						<User className="mr-1.5 size-3.5" aria-hidden />
						{m.ENFORCEMENT_TARGETS_ADD_PERSON}
					</Button>
				</div>
			</div>
			{!groups.length ? <p className={`mt-2 ${HINT}`}>{m.ENFORCEMENT_TARGETS_NO_DIRECTORY}</p> : null}
			{!canEdit ? <p className="mt-2 text-xs text-stone-600 dark:text-stone-300">{m.CENTRAL_POLICY_READ_ONLY}</p> : null}
			{targets.length === 0 ? (
				<p className="mt-3 text-sm text-stone-600 dark:text-stone-300">{m.ENFORCEMENT_TARGETS_EMPTY}</p>
			) : (
				<ul className="mt-3 divide-y divide-stone-200 dark:divide-stone-800">
					{targets.map((t) => (
						<li key={`${t.kind}:${t.key}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
							<div className="flex min-w-0 items-center gap-2">
								{t.kind === "group" ? <Users className="size-4 shrink-0 text-stone-500" aria-hidden /> : <User className="size-4 shrink-0 text-stone-500" aria-hidden />}
								<span className="sr-only">{t.kind === "group" ? m.ENFORCEMENT_TARGETS_KIND_GROUP : m.ENFORCEMENT_TARGETS_KIND_PERSON}</span>
								<span className="truncate text-sm font-medium text-stone-900 dark:text-stone-100">{t.label || t.key}</span>
								<span className={HINT}>{m.ENFORCEMENT_TARGETS_SETTINGS_COUNT(Object.keys(t.overrides).length)}</span>
								{t.missing ? <span className="text-xs text-amber-700 dark:text-amber-400">{m.ENFORCEMENT_TARGETS_MISSING}</span> : null}
							</div>
							<div className="flex gap-2">
								<Button size="sm" variant="ghost" disabled={!canEdit || t.missing} onClick={() => setEditing({ kind: t.kind, key: t.key, label: t.label || t.key, overrides: t.overrides, isNew: false })}>
									{m.ENFORCEMENT_TARGETS_EDIT}
								</Button>
								<Button size="sm" variant="ghost" disabled={!canEdit} onClick={() => setRemoving(t)}>
									{m.ENFORCEMENT_TARGETS_REMOVE}
								</Button>
							</div>
						</li>
					))}
				</ul>
			)}
			{editing ? <TargetEditor editing={editing} groups={groups} taken={taken} onClose={() => setEditing(null)} onSaved={ready} /> : null}
			{removing ? <RemoveDialog target={removing} onClose={() => setRemoving(null)} onRemoved={ready} /> : null}
		</section>
	);
}
