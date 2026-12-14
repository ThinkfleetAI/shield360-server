"use client";

/**
 * SHIELD: Settings → Integrations → External firewalls.
 *
 * The cloud firewalls Shield360 manages its own entries in: attach one, test
 * the connection, see the rules on it (Shield360's and everyone else's), sync,
 * and see every problem in a plain sentence with the one thing to do about
 * it, most severe first. The server enforces who may do what; buttons only
 * follow its answer.
 */

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ListTree, Pencil, Plus, RefreshCw, ShieldCheck, Trash2, Zap } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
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
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import getMessage from "@/constants/messages";
import { CAPABILITIES, type EnvironmentRef, type ExternalFirewallView, type Issue, type IssueCode, type RemoteRuleView } from "@/lib/platform/external-firewalls/model";
import { formatDateTime } from "@/utils/date";
import FirewallForm, { SetupPanel } from "./firewall-form";
import { BADGE, FirewallApiError, firewallApi, HELP, issueText, LABEL, providerLabel, SEVERITY_TONE } from "./shared";

type ListResponse = {
	firewalls: ExternalFirewallView[];
	issues: Issue[];
	environments: EnvironmentRef[];
	canManage: boolean;
	awsPrincipalArn: string | null;
};

const STATUS_TONE = {
	ok: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	error: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	unchecked: "bg-stone-100 text-stone-600 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
} as const;

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="min-w-0">
			<dt className={HELP}>{label}</dt>
			<dd className="truncate text-sm text-stone-800 dark:text-stone-200">{children}</dd>
		</div>
	);
}

/** Which button fixes an issue. */
const FIX_ACTION: Partial<Record<IssueCode, "test" | "edit" | "sync">> = {
	auth_failed: "edit",
	forbidden: "test",
	not_found: "edit",
	misconfigured: "edit",
	never_tested: "test",
	no_environments: "edit",
	entries_failing: "sync",
	rate_limited: "sync",
	unavailable: "sync",
	conflict: "sync",
	rejected: "sync",
	quota: "sync",
	disabled: "edit",
};

