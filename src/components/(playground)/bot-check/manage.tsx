"use client";
import { ArrowLeft, BookOpen, Check, Copy, Plus, RotateCcw, ScanFace, Trash2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import ConfirmationModal from "@/components/common/confirmation-modal";
import BotCheckAllowanceNotice from "@/components/(playground)/bot-check/allowance-notice";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DOCS_BASE_URL } from "@/constants/documentation-links";
import getMessage from "@/constants/messages";
import type { BotCheckAllowanceView } from "@/lib/billing/bot-check";
import { isScope, type BotCheckEventRow, type BotCheckMode, type BotCheckSiteRow, type BotCheckSummary, type BotCheckVerdict } from "@/lib/platform/bot-check/types";
import { formatDateTime } from "@/utils/date";

// SHIELD: Shield360 Bot Check — the console page. Presentation only: every
// route below checks the caller's permission and current environment itself.

const m = getMessage();

const VERDICT_LABEL: Record<BotCheckVerdict, string> = {
	human: m.BOT_CHECK_VERDICT_HUMAN,
	verified_agent: m.BOT_CHECK_VERDICT_AGENT,
	signed_in: m.BOT_CHECK_VERDICT_SIGNED_IN,
	likely_bot: m.BOT_CHECK_VERDICT_BOT,
	unknown: m.BOT_CHECK_VERDICT_UNKNOWN,
};

const SECTION = "rounded-md border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-950";

async function call<T>(url: string, init?: RequestInit): Promise<{ data?: T; err?: string; status: number; body?: Record<string, unknown> }> {
	try {
		const res = await fetch(url, init);
		const json = await res.json().catch(() => ({}));
		return res.ok ? { data: json.data as T, status: res.status, body: json } : { err: json.err || m.OPERATION_FAILED, status: res.status };
	} catch {
		return { err: m.OPERATION_FAILED, status: 0 };
	}
}

const send = (body: unknown, method = "POST"): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

