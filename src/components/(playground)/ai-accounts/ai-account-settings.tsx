"use client";

/**
 * SHIELD: Settings → AI account settings. Which Anthropic organisations,
 * ChatGPT workspaces, Cursor teams and email domains are the company's, and
 * what Shield360 keeps of the email each AI tool is signed in with. Only a
 * role that may manage AI account identity can edit; the server enforces it.
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import type { AiAccountSettings, ListKey } from "@/lib/platform/ai-accounts/settings";

type View = { settings: AiAccountSettings; updatedAt: string | null; canEdit: boolean };
type Draft = { captureEmails: boolean; storePersonalEmails: boolean } & Record<ListKey, string>;

const LISTS: { key: ListKey; label: () => string; hint: () => string; placeholder: string }[] = [
	{ key: "anthropicOrgIds", label: () => getMessage().AI_ACCOUNTS_SETTINGS_ANTHROPIC, hint: () => getMessage().AI_ACCOUNTS_SETTINGS_ANTHROPIC_HINT, placeholder: "00000000-0000-0000-0000-000000000000" },
	{ key: "chatgptWorkspaceIds", label: () => getMessage().AI_ACCOUNTS_SETTINGS_CHATGPT, hint: () => getMessage().AI_ACCOUNTS_SETTINGS_CHATGPT_HINT, placeholder: "00000000-0000-0000-0000-000000000000" },
	{ key: "cursorTeamIds", label: () => getMessage().AI_ACCOUNTS_SETTINGS_CURSOR, hint: () => getMessage().AI_ACCOUNTS_SETTINGS_CURSOR_HINT, placeholder: "1234567" },
	{ key: "emailDomains", label: () => getMessage().AI_ACCOUNTS_SETTINGS_DOMAINS, hint: () => getMessage().AI_ACCOUNTS_SETTINGS_DOMAINS_HINT, placeholder: "example.com" },
];

const toDraft = (s: AiAccountSettings): Draft => ({
	captureEmails: s.captureEmails,
	storePersonalEmails: s.storePersonalEmails,
	anthropicOrgIds: s.anthropicOrgIds.join("\n"),
	chatgptWorkspaceIds: s.chatgptWorkspaceIds.join("\n"),
	cursorTeamIds: s.cursorTeamIds.join("\n"),
	emailDomains: s.emailDomains.join("\n"),
});

const lines = (text: string) =>
	text
		.split(/[\n,]/)
		.map((t) => t.trim())
		.filter(Boolean);

export default function AiAccountSettingsForm() {
	const m = getMessage();
	const [view, setView] = useState<View | null>(null);
	const [draft, setDraft] = useState<Draft | null>(null);
	const [failed, setFailed] = useState(false);
	const [saving, setSaving] = useState(false);

	const load = useCallback(async () => {
		setFailed(false);
		try {
			const res = await fetch("/api/visibility/ai-accounts/settings", { cache: "no-store" });
			const body = await res.json().catch(() => ({}));
			if (!res.ok || !body?.data) throw new Error(body?.err || "failed");
			setView(body.data);
			setDraft(toDraft(body.data.settings));
		} catch {
			setFailed(true);
		}
	}, []);

	useEffect(() => {
		load();
	}, [load]);

	if (failed) {
		return (
			<div className="flex items-center gap-3 rounded-md border border-red-200 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-300">
				{m.AI_ACCOUNTS_SETTINGS_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={load}>
					{m.SPEND_REPORT_RETRY}
				</Button>
			</div>
		);
	}
	if (!view || !draft) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.AI_ACCOUNTS_LOADING}</p>;

	const disabled = !view.canEdit || saving;

	const save = async () => {
		setSaving(true);
		try {
			const res = await fetch("/api/visibility/ai-accounts/settings", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					captureEmails: draft.captureEmails,
					storePersonalEmails: draft.storePersonalEmails,
					...Object.fromEntries(LISTS.map((l) => [l.key, lines(draft[l.key])])),
				}),
			});
			const body = await res.json().catch(() => ({}));
			if (res.status === 402) {
				toast.error(m.AI_ACCOUNTS_SETTINGS_UPGRADE);
				return;
			}
			if (!res.ok) {
				toast.error(body?.err || m.AI_ACCOUNTS_SETTINGS_FAILED);
				return;
			}
			setView({ ...view, settings: body.data.settings });
			setDraft(toDraft(body.data.settings));
			toast.success(m.AI_ACCOUNTS_SETTINGS_SAVED);
		} catch {
			toast.error(m.AI_ACCOUNTS_SETTINGS_FAILED);
		} finally {
			setSaving(false);
		}
	};

	return (
		<div className="flex max-w-3xl flex-col gap-6">
			{!view.canEdit && (
				<p className="rounded-md border border-stone-200 bg-stone-50 p-3 text-xs text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">
					{m.AI_ACCOUNTS_SETTINGS_READ_ONLY}
				</p>
			)}

			<section className="flex flex-col gap-4 rounded-md border border-stone-200 p-4 dark:border-stone-800">
				<h2 className="text-sm font-semibold text-stone-800 dark:text-stone-100">{m.AI_ACCOUNTS_SETTINGS_EMAILS}</h2>
				<div className="flex items-start justify-between gap-4">
					<div className="flex flex-col gap-1">
						<Label htmlFor="ai-accounts-capture">{m.AI_ACCOUNTS_SETTINGS_CAPTURE}</Label>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.AI_ACCOUNTS_SETTINGS_CAPTURE_HINT}</p>
					</div>
					<Switch
						id="ai-accounts-capture"
						checked={draft.captureEmails}
						disabled={disabled}
						onCheckedChange={(v) => setDraft({ ...draft, captureEmails: v, storePersonalEmails: v ? draft.storePersonalEmails : false })}
					/>
				</div>
				<div className="flex items-start justify-between gap-4">
					<div className="flex flex-col gap-1">
						<Label htmlFor="ai-accounts-store-personal">{m.AI_ACCOUNTS_SETTINGS_STORE_PERSONAL}</Label>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.AI_ACCOUNTS_SETTINGS_STORE_PERSONAL_HINT}</p>
					</div>
					<Switch
						id="ai-accounts-store-personal"
						checked={draft.storePersonalEmails}
						disabled={disabled || !draft.captureEmails}
						onCheckedChange={(v) => setDraft({ ...draft, storePersonalEmails: v })}
					/>
				</div>
				<p className="text-xs text-amber-700 dark:text-amber-300">{m.AI_ACCOUNTS_SETTINGS_NOTICE}</p>
			</section>

			<section className="flex flex-col gap-4 rounded-md border border-stone-200 p-4 dark:border-stone-800">
				<div className="flex flex-col gap-1">
					<h2 className="text-sm font-semibold text-stone-800 dark:text-stone-100">{m.AI_ACCOUNTS_SETTINGS_APPROVED}</h2>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.AI_ACCOUNTS_SETTINGS_AUTOMATIC}</p>
				</div>
				{LISTS.map((l) => (
					<div key={l.key} className="flex flex-col gap-1">
						<Label htmlFor={`ai-accounts-${l.key}`}>{l.label()}</Label>
						<p className="text-xs text-stone-500 dark:text-stone-400">
							{l.hint()} {m.AI_ACCOUNTS_SETTINGS_ONE_PER_LINE}
						</p>
						<Textarea
							id={`ai-accounts-${l.key}`}
							rows={3}
							value={draft[l.key]}
							placeholder={l.placeholder}
							disabled={disabled}
							onChange={(e) => setDraft({ ...draft, [l.key]: e.target.value })}
							className="font-mono text-xs"
						/>
					</div>
				))}
			</section>

			<div>
				<Button onClick={save} disabled={disabled}>
					{saving ? m.AI_ACCOUNTS_SETTINGS_SAVING : m.AI_ACCOUNTS_SETTINGS_SAVE}
				</Button>
			</div>
		</div>
	);
}
