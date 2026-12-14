"use client";

/**
 * SHIELD: "Secured by Shield360" badge — the badge settings on an app's
 * Security tab: switch the app's public badge on or off, choose the checks it
 * states and see how each stands, name the sites it may appear on, and copy
 * the embed code. Every change is checked on the server (policies.manage);
 * this is presentation only.
 */

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, CircleDashed, Copy, ExternalLink, RefreshCw, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Panel } from "@/components/(playground)/compliance/parts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { BADGE_CHECKS, badgeUrls, embedSnippets, type BadgeCheck, type CheckResult } from "@/lib/security/badges/model";
import type { BadgeSettingsView } from "@/lib/security/badges/store";

type Draft = { checks: BadgeCheck[]; domains: string; displayName: string; showOrganisation: boolean };

const draftOf = (badge: BadgeSettingsView): Draft => ({
	checks: badge.checks as BadgeCheck[],
	domains: badge.allowedDomains.join("\n"),
	displayName: badge.displayName || "",
	showOrganisation: badge.showOrganisation,
});

async function call(url: string, init?: RequestInit): Promise<{ ok: boolean; data?: BadgeSettingsView | null; err?: string }> {
	try {
		const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
		const body = (await response.json().catch(() => null)) as { data?: BadgeSettingsView | null; err?: string } | null;
		return { ok: response.ok, data: body?.data, err: body?.err };
	} catch {
		return { ok: false };
	}
}

function CheckState({ result, selected }: { result?: CheckResult; selected: boolean }) {
	const m = getMessage();
	if (!selected) return <span className="text-xs text-stone-400 dark:text-stone-500">{m.APP_BADGE_CHECK_NOT_STATED}</span>;
	if (!result) return <span className="inline-flex items-center gap-1 text-xs text-stone-500 dark:text-stone-400"><CircleDashed className="h-3.5 w-3.5" />{m.APP_BADGE_CHECK_PENDING}</span>;
	if (result.passed)
		return (
			<span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
				<CheckCircle2 className="h-3.5 w-3.5" />
				{result.lastSeen ? m.APP_BADGE_CHECK_PASSED_AT(new Date(result.lastSeen).toLocaleString()) : m.APP_BADGE_CHECK_PASSED}
			</span>
		);
	return (
		<span className="inline-flex items-center gap-1 text-xs text-red-600 dark:text-red-400">
			<XCircle className="h-3.5 w-3.5" />
			{result.error ? m.APP_BADGE_CHECK_ERROR : m.APP_BADGE_CHECK_FAILED}
		</span>
	);
}

function Snippet({ label, code }: { label: string; code: string }) {
	const m = getMessage();
	const copy = () => {
		navigator.clipboard?.writeText(code).then(
			() => toast.success(m.APP_BADGE_COPIED),
			() => toast.error(m.APP_BADGE_COPY_FAILED)
		);
	};
	return (
		<div>
			<div className="mb-1 flex items-center justify-between">
				<span className="text-xs font-medium text-stone-600 dark:text-stone-300">{label}</span>
				<Button type="button" variant="ghost" size="sm" className="h-7 gap-1 text-xs" onClick={copy}>
					<Copy className="h-3.5 w-3.5" />
					{m.APP_BADGE_COPY}
				</Button>
			</div>
			<pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-sm border border-stone-200 bg-stone-50 p-2 font-mono text-xs text-stone-800 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-200">{code}</pre>
		</div>
	);
}

