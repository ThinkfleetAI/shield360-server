"use client";

/**
 * SHIELD: email safety — Settings → Email safety. The organization's switches
 * for the Outlook add-in's checks, each with a plain sentence saying what it
 * sends where, and the domains and OAuth apps it trusts. The route authorizes
 * and validates; this only shows and edits.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { EMAIL_SAFETY_TOGGLES, parseEmailSafetySettings } from "@/lib/security/email-safety/settings";
import type { EmailSafetySettingsView } from "@/lib/security/email-safety/types";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const AREA = "w-full rounded-md border border-stone-200 bg-transparent px-3 py-2 font-mono text-xs dark:border-stone-800";
const URL = "/api/security/email-safety/settings";

type View = { settings: EmailSafetySettingsView; canManage: boolean };
type Draft = Omit<EmailSafetySettingsView, "protectedDomains" | "approvedOauthAppIds" | "blockedSenderDomains"> & { protectedDomains: string; approvedOauthAppIds: string; blockedSenderDomains: string };

const toDraft = (s: EmailSafetySettingsView): Draft => ({ ...s, protectedDomains: s.protectedDomains.join("\n"), approvedOauthAppIds: s.approvedOauthAppIds.join("\n"), blockedSenderDomains: (s.blockedSenderDomains ?? []).join("\n") });
const lines = (v: string) =>
	v
		.split(/[\s,]+/)
		.map((x) => x.trim())
		.filter(Boolean);
const fromDraft = (d: Draft) => ({ ...d, protectedDomains: lines(d.protectedDomains), approvedOauthAppIds: lines(d.approvedOauthAppIds), blockedSenderDomains: lines(d.blockedSenderDomains) });

export default function EmailSafetySettings() {
	const m = getMessage();
	const [draft, setDraft] = useState<Draft | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const { data, error, isLoading, fireRequest } = useFetchWrapper<View>();
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<View>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: URL }), [fireRequest]);
	useEffect(() => {
		load();
	}, [load]);
	useEffect(() => {
		if (data) setDraft(toDraft(data.settings));
	}, [data]);

	if (isLoading && !data) return <div className="h-40 w-full max-w-3xl animate-pulse bg-stone-100 dark:bg-stone-900" />;
	if (error && !data)
		return (
			<div className="flex max-w-3xl items-center justify-between gap-4">
				<p className="text-sm text-red-600 dark:text-red-400">{m.ESS_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" onClick={load}>
					{m.ESS_RETRY}
				</Button>
			</div>
		);
	if (!data || !draft) return null;
	const disabled = !data.canManage || saving;
	// SHIELD: email connectors — the connectors' opt-ins sit with the add-in's switches.
	const toggles = { ...m.ESS_TOGGLES, ...m.ECN_TOGGLES };

	const onSave = () => {
		const body = fromDraft(draft);
		const parsed = parseEmailSafetySettings(body, data.settings);
		if (!parsed.ok) {
			setProblem(m.ESS_INVALID(parsed.field));
			return;
		}
		setProblem(null);
		save({
			requestType: "PUT",
			url: URL,
			body: JSON.stringify(body),
			successCb: (res?: View) => {
				if (res) setDraft(toDraft(res.settings));
				toast.success(m.ESS_SAVED);
			},
			failureCb: (err?: string) => setProblem(err || m.OPERATION_FAILED),
		});
	};

	return (
		<Card className="w-full max-w-3xl">
			<CardContent className="space-y-5 pt-6">
				{!data.canManage ? <p className={MUTED}>{m.ESS_READ_ONLY}</p> : null}
				<ul className="space-y-4">
					{EMAIL_SAFETY_TOGGLES.map((key) => (
						<li key={key} className="flex items-start justify-between gap-4">
							<div className="space-y-1">
								<Label htmlFor={`ess-${key}`} className="text-sm font-medium">
									{toggles[key].label}
								</Label>
								<p id={`ess-${key}-sends`} className={MUTED}>
									{toggles[key].sends}
								</p>
							</div>
							<Switch id={`ess-${key}`} aria-describedby={`ess-${key}-sends`} checked={draft[key]} disabled={disabled} onCheckedChange={(v) => setDraft({ ...draft, [key]: v === true })} />
						</li>
					))}
				</ul>
				<div className="space-y-1.5">
					<Label htmlFor="ess-domains">{m.ESS_PROTECTED_DOMAINS}</Label>
					<textarea id="ess-domains" rows={4} className={AREA} value={draft.protectedDomains} placeholder="partner.example" spellCheck={false} disabled={disabled} onChange={(e) => setDraft({ ...draft, protectedDomains: e.target.value })} />
					<p className={MUTED}>{m.ESS_PROTECTED_DOMAINS_HINT}</p>
				</div>
				<div className="space-y-1.5">
					<Label htmlFor="ess-blocked">{m.ECN_BLOCKED_DOMAINS}</Label>
					<textarea id="ess-blocked" rows={3} className={AREA} value={draft.blockedSenderDomains} placeholder="bad.example" spellCheck={false} disabled={disabled} onChange={(e) => setDraft({ ...draft, blockedSenderDomains: e.target.value })} />
					<p className={MUTED}>{m.ECN_BLOCKED_DOMAINS_HINT}</p>
				</div>
				<div className="space-y-1.5">
					<Label htmlFor="ess-oauth">{m.ESS_OAUTH_APPS}</Label>
					<textarea id="ess-oauth" rows={3} className={AREA} value={draft.approvedOauthAppIds} spellCheck={false} disabled={disabled} onChange={(e) => setDraft({ ...draft, approvedOauthAppIds: e.target.value })} />
					<p className={MUTED}>{m.ESS_OAUTH_APPS_HINT}</p>
				</div>
				{problem ? (
					<p role="alert" className="text-sm text-red-600 dark:text-red-400">
						{problem}
					</p>
				) : null}
				{data.canManage ? (
					<div className="flex justify-end">
						<Button size="sm" onClick={onSave} disabled={saving}>
							{saving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
							{m.ESS_SAVE}
						</Button>
					</div>
				) : null}
			</CardContent>
		</Card>
	);
}