function CopyButton({ value }: { value: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<Button
			type="button"
			variant="outline"
			size="sm"
			aria-label={m.BOT_CHECK_COPY}
			onClick={async () => {
				await navigator.clipboard.writeText(value);
				setCopied(true);
				toast.success(m.BOT_CHECK_COPIED);
				setTimeout(() => setCopied(false), 1500);
			}}
		>
			{copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
		</Button>
	);
}

function SecretDialog({ secret, onClose }: { secret: string | null; onClose: () => void }) {
	return (
		<Dialog open={!!secret} onOpenChange={(open) => !open && onClose()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{m.BOT_CHECK_SECRET_TITLE}</DialogTitle>
					<DialogDescription>{m.BOT_CHECK_SECRET_BODY}</DialogDescription>
				</DialogHeader>
				<div className="flex items-center gap-2">
					<code className="min-w-0 flex-1 break-all rounded-sm bg-stone-100 p-2 text-xs dark:bg-stone-900">{secret}</code>
					{secret ? <CopyButton value={secret} /> : null}
				</div>
				<DialogFooter>
					<Button onClick={onClose}>{m.BOT_CHECK_SECRET_DONE}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

type Draft = { name: string; hostnames: string; mode: BotCheckMode; allowSandboxed: boolean; highVolume: boolean };
const NEW_SITE: Draft = { name: "", hostnames: "", mode: "enforce", allowSandboxed: false, highVolume: false };
const toBody = (draft: Draft) => ({ name: draft.name, hostnames: draft.hostnames.split(/[\s,]+/).filter(Boolean), mode: draft.mode, allowSandboxed: draft.allowSandboxed, highVolume: draft.highVolume });

function SiteFields({ draft, onChange, idPrefix }: { draft: Draft; onChange: (draft: Draft) => void; idPrefix: string }) {
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-col gap-1">
				<Label htmlFor={`${idPrefix}-name`}>{m.BOT_CHECK_FIELD_NAME}</Label>
				<Input id={`${idPrefix}-name`} value={draft.name} maxLength={120} onChange={(e) => onChange({ ...draft, name: e.target.value })} />
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.BOT_CHECK_FIELD_NAME_HINT}</p>
			</div>
			<div className="flex flex-col gap-1">
				<Label htmlFor={`${idPrefix}-hosts`}>{m.BOT_CHECK_FIELD_HOSTNAMES}</Label>
				<Textarea id={`${idPrefix}-hosts`} rows={3} value={draft.hostnames} onChange={(e) => onChange({ ...draft, hostnames: e.target.value })} />
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.BOT_CHECK_FIELD_HOSTNAMES_HINT}</p>
			</div>
			<fieldset className="flex flex-col gap-2">
				<legend className="text-sm font-medium">{m.BOT_CHECK_FIELD_MODE}</legend>
				{(
					[
						["enforce", m.BOT_CHECK_MODE_ENFORCE, m.BOT_CHECK_MODE_ENFORCE_HINT],
						["observe", m.BOT_CHECK_MODE_OBSERVE, m.BOT_CHECK_MODE_OBSERVE_HINT],
					] as const
				).map(([value, title, hint]) => (
					<label key={value} className="flex items-start gap-2 text-sm">
						<input type="radio" className="mt-1" name={`${idPrefix}-mode`} checked={draft.mode === value} onChange={() => onChange({ ...draft, mode: value })} />
						<span>
							<span className="font-medium">{title}</span>
							<span className="block text-xs text-stone-500 dark:text-stone-400">{hint}</span>
						</span>
					</label>
				))}
			</fieldset>
			<label className="flex items-start gap-2 text-sm">
				<input type="checkbox" className="mt-1" checked={draft.allowSandboxed} onChange={(e) => onChange({ ...draft, allowSandboxed: e.target.checked })} />
				<span>
					<span className="font-medium">{m.BOT_CHECK_FIELD_SANDBOXED}</span>
					<span className="block text-xs text-stone-500 dark:text-stone-400">{m.BOT_CHECK_FIELD_SANDBOXED_HINT}</span>
				</span>
			</label>
			<label className="flex items-start gap-2 text-sm">
				<input type="checkbox" className="mt-1" checked={draft.highVolume} onChange={(e) => onChange({ ...draft, highVolume: e.target.checked })} />
				<span>
					<span className="font-medium">{m.BOT_CHECK_FIELD_HIGH_VOLUME}</span>
					<span className="block text-xs text-stone-500 dark:text-stone-400">{m.BOT_CHECK_FIELD_HIGH_VOLUME_HINT}</span>
				</span>
			</label>
		</div>
	);
}

type Filter = { verdict?: BotCheckVerdict; failed?: boolean };

function SiteDetail({ site, onBack, onChanged, onDeleted, onSecret }: { site: BotCheckSiteRow; onBack: () => void; onChanged: (site: BotCheckSiteRow) => void; onDeleted: () => void; onSecret: (secret: string) => void }) {
	const [draft, setDraft] = useState<Draft>({ name: site.name, hostnames: site.hostnames.join("\n"), mode: site.mode, allowSandboxed: site.allowSandboxed, highVolume: site.highVolume });
	const [saving, setSaving] = useState(false);
	const [filter, setFilter] = useState<Filter>({});
	const [scope, setScope] = useState("");
	const [scopeInput, setScopeInput] = useState("");
	const [scopeError, setScopeError] = useState(false);
	const [state, setState] = useState<{ loading: boolean; failed: boolean; events: BotCheckEventRow[]; summary: BotCheckSummary | null }>({ loading: true, failed: false, events: [], summary: null });

	const load = useCallback(async () => {
		setState((s) => ({ ...s, loading: true, failed: false }));
		const query = new URLSearchParams();
		if (filter.verdict) query.set("verdict", filter.verdict);
		if (filter.failed) query.set("outcome", "failed");
		if (scope) query.set("scope", scope);
		const { data, err } = await call<{ events: BotCheckEventRow[]; summary: BotCheckSummary }>(`/api/bot-check/sites/${site.id}/events?${query}`);
		setState(err || !data ? (s) => ({ ...s, loading: false, failed: true }) : { loading: false, failed: false, events: data.events, summary: data.summary });
	}, [site.id, filter, scope]);

	useEffect(() => {
		load();
	}, [load]);

	const origin = typeof window === "undefined" ? "" : window.location.origin;
	const embed = `<script src="${origin}/bot-check/widget.js" async defer></script>\n<div class="s360-bot-check" data-sitekey="${site.publicKey}"></div>`;

	const save = async () => {
		setSaving(true);
		const { data, err } = await call<BotCheckSiteRow>(`/api/bot-check/sites/${site.id}`, send(toBody(draft), "PUT"));
		setSaving(false);
		if (err || !data) return void toast.error(err);
		onChanged({ ...data, checks: site.checks });
		toast.success(m.BOT_CHECK_SAVED);
	};
	const rotate = async () => {
		const { data, err } = await call<{ site: BotCheckSiteRow; secret: string }>(`/api/bot-check/sites/${site.id}/rotate`, { method: "POST" });
		if (err || !data) return void toast.error(err);
		onChanged({ ...data.site, checks: site.checks });
		onSecret(data.secret);
	};
	const remove = async () => {
		const { err } = await call(`/api/bot-check/sites/${site.id}`, { method: "DELETE" });
		if (err) return void toast.error(err);
		onDeleted();
	};

	const applyScope = (value: string) => {
		const next = value.trim();
		if (next && !isScope(next)) return void setScopeError(true);
		setScopeError(false);
		setScopeInput(next);
		setScope(next);
	};
	const showScope = !!scope || state.events.some((event) => event.scope);

	const tiles: { label: string; value: number | undefined; next: Filter }[] = [
		{ label: m.BOT_CHECK_TILE_CHECKS, value: state.summary?.checks, next: {} },
		{ label: m.BOT_CHECK_TILE_FAILED, value: state.summary?.failed, next: { failed: true } },
		{ label: m.BOT_CHECK_TILE_BOTS, value: state.summary?.likelyBots, next: { verdict: "likely_bot" } },
		{ label: m.BOT_CHECK_TILE_AGENTS, value: state.summary?.agents, next: { verdict: "verified_agent" } },
	];

	return (
		<div className="flex flex-col gap-4 p-4">
			<div className="flex flex-wrap items-center gap-2">
				<Button variant="ghost" size="sm" onClick={onBack}>
					<ArrowLeft className="mr-1 size-4" />
					{m.BOT_CHECK_BACK}
				</Button>
				<h2 className="text-base font-semibold">{site.name}</h2>
				<Badge variant="outline">{site.mode === "enforce" ? m.BOT_CHECK_MODE_ENFORCE : m.BOT_CHECK_MODE_OBSERVE}</Badge>
			</div>

			<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
				{tiles.map((tile) => (
					<button
						key={tile.label}
						type="button"
						aria-pressed={JSON.stringify(filter) === JSON.stringify(tile.next)}
						className="rounded-md border border-stone-200 bg-white p-3 text-left hover:bg-stone-50 aria-pressed:border-stone-400 dark:border-stone-800 dark:bg-stone-950 dark:hover:bg-stone-900 dark:aria-pressed:border-stone-600"
						onClick={() => setFilter(tile.next)}
					>
						<span className="block text-xs text-stone-500 dark:text-stone-400">{tile.label}</span>
						<span className="text-xl font-semibold">{tile.value ?? "–"}</span>
					</button>
				))}
			</div>

			<section className={SECTION}>
				<div className="mb-2 flex flex-wrap items-end justify-between gap-2">
					<h3 className="text-sm font-semibold">{m.BOT_CHECK_RECENT_TITLE}</h3>
					<form
						className="flex flex-wrap items-center gap-2"
						onSubmit={(e) => {
							e.preventDefault();
							applyScope(scopeInput);
						}}
					>
						<Label htmlFor="bot-check-scope" className="text-xs">
							{m.BOT_CHECK_SCOPE_FILTER}
						</Label>
						<Input
							id="bot-check-scope"
							className="h-8 w-44"
							value={scopeInput}
							maxLength={64}
							placeholder={m.BOT_CHECK_SCOPE_FILTER_PLACEHOLDER}
							aria-invalid={scopeError}
							aria-describedby="bot-check-scope-hint"
							onChange={(e) => setScopeInput(e.target.value)}
						/>
						<Button type="submit" variant="outline" size="sm">
							{m.BOT_CHECK_SCOPE_FILTER_APPLY}
						</Button>
						{scope ? (
							<Button type="button" variant="ghost" size="sm" onClick={() => applyScope("")}>
								{m.BOT_CHECK_SCOPE_FILTER_CLEAR}
							</Button>
						) : null}
					</form>
				</div>
				<p id="bot-check-scope-hint" className={`mb-2 text-xs ${scopeError ? "text-red-600 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`}>
					{scopeError ? m.BOT_CHECK_SCOPE_INVALID : m.BOT_CHECK_SCOPE_FILTER_HINT}
				</p>
				{state.failed ? (
					<div className="flex items-center gap-2 text-sm">
						{m.BOT_CHECK_RECENT_FAILED}
						<Button variant="outline" size="sm" onClick={load}>
							{m.BOT_CHECK_RETRY}
						</Button>
					</div>
				) : state.loading && !state.events.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.BOT_CHECK_RECENT_LOADING}</p>
				) : !state.events.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{filter.verdict || filter.failed || scope ? m.BOT_CHECK_RECENT_EMPTY_FILTERED : m.BOT_CHECK_RECENT_EMPTY}</p>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-left text-sm">
							<thead className="text-xs text-stone-500 dark:text-stone-400">
								<tr>
									{[m.BOT_CHECK_COL_TIME, m.BOT_CHECK_COL_VERDICT, m.BOT_CHECK_COL_OUTCOME, m.BOT_CHECK_COL_HOST, ...(showScope ? [m.BOT_CHECK_COL_SCOPE] : []), m.BOT_CHECK_COL_SIGNALS].map((heading) => (
										<th key={heading} scope="col" className="py-1 pr-4 font-medium">
											{heading}
										</th>
									))}
								</tr>
							</thead>
							<tbody>
								{state.events.map((event) => (
									<tr key={event.id} className="border-t border-stone-200 dark:border-stone-800">
										<td className="whitespace-nowrap py-1.5 pr-4">{formatDateTime(event.createdAt)}</td>
										<td className="py-1.5 pr-4">
											{VERDICT_LABEL[event.verdict] ?? event.verdict}
											{event.agent ? <span className="block text-xs text-stone-500 dark:text-stone-400">{event.agent}</span> : null}
										</td>
										<td className="py-1.5 pr-4">{event.success ? m.BOT_CHECK_OUTCOME_PASSED : `${m.BOT_CHECK_OUTCOME_FAILED}: ${event.errorCodes.join(", ")}`}</td>
										<td className="py-1.5 pr-4">{event.hostname}</td>
										{showScope ? (
											<td className="py-1.5 pr-4">
												{event.scope ? (
													<button type="button" className="font-mono text-xs underline-offset-2 hover:underline" onClick={() => applyScope(event.scope ?? "")}>
														{event.scope}
													</button>
												) : (
													"–"
												)}
											</td>
										) : null}
										<td className="py-1.5 pr-4 font-mono text-xs">{event.signals.join(", ")}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</section>

			<section className={SECTION}>
				<h3 className="mb-2 text-sm font-semibold">{m.BOT_CHECK_EMBED_TITLE}</h3>
				<div className="flex items-start gap-2">
					<pre className="min-w-0 flex-1 overflow-x-auto rounded-sm bg-stone-100 p-2 text-xs dark:bg-stone-900">{embed}</pre>
					<CopyButton value={embed} />
				</div>
				<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.BOT_CHECK_EMBED_HINT}</p>
				<dl className="mt-3 grid gap-2 text-sm md:grid-cols-2">
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.BOT_CHECK_SITE_KEY}</dt>
						<dd className="flex items-center gap-2">
							<code className="break-all text-xs">{site.publicKey}</code>
							<CopyButton value={site.publicKey} />
						</dd>
					</div>
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.BOT_CHECK_SECRET}</dt>
						<dd className="text-xs">{m.BOT_CHECK_SECRET_ENDS(site.secretHint)}</dd>
					</div>
				</dl>
			</section>

			<section className={SECTION}>
				<SiteFields draft={draft} onChange={setDraft} idPrefix="edit" />
				<div className="mt-4 flex flex-wrap items-center gap-2">
					<Button onClick={save} disabled={saving}>
						{m.BOT_CHECK_SAVE}
					</Button>
					<ConfirmationModal handleYes={rotate} title={m.BOT_CHECK_ROTATE_TITLE} subtitle={m.BOT_CHECK_ROTATE_BODY} params={{}}>
						<Button variant="outline" asChild>
							<span>
								<RotateCcw className="mr-1 size-4" />
								{m.BOT_CHECK_ROTATE}
							</span>
						</Button>
					</ConfirmationModal>
					<ConfirmationModal handleYes={remove} title={m.BOT_CHECK_DELETE_TITLE} subtitle={m.BOT_CHECK_DELETE_BODY} params={{}}>
						<Button variant="outline" asChild>
							<span>
								<Trash2 className="mr-1 size-4" />
								{m.BOT_CHECK_DELETE}
							</span>
						</Button>
					</ConfirmationModal>
				</div>
			</section>
		</div>
	);
}