export default function AppBadgePanel({ serviceName }: { serviceName: string }) {
	const m = getMessage();
	const [badge, setBadge] = useState<BadgeSettingsView | null>(null);
	const [state, setState] = useState<"loading" | "ready" | "error">("loading");
	const [busy, setBusy] = useState(false);
	const [draft, setDraft] = useState<Draft | null>(null);

	const apply = (next: BadgeSettingsView | null | undefined) => {
		setBadge(next || null);
		setDraft(next ? draftOf(next) : null);
	};

	const load = useCallback(async () => {
		setState("loading");
		const result = await call(`/api/app-badges?app=${encodeURIComponent(serviceName)}`);
		if (!result.ok) return setState("error");
		apply(result.data);
		setState("ready");
	}, [serviceName]);

	useEffect(() => {
		if (serviceName) void load();
	}, [serviceName, load]);

	const act = async (url: string, init: RequestInit, done?: string, removed = false) => {
		setBusy(true);
		const result = await call(url, init);
		setBusy(false);
		if (!result.ok) {
			toast.error(result.err || m.APP_BADGE_SAVE_FAILED);
			return false;
		}
		if (removed) apply(null);
		else if (result.data !== undefined) apply(result.data);
		if (done) toast.success(done);
		return true;
	};

	if (state === "loading") return <Panel title={m.APP_BADGE_TITLE}><p className="text-sm text-stone-500 dark:text-stone-400">{m.APP_BADGE_LOADING}</p></Panel>;
	if (state === "error") return <Panel title={m.APP_BADGE_TITLE}><p className="text-sm text-red-600 dark:text-red-400">{m.APP_BADGE_LOAD_FAILED}</p></Panel>;

	if (!badge || !draft) {
		return (
			<Panel title={m.APP_BADGE_TITLE}>
				<p className="max-w-2xl text-sm text-stone-600 dark:text-stone-400">{m.APP_BADGE_INTRO}</p>
				<Button
					type="button"
					size="sm"
					className="mt-3"
					disabled={busy}
					onClick={() => act("/api/app-badges", { method: "POST", body: JSON.stringify({ app: serviceName }) }, m.APP_BADGE_CREATED)}
				>
					{m.APP_BADGE_CREATE}
				</Button>
			</Panel>
		);
	}

	const urls = badgeUrls(badge.baseUrl || window.location.origin, badge.publicId);
	const snippets = embedSnippets(badge.baseUrl || window.location.origin, badge.publicId, m.APP_BADGE_IMAGE_ALT, m.APP_BADGE_TEXT_LINK);
	const resultOf = (check: BadgeCheck) => badge.results.find((r) => r.id === check);
	const dirty =
		draft.checks.join(",") !== badge.checks.join(",") ||
		draft.domains.split(/\s+/).filter(Boolean).join(",") !== badge.allowedDomains.join(",") ||
		draft.displayName.trim() !== (badge.displayName || "") ||
		draft.showOrganisation !== badge.showOrganisation;
	const statusText = !badge.enabled
		? m.APP_BADGE_STATUS_OFF
		: badge.verifiesNow
			? m.APP_BADGE_STATUS_VERIFIED
			: badge.status === "pending"
				? m.APP_BADGE_STATUS_PENDING
				: badge.status === "unavailable"
					? m.APP_BADGE_STATUS_MODULE
					: m.APP_BADGE_STATUS_FAILING;
	const statusTone = badge.enabled && badge.verifiesNow ? "text-emerald-700 dark:text-emerald-400" : badge.enabled ? "text-red-600 dark:text-red-400" : "text-stone-500 dark:text-stone-400";

	const save = () =>
		act(
			`/api/app-badges/${badge.id}`,
			{
				method: "PUT",
				body: JSON.stringify({
					checks: draft.checks,
					allowedDomains: draft.domains.split(/\s+/).filter(Boolean),
					displayName: draft.displayName.trim() || null,
					showOrganisation: draft.showOrganisation,
				}),
			},
			m.APP_BADGE_SAVED
		);

	return (
		<Panel
			title={m.APP_BADGE_TITLE}
			actions={
				<div className="flex items-center gap-2">
					<Label htmlFor="app-badge-enabled" className="text-xs text-stone-600 dark:text-stone-300">
						{m.APP_BADGE_ENABLED}
					</Label>
					<Switch
						id="app-badge-enabled"
						checked={badge.enabled}
						disabled={busy}
						onCheckedChange={(enabled) => act(`/api/app-badges/${badge.id}`, { method: "PUT", body: JSON.stringify({ enabled }) }, enabled ? m.APP_BADGE_TURNED_ON : m.APP_BADGE_TURNED_OFF)}
					/>
				</div>
			}
		>
			<div className="flex flex-col gap-5">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div>
						<p className={`text-sm font-medium ${statusTone}`}>{statusText}</p>
						<p className="text-xs text-stone-500 dark:text-stone-400">
							{badge.evaluatedAt ? m.APP_BADGE_EVALUATED_AT(new Date(badge.evaluatedAt).toLocaleString()) : m.APP_BADGE_NOT_EVALUATED}
						</p>
					</div>
					<Button type="button" variant="outline" size="sm" className="gap-1" disabled={busy} onClick={() => act(`/api/app-badges/${badge.id}/evaluate`, { method: "POST" }, m.APP_BADGE_EVALUATED)}>
						<RefreshCw className="h-3.5 w-3.5" />
						{m.APP_BADGE_CHECK_NOW}
					</Button>
				</div>

				<div>
					<h3 className="mb-2 text-xs font-medium text-stone-500 dark:text-stone-400">{m.APP_BADGE_CHECKS_HEADING}</h3>
					<ul className="space-y-2">
						{BADGE_CHECKS.map((check) => {
							const selected = draft.checks.includes(check);
							return (
								<li key={check} className="flex items-start justify-between gap-3">
									<label className="flex items-start gap-2 text-sm">
										<Checkbox
											className="mt-0.5"
											checked={selected}
											disabled={busy}
											onCheckedChange={(on) =>
												setDraft({ ...draft, checks: on ? BADGE_CHECKS.filter((c) => c === check || draft.checks.includes(c)) : draft.checks.filter((c) => c !== check) })
											}
										/>
										<span>
											<span className="font-medium text-stone-900 dark:text-stone-100">{m.APP_BADGE_CHECK_LABELS[check]}</span>
											<span className="block text-xs text-stone-500 dark:text-stone-400">{m.APP_BADGE_CHECK_DESCRIPTIONS[check]}</span>
										</span>
									</label>
									<CheckState result={resultOf(check)} selected={badge.checks.includes(check)} />
								</li>
							);
						})}
					</ul>
					{!draft.checks.length ? <p className="mt-2 text-xs text-red-600 dark:text-red-400">{m.APP_BADGE_CHECKS_INVALID}</p> : null}
				</div>

				<div className="grid gap-4 md:grid-cols-2">
					<div>
						<Label htmlFor="app-badge-name" className="text-xs">{m.APP_BADGE_DISPLAY_NAME}</Label>
						<Input id="app-badge-name" className="mt-1" value={draft.displayName} placeholder={badge.app} maxLength={80} onChange={(e) => setDraft({ ...draft, displayName: e.target.value })} />
						<label className="mt-3 flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
							<Checkbox checked={draft.showOrganisation} onCheckedChange={(on) => setDraft({ ...draft, showOrganisation: on === true })} />
							{m.APP_BADGE_SHOW_ORGANISATION}
						</label>
					</div>
					<div>
						<Label htmlFor="app-badge-domains" className="text-xs">{m.APP_BADGE_DOMAINS}</Label>
						<Textarea id="app-badge-domains" className="mt-1 font-mono text-xs" rows={3} value={draft.domains} placeholder="example.com" onChange={(e) => setDraft({ ...draft, domains: e.target.value })} />
						<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{m.APP_BADGE_DOMAINS_HINT}</p>
					</div>
				</div>

				<div className="flex justify-end">
					<Button type="button" size="sm" disabled={busy || !dirty || !draft.checks.length} onClick={save}>
						{m.APP_BADGE_SAVE}
					</Button>
				</div>

				<div className="border-t border-stone-200 pt-4 dark:border-stone-800">
					<div className="mb-3 flex flex-wrap items-center gap-3">
						{/* eslint-disable-next-line @next/next/no-img-element -- the live badge, as visitors see it */}
						<img src={`${urls.image}?preview=${encodeURIComponent(badge.evaluatedAt || "")}`} alt={m.APP_BADGE_IMAGE_ALT} height={28} />
						<a href={urls.page} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400">
							{m.APP_BADGE_OPEN_PAGE}
							<ExternalLink className="h-3 w-3" />
						</a>
						<a href={urls.statement} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400">
							{m.APP_BADGE_OPEN_STATEMENT}
							<ExternalLink className="h-3 w-3" />
						</a>
					</div>
					<div className="grid gap-3 lg:grid-cols-2">
						<Snippet label={m.APP_BADGE_SNIPPET_IMAGE} code={snippets.image} />
						<Snippet label={m.APP_BADGE_SNIPPET_TEXT} code={snippets.text} />
					</div>
					<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.APP_BADGE_EMBED_HINT}</p>
				</div>

				<div className="flex flex-wrap justify-end gap-2 border-t border-stone-200 pt-4 dark:border-stone-800">
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={busy}
						onClick={() => window.confirm(m.APP_BADGE_ROTATE_CONFIRM) && act(`/api/app-badges/${badge.id}/rotate`, { method: "POST" }, m.APP_BADGE_ROTATED)}
					>
						{m.APP_BADGE_ROTATE}
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="text-red-600 dark:text-red-400"
						disabled={busy}
						onClick={async () => {
							if (!window.confirm(m.APP_BADGE_DELETE_CONFIRM)) return;
							await act(`/api/app-badges/${badge.id}`, { method: "DELETE" }, m.APP_BADGE_DELETED, true);
						}}
					>
						{m.APP_BADGE_DELETE}
					</Button>
				</div>
			</div>
		</Panel>
	);
}
