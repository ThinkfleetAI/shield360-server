"use client";

/**
 * SHIELD: Alerts → Routing test — "why didn't I get paged?". Pick an alert
 * from the inbox (?alert=<id>) or make one up (kind and severity), and see,
 * rule by rule, whether it would be sent, where, and why not. Nothing is
 * sent unless someone who may test channels sends it to one for real.
 */

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
import getMessage from "@/constants/messages";
import type { ExplainResult, ExplainRule } from "@/lib/alerts/silences-shared";
import { formatDateTime } from "@/utils/date";
import { alertsApi, Empty, Failed, Field, Forbidden, Loading, SELECT_CLASSES, useAlertsMeta, useScopeKey, AlertsApiError } from "./parts";

const OUTCOME_TONE: Record<ExplainRule["outcome"], string> = {
	now: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	deferred: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	held: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	no: "bg-stone-100 text-stone-600 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
};

type State = { state: "idle" } | { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: ExplainResult };

export default function RoutingExplain() {
	const m = getMessage();
	const params = useSearchParams();
	const meta = useAlertsMeta();
	const scopeKey = useScopeKey();
	const [alertId, setAlertId] = useState(params.get("alert") || "");
	const [kind, setKind] = useState("");
	const [severity, setSeverity] = useState("warning");
	const [result, setResult] = useState<State>({ state: "idle" });
	const [sending, setSending] = useState<string | null>(null);
	const [confirm, setConfirm] = useState<{ id: string; name: string } | null>(null);
	const canManage = meta.state === "ready" && meta.data.canManage;

	const explain = async (body: Record<string, unknown>) => {
		setResult({ state: "loading" });
		try {
			setResult({ state: "ready", data: await alertsApi<ExplainResult>("/api/alerting/explain", { method: "POST", body: JSON.stringify(body) }) });
		} catch (err) {
			const message = err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED;
			setResult(err instanceof AlertsApiError && err.status === 403 ? { state: "forbidden", message } : { state: "error", message });
		}
	};
	const submit = () => explain(alertId.trim() ? { alertId: alertId.trim() } : { kind, severity });

	// An alert picked in the inbox is explained at once, and again when the project changes.
	useEffect(() => {
		const picked = params.get("alert");
		if (picked && scopeKey !== null) explain({ alertId: picked });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [params, scopeKey]);

	useEffect(() => {
		if (!kind && meta.state === "ready" && meta.data.kinds.length) setKind(meta.data.kinds[0].kind);
	}, [kind, meta]);

	const sendForReal = async (channelId: string) => {
		if (result.state !== "ready") return;
		setSending(channelId);
		try {
			const sent = await alertsApi<{ ok: boolean; error: string | null }>("/api/alerting/explain/send", {
				method: "POST",
				body: JSON.stringify({ kind: result.data.event.kind, severity: result.data.event.severity, channelId }),
			});
			if (sent.ok) toast.success(m.ALERTS_ROUTING_SENT);
			else toast.error(sent.error || m.ALERTS_ROUTING_SEND_FAILED);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_ROUTING_SEND_FAILED);
		} finally {
			setSending(null);
		}
	};

	if (meta.state === "loading") return <Loading />;
	if (meta.state === "forbidden") return <Forbidden message={meta.message} />;
	if (meta.state === "error") return <Failed message={meta.message} onRetry={submit} />;

	return (
		<div className="flex flex-col gap-3">
			<p className="text-sm text-stone-600 dark:text-stone-300">{m.ALERTS_ROUTING_INTRO}</p>
			<form
				className="grid gap-2 rounded-lg border border-stone-200 bg-white p-4 sm:grid-cols-[1fr_1fr_10rem_auto] sm:items-end dark:border-stone-800 dark:bg-stone-900"
				onSubmit={(e) => {
					e.preventDefault();
					submit();
				}}
			>
				<Field label={m.ALERTS_ROUTING_ALERT_ID} help={m.ALERTS_ROUTING_ALERT_ID_HELP}>
					<Input value={alertId} maxLength={64} onChange={(e) => setAlertId(e.target.value)} />
				</Field>
				<Field label={m.ALERTS_ROUTING_KIND}>
					<select className={SELECT_CLASSES} value={kind} disabled={!!alertId.trim()} onChange={(e) => setKind(e.target.value)}>
						{meta.data.kinds.map((k) => (
							<option key={k.kind} value={k.kind}>
								{k.kind}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.ALERTS_FIELD_SEVERITY}>
					<select className={SELECT_CLASSES} value={severity} disabled={!!alertId.trim()} onChange={(e) => setSeverity(e.target.value)}>
						<option value="info">{m.ALERT_SEVERITY_INFO}</option>
						<option value="warning">{m.ALERT_SEVERITY_WARNING}</option>
						<option value="critical">{m.ALERT_SEVERITY_CRITICAL}</option>
					</select>
				</Field>
				<Button type="submit" disabled={result.state === "loading" || (!alertId.trim() && !kind)}>
					{m.ALERTS_ROUTING_EXPLAIN}
				</Button>
			</form>

			{result.state === "idle" ? null : result.state === "loading" ? (
				<Loading />
			) : result.state === "forbidden" ? (
				<Forbidden message={result.message} />
			) : result.state === "error" ? (
				<Failed message={result.message} onRetry={submit} />
			) : !result.data.rules.length ? (
				<Empty>{m.ALERTS_ROUTING_NO_RULES}</Empty>
			) : (
				<>
					<p className="text-sm font-medium text-stone-800 dark:text-stone-200" role="status">
						{result.data.channelIds.length
							? m.ALERTS_ROUTING_SUMMARY(result.data.event.kind, result.data.channelIds.length)
							: m.ALERTS_ROUTING_SUMMARY_NONE(result.data.event.kind)}
					</p>
					<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
						{result.data.rules.map((rule) => (
							<li key={rule.ruleId} className="space-y-1.5 px-4 py-3">
								<div className="flex flex-wrap items-center gap-2">
									<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{rule.name}</span>
									<span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${OUTCOME_TONE[rule.outcome]}`}>
										{m.ALERTS_ROUTING_OUTCOME[rule.outcome]}
									</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">{m.ALERTS_RULE_TYPE_LABELS[rule.type] || rule.type}</span>
								</div>
								<ul className="list-inside list-disc text-xs text-stone-600 dark:text-stone-300">
									{rule.reasons.map((r) => (
										<li key={r.code}>{r.message}</li>
									))}
								</ul>
								{rule.matched && rule.channels.length ? (
									<div className="flex flex-wrap items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
										<span>{m.ALERTS_FIELD_CHANNELS}:</span>
										{rule.channels.map((c) => (
											<span key={c.id} className="inline-flex items-center gap-1">
												<span className={c.enabled ? "" : "line-through"}>{c.name}</span>
												{canManage && c.enabled ? (
													<Button
														size="sm"
														variant="ghost"
														className="h-6 px-1.5"
														disabled={sending === c.id}
														onClick={() => setConfirm({ id: c.id, name: c.name })}
														aria-label={m.ALERTS_ROUTING_SEND(c.name)}
														title={m.ALERTS_ROUTING_SEND(c.name)}
													>
														<Send className="h-3 w-3" aria-hidden />
													</Button>
												) : null}
											</span>
										))}
									</div>
								) : null}
								{rule.matched && rule.escalation ? (
									<p className="text-xs text-stone-500 dark:text-stone-400">
										{m.ALERTS_ROUTING_ESCALATION(rule.escalation.afterMinutes, rule.escalation.channels.map((c) => c.name).join(", "))}
									</p>
								) : null}
								{rule.deferredUntil ? <p className="text-xs text-sky-700 dark:text-sky-400">{m.ALERTS_ROUTING_DEFERRED(formatDateTime(rule.deferredUntil))}</p> : null}
							</li>
						))}
					</ul>
				</>
			)}
			<AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{confirm ? m.ALERTS_ROUTING_SEND(confirm.name) : ""}</AlertDialogTitle>
						<AlertDialogDescription>{m.ALERTS_ROUTING_SEND_CONFIRM}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.ALERTS_CANCEL}</AlertDialogCancel>
						<AlertDialogAction
							onClick={() => {
								if (confirm) sendForReal(confirm.id);
								setConfirm(null);
							}}
						>
							{m.ALERTS_ROUTING_SEND_ACTION}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