function RulesDialog({ firewall, onClose }: { firewall: ExternalFirewallView | null; onClose: () => void }) {
	const m = getMessage();
	const [rules, setRules] = useState<RemoteRuleView[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (!firewall) return;
		setRules(null);
		setError(null);
		firewallApi<{ rules: RemoteRuleView[] }>(`/api/external-firewalls/${firewall.id}/rules`)
			.then((r) => setRules(r.rules))
			.catch((e: unknown) => {
				const code = e instanceof FirewallApiError ? (e.body.code as IssueCode | undefined) : undefined;
				setError(code ? `${issueText(code).text} ${issueText(code).fix}` : e instanceof Error ? e.message : m.EXTFW_ACTION_FAILED);
			});
	}, [firewall, m]);
	const owned = rules?.filter((r) => r.owned) ?? [];
	const others = rules?.filter((r) => !r.owned) ?? [];
	const list = (items: RemoteRuleView[]) => (
		<ul className="divide-y divide-stone-200 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
			{items.map((r) => (
				<li key={`${r.ref}-${r.name}`} className="space-y-0.5 p-2">
					<div className="flex items-center justify-between gap-2">
						<span className="truncate font-medium text-stone-800 dark:text-stone-200">{r.name}</span>
						<span className={HELP}>{r.action}</span>
					</div>
					<p className="truncate font-mono text-xs text-stone-500 dark:text-stone-400">{r.summary}</p>
				</li>
			))}
		</ul>
	);
	return (
		<Dialog open={!!firewall} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{m.EXTFW_RULES_TITLE(firewall?.name ?? "")}</DialogTitle>
					<DialogDescription>{m.EXTFW_RULES_BODY}</DialogDescription>
				</DialogHeader>
				{error ? (
					<p className="rounded-md bg-red-50 p-2 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-300">{error}</p>
				) : !rules ? (
					<Skeleton className="h-32 w-full" />
				) : (
					<div className="space-y-4 text-sm">
						<section className="space-y-1">
							<p className={LABEL}>{m.EXTFW_RULES_OWNED(owned.length)}</p>
							{owned.length ? list(owned) : <p className={HELP}>{m.EXTFW_RULES_OWNED_NONE}</p>}
						</section>
						<section className="space-y-1">
							<p className={LABEL}>{m.EXTFW_RULES_OTHERS(others.length)}</p>
							<p className={HELP}>{m.EXTFW_RULES_OTHERS_HELP}</p>
							{others.length ? list(others) : <p className={HELP}>{m.EXTFW_RULES_OTHERS_NONE}</p>}
						</section>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}

export default function ExternalFirewalls() {
	const m = getMessage();
	const [data, setData] = useState<ListResponse | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [form, setForm] = useState<{ open: boolean; firewall: ExternalFirewallView | null }>({ open: false, firewall: null });
	const [rulesOf, setRulesOf] = useState<ExternalFirewallView | null>(null);
	const [removing, setRemoving] = useState<{ firewall: ExternalFirewallView; cleanupFailed: boolean } | null>(null);
	const [busy, setBusy] = useState<string | null>(null);

	const load = useCallback(async () => {
		setLoadError(null);
		try {
			setData(await firewallApi<ListResponse>("/api/external-firewalls"));
		} catch (e) {
			setLoadError(e instanceof Error ? e.message : m.EXTFW_ACTION_FAILED);
		}
	}, [m]);

	useEffect(() => {
		load();
	}, [load]);

	const run = async (firewall: ExternalFirewallView, action: "test" | "sync") => {
		setBusy(`${action}:${firewall.id}`);
		try {
			if (action === "test") {
				const r = await firewallApi<{ ok: boolean; code?: IssueCode }>(`/api/external-firewalls/${firewall.id}/test`, { method: "POST" });
				if (r.ok) toast.success(m.EXTFW_TEST_OK);
				else if (r.code) toast.error(`${issueText(r.code).text} ${issueText(r.code).fix}`);
			} else {
				const r = await firewallApi<{ ok: boolean; add: unknown[]; remove: unknown[]; failed: { code: IssueCode }[]; code?: IssueCode }>(`/api/external-firewalls/${firewall.id}/sync`, {
					method: "POST",
					body: JSON.stringify({ apply: true }),
				});
				if (r.ok) toast.success(m.EXTFW_SYNC_OK(r.add.length, r.remove.length));
				else {
					const code = r.code ?? r.failed[0]?.code ?? "unavailable";
					toast.error(`${issueText(code).text} ${issueText(code).fix}`);
				}
			}
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.EXTFW_ACTION_FAILED);
		} finally {
			setBusy(null);
			load();
		}
	};

	const remove = async (keepRules: boolean) => {
		if (!removing) return;
		const firewall = removing.firewall;
		setBusy(`remove:${firewall.id}`);
		try {
			await firewallApi(`/api/external-firewalls/${firewall.id}${keepRules ? "?keepRules=1" : ""}`, { method: "DELETE" });
			toast.success(m.EXTFW_REMOVED);
			setRemoving(null);
		} catch (e) {
			if (e instanceof FirewallApiError && e.status === 409) setRemoving({ firewall, cleanupFailed: true });
			else toast.error(e instanceof Error ? e.message : m.EXTFW_ACTION_FAILED);
		} finally {
			setBusy(null);
			load();
		}
	};

	const fixIssue = (issue: Issue) => {
		const firewall = data?.firewalls.find((f) => f.id === issue.firewallId);
		if (!firewall) return;
		const action = FIX_ACTION[issue.code];
		if (action === "edit") setForm({ open: true, firewall });
		else if (action) run(firewall, action);
	};

	if (loadError) {
		return (
			<div className="flex items-start gap-3 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
				<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
				<div className="space-y-2">
					<p>{loadError}</p>
					<Button size="sm" variant="outline" onClick={load}>
						{m.EXTFW_RETRY}
					</Button>
				</div>
			</div>
		);
	}
	if (!data) {
		return (
			<div className="space-y-3">
				<Skeleton className="h-20 w-full" />
				<Skeleton className="h-32 w-full" />
			</div>
		);
	}

	const { firewalls, issues, canManage } = data;
	return (
		<div className="space-y-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className={HELP}>{m.EXTFW_INTRO}</p>
				<Button size="sm" onClick={() => setForm({ open: true, firewall: null })} disabled={!canManage} title={canManage ? undefined : m.EXTFW_NO_PERMISSION}>
					<Plus className="mr-1 h-4 w-4" />
					{m.EXTFW_ADD_BUTTON}
				</Button>
			</div>
			{!canManage ? <p className={HELP}>{m.EXTFW_NO_PERMISSION}</p> : null}

			{issues.length ? (
				<section className="space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" aria-label={m.EXTFW_ISSUES_TITLE}>
					<p className={LABEL}>{m.EXTFW_ISSUES_TITLE}</p>
					<ul className="space-y-2">
						{issues.map((issue) => {
							const words = issueText(issue.code);
							const action = FIX_ACTION[issue.code];
							return (
								<li key={`${issue.firewallId}-${issue.code}`} className="flex flex-wrap items-start justify-between gap-2 text-sm">
									<div className="min-w-0 space-y-0.5">
										<div className="flex items-center gap-2">
											<span className={`${BADGE} ${SEVERITY_TONE[issue.severity]}`}>{m.EXTFW_SEVERITY[issue.severity]}</span>
											<span className="font-medium text-stone-800 dark:text-stone-200">{issue.firewallName}</span>
										</div>
										<p className="text-stone-700 dark:text-stone-300">
											{words.text}
											{issue.detail && issue.code !== "entries_failing" ? <span className={`ml-1 ${HELP}`}>({issue.detail})</span> : null}
										</p>
										<p className={HELP}>{words.fix}</p>
									</div>
									{action && canManage ? (
										<Button size="sm" variant="outline" onClick={() => fixIssue(issue)} disabled={!!busy}>
											{m.EXTFW_FIX_ACTION[action]}
										</Button>
									) : null}
								</li>
							);
						})}
					</ul>
				</section>
			) : firewalls.length ? (
				<p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
					<CheckCircle2 className="h-4 w-4" />
					{m.EXTFW_NO_ISSUES}
				</p>
			) : null}

			{!firewalls.length ? (
				<div className="flex flex-col items-center gap-2 rounded-md border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<ShieldCheck className="h-6 w-6 text-stone-400" />
					<p className={LABEL}>{m.EXTFW_EMPTY_TITLE}</p>
					<p className={`max-w-lg ${HELP}`}>{m.EXTFW_EMPTY_BODY}</p>
				</div>
			) : (
				<ul className="space-y-3">
					{firewalls.map((f) => {
						const caps = CAPABILITIES[f.provider];
						return (
							<li key={f.id} className="space-y-3 rounded-md border border-stone-200 p-4 dark:border-stone-800">
								<div className="flex flex-wrap items-start justify-between gap-2">
									<div className="min-w-0 space-y-1">
										<div className="flex flex-wrap items-center gap-2">
											<span className="font-medium text-stone-900 dark:text-stone-100">{f.name}</span>
											<span className={`${BADGE} ${STATUS_TONE[f.status]}`}>{f.enabled ? m.EXTFW_STATUS[f.status] : m.EXTFW_STATUS_DISABLED}</span>
											{f.unverified ? <span className={`${BADGE} ${SEVERITY_TONE.info}`}>{m.EXTFW_UNVERIFIED_SHORT}</span> : null}
										</div>
										<p className={HELP}>{providerLabel(f.provider)}</p>
									</div>
									<div className="flex flex-wrap gap-1">
										<Button size="sm" variant="outline" onClick={() => run(f, "test")} disabled={!canManage || !!busy}>
											<Zap className="mr-1 h-3.5 w-3.5" />
											{m.EXTFW_TEST}
										</Button>
										<Button size="sm" variant="outline" onClick={() => run(f, "sync")} disabled={!canManage || !!busy || !f.enabled}>
											<RefreshCw className={`mr-1 h-3.5 w-3.5 ${busy === `sync:${f.id}` ? "animate-spin" : ""}`} />
											{m.EXTFW_SYNC}
										</Button>
										<Button size="sm" variant="outline" onClick={() => setRulesOf(f)}>
											<ListTree className="mr-1 h-3.5 w-3.5" />
											{m.EXTFW_RULES}
										</Button>
										<Button size="sm" variant="ghost" onClick={() => setForm({ open: true, firewall: f })} disabled={!canManage} aria-label={m.EXTFW_EDIT}>
											<Pencil className="h-3.5 w-3.5" />
										</Button>
										<Button size="sm" variant="ghost" onClick={() => setRemoving({ firewall: f, cleanupFailed: false })} disabled={!canManage} aria-label={m.EXTFW_REMOVE}>
											<Trash2 className="h-3.5 w-3.5" />
										</Button>
									</div>
								</div>
								<dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
									<Fact label={m.EXTFW_FACT_ENVIRONMENTS}>{f.environments.length ? f.environments.map((e) => `${e.projectName} / ${e.name}`).join(", ") : m.EXTFW_FACT_NONE}</Fact>
									<Fact label={m.EXTFW_FACT_MANAGED}>{m.EXTFW_FACT_MANAGED_VALUE(f.managed.applied, f.managed.pending, f.managed.failed)}</Fact>
									<Fact label={m.EXTFW_FACT_CHECKED}>{f.lastCheckedAt ? formatDateTime(f.lastCheckedAt) : m.EXTFW_FACT_NEVER}</Fact>
									<Fact label={m.EXTFW_FACT_SYNCED}>{f.lastSyncedAt ? formatDateTime(f.lastSyncedAt) : m.EXTFW_FACT_NEVER}</Fact>
								</dl>
								<p className={HELP}>
									{caps.actors.length ? m.EXTFW_CAN_ENFORCE(caps.actors.map((a) => m.EXTFW_ACTOR[a]).join(", "), caps.actions.map((a) => m.EXTFW_ACTION[a]).join(", "), caps.paths) : m.EXTFW_CANNOT_BLOCK[f.provider] ?? m.EXTFW_CANNOT_BLOCK_GENERIC}
								</p>
								{f.status !== "ok" && (f.provider === "aws_waf" || f.provider === "aws_security_group") ? (
									<SetupPanel provider={f.provider} config={f.config} externalId={f.externalId} awsPrincipalArn={data.awsPrincipalArn} />
								) : null}
							</li>
						);
					})}
				</ul>
			)}

			<FirewallForm
				open={form.open}
				firewall={form.firewall}
				environments={data.environments}
				awsPrincipalArn={data.awsPrincipalArn}
				onClose={() => setForm({ open: false, firewall: null })}
				onSaved={() => {
					setForm({ open: false, firewall: null });
					load();
				}}
			/>
			<RulesDialog firewall={rulesOf} onClose={() => setRulesOf(null)} />
			<AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.EXTFW_REMOVE_TITLE(removing?.firewall.name ?? "")}</AlertDialogTitle>
						<AlertDialogDescription>{removing?.cleanupFailed ? m.EXTFW_REMOVE_CLEANUP_FAILED : m.EXTFW_REMOVE_BODY}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.EXTFW_CANCEL}</AlertDialogCancel>
						{removing?.cleanupFailed ? (
							<AlertDialogAction onClick={(e) => (e.preventDefault(), remove(true))}>{m.EXTFW_REMOVE_KEEP_RULES}</AlertDialogAction>
						) : (
							<AlertDialogAction onClick={(e) => (e.preventDefault(), remove(false))}>{m.EXTFW_REMOVE}</AlertDialogAction>
						)}
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
