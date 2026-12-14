"use client";

// SHIELD: auditor access — invite an external auditor to read one
// environment's compliance evidence until a date, and see who has that
// access, until when, and whose has ended. The server enforces all of it on
// every request; this only offers what the route would accept. An Auditor is
// removed, or a pending invitation cancelled, from the members list above.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, UserCheck } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

type AuditorRow = {
	id: string;
	email: string;
	name: string | null;
	status: "active" | "expired" | "pending";
	expiresAt: string | null;
	environment: string | null;
	projectName: string | null;
};
type Environment = { databaseConfigId: string; environment: string; projectName: string };
type View = { auditors: AuditorRow[]; environments: Environment[]; maxDays: number; maxActive: number; latestExpiry: string };

const day = (value: string) => formatDateTime(value, { dateStyle: "medium" });

function tomorrow(): string {
	const now = new Date();
	return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString().slice(0, 10);
}

/** An Auditor's role in the members list: until when, or expired. */
export function AuditorBadge({ expiresAt, ended }: { expiresAt: string | null; ended: boolean }) {
	const m = getMessage();
	return (
		<Badge
			variant="outline"
			className={`h-5 px-2 text-xs ${ended ? "border-red-300 text-red-700 dark:border-red-900 dark:text-red-300" : ""}`}
			title={expiresAt ? day(expiresAt) : undefined}
		>
			{ended ? m.AUDITOR_EXPIRED : expiresAt ? m.AUDITOR_UNTIL(day(expiresAt)) : m.AUDITOR_ROLE_NAME}
		</Badge>
	);
}

export default function AuditorAccessSection({ onChanged }: { onChanged?: () => void }) {
	const m = getMessage();
	const [view, setView] = useState<View | null>(null);
	const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
	const [email, setEmail] = useState("");
	const [environment, setEnvironment] = useState("");
	const [expiresOn, setExpiresOn] = useState("");
	const [saving, setSaving] = useState(false);
	const minDay = useMemo(() => tomorrow(), []);

	const load = useCallback(async () => {
		setState("loading");
		try {
			const response = await fetch("/api/organisation/auditors", { headers: getRequestHeaders({}) });
			const body = (await response.json().catch(() => null)) as { data?: View } | null;
			if (!response.ok || !body?.data) throw new Error(String(response.status));
			setView(body.data);
			setState("ready");
		} catch {
			setState("failed");
		}
	}, []);

	useEffect(() => {
		void load();
	}, [load]);

	const invalidExpiry = !!expiresOn && (!view || expiresOn < minDay || expiresOn > view.latestExpiry);
	const canInvite = !!email.trim() && !!environment && !!expiresOn && !invalidExpiry && !saving;

	const invite = async () => {
		setSaving(true);
		try {
			const response = await fetch("/api/organisation/auditors", {
				method: "POST",
				headers: { ...getRequestHeaders({}), "Content-Type": "application/json" },
				body: JSON.stringify({ email: email.trim(), databaseConfigId: environment, expiresOn }),
			});
			const body = (await response.json().catch(() => null)) as { data?: { added: boolean }; err?: string } | null;
			if (!response.ok || !body?.data) {
				toast.error(body?.err || m.AUDITOR_INVITE_FAILED, { id: "auditor-invite" });
				return;
			}
			toast.success(body.data.added ? m.AUDITOR_ADDED : m.AUDITOR_INVITED, { id: "auditor-invite" });
			setEmail("");
			setExpiresOn("");
			await load();
			onChanged?.();
		} catch {
			toast.error(m.AUDITOR_INVITE_FAILED, { id: "auditor-invite" });
		} finally {
			setSaving(false);
		}
	};

	return (
		<section className="flex flex-col gap-3" data-testid="auditor-access">
			<div>
				<h3 className="flex items-center gap-1.5 text-sm font-semibold text-stone-900 dark:text-stone-100">
					<UserCheck className="h-4 w-4" />
					{m.AUDITOR_SECTION_TITLE}
				</h3>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.AUDITOR_SECTION_DESCRIPTION(view?.maxDays ?? 180)}</p>
			</div>

			{state === "loading" && !view ? (
				<div className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
					<Loader2 className="h-3.5 w-3.5 animate-spin" />
					{m.AUDITOR_LOADING}
				</div>
			) : state === "failed" && !view ? (
				<div className="flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
					<span>{m.AUDITOR_LOAD_FAILED}</span>
					<Button size="sm" variant="outline" className="h-7" onClick={() => void load()}>
						{m.CONTROLS_RETRY}
					</Button>
				</div>
			) : view ? (
				<>
					<div className="flex flex-wrap items-end gap-2">
						<div className="flex flex-col gap-1">
							<Label htmlFor="auditor-email" className="text-xs">{m.AUDITOR_EMAIL}</Label>
							<Input id="auditor-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="h-8 w-[220px] text-xs" />
						</div>
						<div className="flex flex-col gap-1">
							<Label className="text-xs">{m.AUDITOR_ENVIRONMENT}</Label>
							<Select value={environment} onValueChange={setEnvironment} disabled={!view.environments.length}>
								<SelectTrigger className="h-8 w-[220px] text-xs" aria-label={m.AUDITOR_ENVIRONMENT}>
									<SelectValue placeholder={view.environments.length ? m.AUDITOR_ENVIRONMENT_PLACEHOLDER : m.AUDITOR_NO_ENVIRONMENTS} />
								</SelectTrigger>
								<SelectContent>
									{view.environments.map((env) => (
										<SelectItem key={env.databaseConfigId} value={env.databaseConfigId} className="text-xs">
											{m.AUDITOR_ENVIRONMENT_LABEL(env.projectName, env.environment)}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
						<div className="flex flex-col gap-1">
							<Label htmlFor="auditor-expiry" className="text-xs">{m.AUDITOR_EXPIRY}</Label>
							<Input
								id="auditor-expiry"
								type="date"
								required
								min={minDay}
								max={view.latestExpiry}
								value={expiresOn}
								onChange={(e) => setExpiresOn(e.target.value)}
								className="h-8 w-[160px] text-xs"
							/>
						</div>
						<Button size="sm" className="h-8" onClick={invite} disabled={!canInvite}>
							{saving ? m.INVITING : m.AUDITOR_INVITE}
						</Button>
					</div>
					{invalidExpiry ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.AUDITOR_EXPIRY_REQUIRED(view.maxDays)}</p> : null}
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.AUDITOR_SEATS_NOTE(view.maxActive)}</p>
					{view.auditors.length ? (
						<ul className="flex flex-col divide-y divide-stone-100 text-xs dark:divide-stone-800/60">
							{view.auditors.map((a) => (
								<li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
									<span className="font-medium text-stone-900 dark:text-stone-100">{a.name || a.email}</span>
									<Badge
										variant="outline"
										className={`h-5 px-2 text-[11px] ${a.status === "expired" ? "border-red-300 text-red-700 dark:border-red-900 dark:text-red-300" : ""}`}
									>
										{m.AUDITOR_STATUS[a.status]}
									</Badge>
									<span className="text-stone-600 dark:text-stone-300">
										{a.projectName && a.environment ? m.AUDITOR_ENVIRONMENT_LABEL(a.projectName, a.environment) : m.AUDITOR_ENVIRONMENT_GONE}
									</span>
									{a.expiresAt ? <span className="text-stone-500 dark:text-stone-400">{m.AUDITOR_UNTIL(day(a.expiresAt))}</span> : null}
								</li>
							))}
						</ul>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.AUDITOR_NONE}</p>
					)}
				</>
			) : null}
		</section>
	);
}
