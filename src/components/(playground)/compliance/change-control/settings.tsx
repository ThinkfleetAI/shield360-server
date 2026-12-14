"use client";

/**
 * SHIELD: change control — the organisation's settings: approval, change
 * comments and the change freeze (window, reason, exceptions). Read-only for
 * anyone who cannot manage the organisation; the route checks again.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Panel } from "@/components/(playground)/compliance/parts";
import { Failed, Field, Forbidden, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { CHANGE_LIMITS, COMMENT_MODES, type CommentMode } from "@/lib/platform/change-control/types";
import { CHANGE_CONTROL_URL, ChangeApiError, type ChangeControlView, changeApi, notifyChangeControl, useChangeControl } from "./api";
import { cn } from "@/lib/utils";

type Draft = {
	requireApproval: boolean;
	commentMode: CommentMode;
	freezeEnabled: boolean;
	startsAt: string;
	endsAt: string;
	reason: string;
	exceptions: string[];
};

/** An ISO time as the value of a datetime-local input, in the viewer's zone. */
function localInput(iso: string | null): string {
	if (!iso) return "";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const isoOf = (local: string) => (local ? new Date(local).toISOString() : null);

function draftOf(view: ChangeControlView): Draft {
	const { settings } = view;
	return {
		requireApproval: settings.requireApproval,
		commentMode: settings.commentMode,
		freezeEnabled: settings.freeze.enabled,
		startsAt: localInput(settings.freeze.startsAt),
		endsAt: localInput(settings.freeze.endsAt),
		reason: settings.freeze.reason,
		exceptions: settings.freeze.exceptionUserIds,
	};
}

export default function ChangeControlSettingsPanel() {
	const m = getMessage();
	const [load, reload] = useChangeControl();
	const [draft, setDraft] = useState<Draft | null>(null);
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (load.state === "ready") setDraft(draftOf(load.data));
	}, [load]);

	if (load.state === "loading" || (load.state === "ready" && !draft)) return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message || m.CHANGE_LOAD_FAILED} onRetry={reload} />;
	const view = load.data;
	const d = draft!;
	const readOnly = !view.canManage;
	const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft({ ...d, [key]: value });

	const save = async () => {
		setSaving(true);
		try {
			await changeApi(CHANGE_CONTROL_URL, {
				method: "PUT",
				body: JSON.stringify({
					requireApproval: d.requireApproval,
					commentMode: d.commentMode,
					freeze: { enabled: d.freezeEnabled, startsAt: isoOf(d.startsAt), endsAt: isoOf(d.endsAt), reason: d.reason, exceptionUserIds: d.exceptions },
				}),
			});
			toast.success(m.CHANGE_SETTINGS_SAVED, { id: "change-control" });
			notifyChangeControl();
		} catch (err) {
			const message = err instanceof ChangeApiError && err.status === 402 ? m.CHANGE_SETTINGS_UPGRADE : err instanceof Error ? err.message : m.CHANGE_ACTION_FAILED;
			toast.error(message, { id: "change-control" });
		} finally {
			setSaving(false);
		}
	};

	const toggleException = (userId: string, on: boolean) => set("exceptions", on ? Array.from(new Set([...d.exceptions, userId])) : d.exceptions.filter((id) => id !== userId));

	return (
		<div className="space-y-4">
			{readOnly ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.CHANGE_SETTINGS_READ_ONLY}</p> : null}
			<Panel title={m.CHANGE_SETTINGS_TITLE}>
				<div className="space-y-4">
					<label className="flex items-start gap-3 text-sm text-stone-800 dark:text-stone-200">
						<Switch checked={d.requireApproval} disabled={readOnly} onCheckedChange={(v) => set("requireApproval", v)} />
						<span>
							{m.CHANGE_SETTINGS_APPROVAL}
							<span className="block text-xs text-stone-500 dark:text-stone-400">{m.CHANGE_SETTINGS_APPROVAL_HELP}</span>
						</span>
					</label>
					<Field label={m.CHANGE_SETTINGS_COMMENT} help={m.CHANGE_SETTINGS_COMMENT_HELP}>
						<select className={cn(SELECT_CLASSES, "w-56")} value={d.commentMode} disabled={readOnly} onChange={(e) => set("commentMode", e.target.value as CommentMode)}>
							{COMMENT_MODES.map((mode) => (
								<option key={mode} value={mode}>
									{m.CHANGE_COMMENT_MODE_LABELS[mode]}
								</option>
							))}
						</select>
					</Field>
				</div>
			</Panel>
			<Panel title={m.CHANGE_SETTINGS_FREEZE_TITLE}>
				<div className="space-y-4">
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.CHANGE_SETTINGS_FREEZE_HELP}</p>
					<label className="flex items-center gap-3 text-sm text-stone-800 dark:text-stone-200">
						<Switch checked={d.freezeEnabled} disabled={readOnly} onCheckedChange={(v) => set("freezeEnabled", v)} />
						{m.CHANGE_SETTINGS_FREEZE_ON}
					</label>
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.CHANGE_SETTINGS_FREEZE_STARTS}>
							<Input type="datetime-local" value={d.startsAt} disabled={readOnly} onChange={(e) => set("startsAt", e.target.value)} />
						</Field>
						<Field label={m.CHANGE_SETTINGS_FREEZE_ENDS}>
							<Input type="datetime-local" value={d.endsAt} disabled={readOnly} onChange={(e) => set("endsAt", e.target.value)} />
						</Field>
					</div>
					<Field label={m.CHANGE_SETTINGS_FREEZE_REASON}>
						<Textarea value={d.reason} rows={2} maxLength={CHANGE_LIMITS.maxFreezeReason} disabled={readOnly} onChange={(e) => set("reason", e.target.value)} />
					</Field>
					<Field label={m.CHANGE_SETTINGS_FREEZE_EXCEPTIONS}>
						{view.members?.length ? (
							<ul className="max-h-56 space-y-1 overflow-y-auto rounded-md border border-stone-200 p-2 dark:border-stone-800">
								{view.members.map((member) => (
									<li key={member.userId}>
										<label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
											<input
												type="checkbox"
												className="size-4 accent-stone-900 dark:accent-stone-100"
												checked={d.exceptions.includes(member.userId)}
												disabled={readOnly || d.exceptions.length >= CHANGE_LIMITS.maxExceptionUsers && !d.exceptions.includes(member.userId)}
												onChange={(e) => toggleException(member.userId, e.target.checked)}
											/>
											{member.name || member.email || member.userId}
											{member.name && member.email ? <span className="text-xs text-stone-500 dark:text-stone-400">{member.email}</span> : null}
										</label>
									</li>
								))}
							</ul>
						) : (
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.CHANGE_SETTINGS_NO_MEMBERS}</p>
						)}
					</Field>
				</div>
			</Panel>
			{!readOnly ? (
				<div className="flex justify-end">
					<Button disabled={saving} onClick={save}>
						{saving ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
						{m.CHANGE_SETTINGS_SAVE}
					</Button>
				</div>
			) : null}
		</div>
	);
}