/** `embedded`: inside the Bot Check page, which has the header; the actions sit above the list. */
export default function ManageBotCheck({ embedded = false }: { embedded?: boolean }) {
	const [state, setState] = useState<{ loading: boolean; error: string | null; denied: boolean; sites: BotCheckSiteRow[] }>({ loading: true, error: null, denied: false, sites: [] });
	// SHIELD: Shield360 Bot Check — the plan's sites and checks (SaaS only; null elsewhere).
	const [allowance, setAllowance] = useState<BotCheckAllowanceView | null>(null);
	const [openId, setOpenId] = useState<string | null>(null);
	const [creating, setCreating] = useState(false);
	const [draft, setDraft] = useState<Draft>(NEW_SITE);
	const [secret, setSecret] = useState<string | null>(null);

	const load = useCallback(async () => {
		setState((s) => ({ ...s, loading: true, error: null }));
		const { data, err, status, body } = await call<BotCheckSiteRow[]>("/api/bot-check/sites");
		if (err || !data) setState((s) => ({ ...s, loading: false, denied: status === 403, error: m.BOT_CHECK_SITES_FAILED }));
		else {
			setState({ loading: false, error: null, denied: false, sites: data });
			setAllowance((body?.allowance as BotCheckAllowanceView | null | undefined) ?? null);
		}
	}, []);

	useEffect(() => {
		load();
	}, [load]);

	const open = useMemo(() => state.sites.find((site) => site.id === openId) ?? null, [state.sites, openId]);
	const replace = (site: BotCheckSiteRow) => setState((s) => ({ ...s, sites: s.sites.map((row) => (row.id === site.id ? site : row)) }));

	const create = async () => {
		const { data, err } = await call<{ site: BotCheckSiteRow; secret: string }>("/api/bot-check/sites", send(toBody(draft)));
		if (err || !data) return void toast.error(err);
		setState((s) => ({ ...s, sites: [...s.sites, data.site] }));
		setAllowance((a) => (a ? { ...a, sites: { ...a.sites, used: a.sites.used + 1 } } : a));
		setCreating(false);
		setDraft(NEW_SITE);
		setOpenId(data.site.id);
		setSecret(data.secret);
	};

	const actions = (
		<div className="flex items-center gap-2">
			<Button variant="outline" size="sm" asChild>
				<Link href={`${DOCS_BASE_URL}/latest/shield360/bot-check`} target="_blank" rel="noopener noreferrer">
					<BookOpen className="mr-1 size-4" />
					{m.BOT_CHECK_DOCS_LINK}
				</Link>
			</Button>
			<Button size="sm" onClick={() => setCreating(true)} disabled={state.denied}>
				<Plus className="mr-1 size-4" />
				{m.BOT_CHECK_ADD_SITE}
			</Button>
		</div>
	);

	return (
		<>
			{embedded ? null : (
				<FeaturePageHeader eyebrow={m.BOT_CHECK_EYEBROW} title={m.BOT_CHECK_TITLE} description={m.BOT_CHECK_INTRO} icon={<ScanFace className="size-4" />} actions={actions} />
			)}
			{embedded && !open ? <div className="flex justify-end px-4 pt-4">{actions}</div> : null}
			{open ? (
				<SiteDetail key={open.id} site={open} onBack={() => setOpenId(null)} onChanged={replace} onSecret={setSecret} onDeleted={() => { setOpenId(null); load(); }} />
			) : (
				<div className="flex flex-col gap-4 p-4">
					<BotCheckAllowanceNotice allowance={allowance} />
					{state.loading ? (
						<p className="text-sm text-stone-500 dark:text-stone-400">{m.BOT_CHECK_SITES_LOADING}</p>
					) : state.error ? (
						<Alert variant="destructive">
							<AlertTitle>{state.denied ? m.BOT_CHECK_NO_ACCESS : state.error}</AlertTitle>
							{state.denied ? null : (
								<AlertDescription>
									<Button variant="outline" size="sm" className="mt-2" onClick={load}>
										{m.BOT_CHECK_RETRY}
									</Button>
								</AlertDescription>
							)}
						</Alert>
					) : !state.sites.length ? (
						<section className={`${SECTION} text-center`}>
							<h2 className="text-base font-semibold">{m.BOT_CHECK_EMPTY_TITLE}</h2>
							<p className="mt-1 text-sm text-stone-500 dark:text-stone-400">{m.BOT_CHECK_EMPTY_BODY}</p>
							<Button size="sm" className="mt-3" onClick={() => setCreating(true)}>
								{m.BOT_CHECK_ADD_SITE}
							</Button>
						</section>
					) : (
						<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
							<table className="w-full text-left text-sm">
								<thead className="bg-stone-50 text-xs text-stone-500 dark:bg-stone-900 dark:text-stone-400">
									<tr>
										{[m.BOT_CHECK_COL_NAME, m.BOT_CHECK_COL_HOSTNAMES, m.BOT_CHECK_COL_MODE, m.BOT_CHECK_COL_CHECKS].map((heading) => (
											<th key={heading} scope="col" className="px-3 py-2 font-medium">
												{heading}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{state.sites.map((site) => (
										<tr key={site.id} className="border-t border-stone-200 hover:bg-stone-50 dark:border-stone-800 dark:hover:bg-stone-900">
											<td className="px-3 py-2">
												<button type="button" className="font-medium underline-offset-2 hover:underline" onClick={() => setOpenId(site.id)}>
													{site.name}
												</button>
											</td>
											<td className="px-3 py-2">{site.hostnames.join(", ")}</td>
											<td className="px-3 py-2">{site.mode === "enforce" ? m.BOT_CHECK_MODE_ENFORCE : m.BOT_CHECK_MODE_OBSERVE}</td>
											<td className="px-3 py-2">{site.checks}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.BOT_CHECK_PRIVACY_NOTE}</p>
				</div>
			)}

			<Dialog open={creating} onOpenChange={setCreating}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>{m.BOT_CHECK_ADD_SITE}</DialogTitle>
					</DialogHeader>
					<SiteFields draft={draft} onChange={setDraft} idPrefix="new" />
					<DialogFooter>
						<Button variant="outline" onClick={() => setCreating(false)}>
							{m.BOT_CHECK_CANCEL}
						</Button>
						<Button onClick={create}>{m.BOT_CHECK_CREATE}</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<SecretDialog secret={secret} onClose={() => setSecret(null)} />
		</>
	);
}
