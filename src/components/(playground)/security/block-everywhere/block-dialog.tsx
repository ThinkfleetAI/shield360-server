"use client";

/**
 * SHIELD: block everywhere — the block dialog. One block or challenge for one
 * actor, with a scope picker (paths; this environment, chosen environments,
 * the whole project, every project) and a live result per target: applied,
 * pending, failed (with the reason, the fix and a retry) or not supported
 * (and why). Safe defaults: block, this environment, the whole site, one
 * hour, never wider than asked. The server checks everything again.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { RotateCcw, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import {
	BLOCK_ACTOR_KINDS,
	DEFAULT_TTL_MINUTES,
	TTL_CHOICES_MINUTES,
	type BlockActorKind,
	type BlockScopeKind,
	type BlockTargetView,
	type BlockView,
	type TargetStatus,
} from "@/lib/platform/blocking/model";
import { getRequestHeaders } from "@/utils/api";

type ScopeOptions = {
	current: { databaseConfigId: string; name: string; projectName: string } | null;
	currentProjectId: string | null;
	environments: { id: string; name: string; projectId: string; projectName: string }[];
	canBlockOrganization: boolean;
};

const LABEL = "font-medium text-stone-800 dark:text-stone-200";
const HELP = "text-xs text-stone-500 dark:text-stone-400";
const BADGE = "inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset";
const TONE: Record<TargetStatus, string> = {
	applied: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	removed: "bg-stone-100 text-stone-600 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
	pending: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	failed: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	not_supported: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, { ...init, headers: getRequestHeaders({ "Content-Type": "application/json" }) });
	const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok) throw new Error(typeof body.err === "string" ? body.err : getMessage().BLOCK_ACTION_FAILED);
	return body as T;
}

export function TargetRow({ target, onRetry, busy }: { target: BlockTargetView; onRetry?: () => void; busy?: boolean }) {
	const m = getMessage();
	const where = [target.projectName, target.environmentName].filter(Boolean).join(" / ");
	const words = target.reason ? m.BLOCK_REASON[target.reason] : null;
	return (
		<li className="flex flex-wrap items-start justify-between gap-2 p-2 text-sm">
			<div className="min-w-0 space-y-0.5">
				<div className="flex flex-wrap items-center gap-2">
					<span className={`${BADGE} ${TONE[target.status]}`}>{m.BLOCK_STATUS[target.status]}</span>
					<span className="font-medium text-stone-800 dark:text-stone-200">{m.BLOCK_LAYER[target.layer]}</span>
					<span className="truncate text-stone-600 dark:text-stone-300">{target.targetName}</span>
					{where ? <span className={HELP}>{where}</span> : null}
				</div>
				{words ? (
					<p className={HELP}>
						{words.text} {words.fix}
						{target.detail ? ` (${target.detail})` : ""}
					</p>
				) : null}
				{target.widened ? <p className={HELP}>{m.BLOCK_WIDENED}</p> : null}
				{target.hosts && target.hosts.total ? (
					<div className={HELP}>
						<p>{m.BLOCK_HOSTS_APPLIED(target.hosts.applied, target.hosts.total)}</p>
						{target.hosts.problems.length ? (
							<ul className="list-disc pl-4">
								{target.hosts.problems.map((p) => (
									<li key={p.hostname}>{m.BLOCK_HOST_PROBLEM(p.hostname, m.BLOCK_HOST_STATUS[p.status] ?? p.status, p.reason ? (m.BLOCK_HOST_REASON[p.reason] ?? p.reason) : null)}</li>
								))}
							</ul>
						) : null}
					</div>
				) : null}
			</div>
			{target.status === "failed" && target.retryable && onRetry ? (
				<Button size="sm" variant="outline" onClick={onRetry} disabled={busy}>
					<RotateCcw className="mr-1 h-3.5 w-3.5" />
					{m.BLOCK_RETRY}
				</Button>
			) : null}
		</li>
	);
}

export default function BlockDialog({ open, onClose, initialActor }: { open: boolean; onClose: () => void; initialActor?: { kind: BlockActorKind; value: string } }) {
	const m = getMessage();
	const initKind = initialActor?.kind ?? "ip";
	const initValue = initialActor?.value ?? "";
	const [options, setOptions] = useState<ScopeOptions | null>(null);
	const [kind, setKind] = useState<BlockActorKind>(initialActor?.kind ?? "ip");
	const [value, setValue] = useState(initialActor?.value ?? "");
	const [action, setAction] = useState<"block" | "challenge">("block");
	const [pathsText, setPathsText] = useState("");
	const [scope, setScope] = useState<BlockScopeKind>("environment");
	const [chosen, setChosen] = useState<string[]>([]);
	const [ttl, setTtl] = useState<number>(DEFAULT_TTL_MINUTES);
	const [widen, setWiden] = useState(false);
	const [reason, setReason] = useState("");
	const [block, setBlock] = useState<BlockView | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		setKind(initKind);
		setValue(initValue);
		setAction("block");
		setPathsText("");
		setScope("environment");
		setChosen([]);
		setTtl(DEFAULT_TTL_MINUTES);
		setWiden(false);
		setReason("");
		setBlock(null);
		setError(null);
		api<ScopeOptions>("/api/blocks/scope").then(setOptions, (e: unknown) => setError(e instanceof Error ? e.message : m.BLOCK_ACTION_FAILED));
	}, [open, initKind, initValue, m]);

	const refresh = useCallback(async (id: string) => {
		try {
			setBlock((await api<{ block: BlockView }>(`/api/blocks/${id}`)).block);
		} catch {
			// The last answer stays on screen; the next poll tries again.
		}
	}, []);

	// Live results: poll while anything is still pending (up to two minutes).
	useEffect(() => {
		if (!block || !block.summary.pending) return;
		const started = Date.now();
		const timer = setInterval(() => {
			if (Date.now() - started > 120_000) clearInterval(timer);
			else refresh(block.id);
		}, 3000);
		return () => clearInterval(timer);
	}, [block, refresh]);

	const projects = useMemo(() => {
		const out = new Map<string, { name: string; envs: ScopeOptions["environments"] }>();
		for (const e of options?.environments ?? []) out.set(e.projectId, { name: e.projectName, envs: [...(out.get(e.projectId)?.envs ?? []), e] });
		return Array.from(out.entries());
	}, [options]);

	const paths = pathsText.split(/\s+/).filter(Boolean);
	const submit = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await api<{ block: BlockView }>("/api/blocks", {
				method: "POST",
				body: JSON.stringify({
					actor: { kind, value },
					action,
					paths,
					scope: scope === "environments" ? { kind: scope, databaseConfigIds: chosen } : { kind: scope },
					ttlMinutes: ttl,
					widenPaths: widen,
					reason: reason.trim() || null,
				}),
			});
			setBlock(res.block);
		} catch (e) {
			setError(e instanceof Error ? e.message : m.BLOCK_ACTION_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const act = async (url: string) => {
		setBusy(true);
		setError(null);
		try {
			setBlock((await api<{ block: BlockView }>(url, { method: "POST", body: "{}" })).block);
		} catch (e) {
			setError(e instanceof Error ? e.message : m.BLOCK_ACTION_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const scopeChoices: { kind: BlockScopeKind; label: string; disabled: boolean }[] = [
		{ kind: "environment", label: options?.current ? m.BLOCK_SCOPE_THIS(options.current.name) : m.BLOCK_SCOPE_THIS_NONE, disabled: !options?.current },
		{ kind: "environments", label: m.BLOCK_SCOPE_CHOSEN, disabled: !options?.environments.length },
		{ kind: "project", label: m.BLOCK_SCOPE_PROJECT, disabled: !options?.currentProjectId },
		{ kind: "organization", label: m.BLOCK_SCOPE_ORGANIZATION, disabled: !options?.canBlockOrganization },
	];

	return (
		<Dialog open={open} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{block ? m.BLOCK_RESULT_TITLE(block.action, block.actor.value) : m.BLOCK_DIALOG_TITLE}</DialogTitle>
					<DialogDescription>{block ? m.BLOCK_RESULT_BODY(block.summary.applied, block.summary.failed, block.summary.not_supported, block.summary.pending) : m.BLOCK_DIALOG_BODY}</DialogDescription>
				</DialogHeader>
				{block ? (
					<div className="space-y-3">
						{!block.targets.some((t) => t.status === "applied") && !block.undoneAt ? <p className="rounded-md bg-amber-50 p-2 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">{m.BLOCK_NOTHING_APPLIED}</p> : null}
						{block.undoneAt ? <p className={HELP}>{m.BLOCK_UNDONE}</p> : <p className={HELP}>{m.BLOCK_EXPIRES(new Date(block.expiresAt).toLocaleString())}</p>}
						<ul className="divide-y divide-stone-200 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
							{block.targets.map((t) => (
								<TargetRow key={t.id} target={t} busy={busy} onRetry={block.undoneAt ? undefined : () => act(`/api/blocks/${block.id}/targets/${t.id}/retry`)} />
							))}
						</ul>
					</div>
				) : (
					<div className="space-y-4 text-sm">
						<div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
							<label className="space-y-1">
								<span className={LABEL}>{m.BLOCK_ACTOR_KIND}</span>
								<Select value={kind} onValueChange={(v) => setKind(v as BlockActorKind)}>
									<SelectTrigger>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{BLOCK_ACTOR_KINDS.map((k) => (
											<SelectItem key={k} value={k}>
												{m.BLOCK_ACTOR[k]}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</label>
							<label className="space-y-1">
								<span className={LABEL}>{m.BLOCK_ACTOR_VALUE}</span>
								<Input value={value} onChange={(e) => setValue(e.target.value)} placeholder={m.BLOCK_ACTOR_PLACEHOLDER[kind]} />
							</label>
						</div>
						<div className="space-y-1">
							<span className={LABEL}>{m.BLOCK_ACTION_LABEL}</span>
							<div className="flex gap-2">
								{(["block", "challenge"] as const).map((a) => (
									<Button key={a} size="sm" variant={action === a ? "default" : "outline"} onClick={() => setAction(a)}>
										{m.BLOCK_ACTION_NAME[a]}
									</Button>
								))}
							</div>
						</div>
						<label className="block space-y-1">
							<span className={LABEL}>{m.BLOCK_PATHS}</span>
							<Textarea rows={2} value={pathsText} onChange={(e) => setPathsText(e.target.value)} placeholder="/login /api/admin" spellCheck={false} />
							<span className={HELP}>{m.BLOCK_PATHS_HELP}</span>
						</label>
						{paths.length ? (
							<label className="flex items-start gap-2">
								<Checkbox checked={widen} onCheckedChange={(v) => setWiden(v === true)} />
								<span className={HELP}>{m.BLOCK_WIDEN}</span>
							</label>
						) : null}
						<div className="space-y-1">
							<span className={LABEL}>{m.BLOCK_SCOPE}</span>
							{scopeChoices.map((c) => (
								<label key={c.kind} className={`flex items-center gap-2 ${c.disabled ? "opacity-50" : ""}`}>
									<input type="radio" name="block-scope" checked={scope === c.kind} disabled={c.disabled} onChange={() => setScope(c.kind)} />
									<span className="text-stone-800 dark:text-stone-200">{c.label}</span>
								</label>
							))}
							{!options?.canBlockOrganization ? <p className={HELP}>{m.BLOCK_SCOPE_ORGANIZATION_HELP}</p> : null}
							{scope === "environments" ? (
								<div className="max-h-40 space-y-2 overflow-y-auto rounded-md border border-stone-200 p-2 dark:border-stone-800">
									{projects.map(([id, p]) => (
										<div key={id}>
											<p className="text-xs font-medium text-stone-600 dark:text-stone-300">{p.name}</p>
											{p.envs.map((e) => (
												<label key={e.id} className="flex items-center gap-2 py-0.5">
													<Checkbox checked={chosen.includes(e.id)} onCheckedChange={(v) => setChosen((ids) => (v ? [...ids, e.id] : ids.filter((x) => x !== e.id)))} />
													<span>{e.name}</span>
												</label>
											))}
										</div>
									))}
								</div>
							) : null}
						</div>
						<div className="grid gap-3 sm:grid-cols-2">
							<label className="space-y-1">
								<span className={LABEL}>{m.BLOCK_TTL}</span>
								<Select value={String(ttl)} onValueChange={(v) => setTtl(Number(v))}>
									<SelectTrigger>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{TTL_CHOICES_MINUTES.map((t) => (
											<SelectItem key={t} value={String(t)}>
												{m.BLOCK_TTL_CHOICE(t)}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</label>
							<label className="space-y-1">
								<span className={LABEL}>{m.BLOCK_REASON_LABEL}</span>
								<Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
							</label>
						</div>
					</div>
				)}
				{error ? <p className="rounded-md bg-red-50 p-2 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-300">{error}</p> : null}
				<DialogFooter>
					{block ? (
						<>
							{!block.undoneAt ? (
								<Button variant="outline" onClick={() => act(`/api/blocks/${block.id}/undo`)} disabled={busy}>
									<Undo2 className="mr-1 h-4 w-4" />
									{m.BLOCK_UNDO}
								</Button>
							) : null}
							<Button onClick={onClose}>{m.BLOCK_DONE}</Button>
						</>
					) : (
						<>
							<Button variant="outline" onClick={onClose} disabled={busy}>
								{m.BLOCK_CANCEL}
							</Button>
							<Button variant="destructive" onClick={submit} disabled={busy || !value.trim() || (scope === "environments" && !chosen.length)}>
								{busy ? m.BLOCK_SENDING : m.BLOCK_SUBMIT(action)}
							</Button>
						</>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
