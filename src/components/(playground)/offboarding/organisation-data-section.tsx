"use client";

/**
 * Settings → Organisation: export everything, and close the organisation.
 *
 * Every member sees whether the organisation is closing. Only its owner can
 * export or close it; the server decides that, and this reads the answer
 * (`canManage`) rather than guessing from the member list.
 */

import { useCallback, useEffect, useState } from "react";
import { Archive, Loader2, RotateCcw, XCircle } from "lucide-react";
import { toast } from "sonner";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import ExportList, { type ExportRow } from "@/components/(playground)/offboarding/export-list";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { useDemoSnapshot } from "@/components/(playground)/demo/demo-banner";

type Closure = {
	status: "active" | "closing";
	terminationReason: string | null;
	deletionScheduledFor: string | null;
	deletionBlockedReason: string | null;
	retentionDays: number;
	canManage: boolean;
	immediateAllowed: boolean;
};

async function call(url: string, method = "GET", body?: unknown) {
	const response = await fetch(url, {
		method,
		headers: getRequestHeaders({ "Content-Type": "application/json" }),
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	});
	const json = await response.json().catch(() => ({}));
	return { ok: response.ok, status: response.status, json };
}

export default function OrganisationDataSection({ organisationName }: { organisationName: string }) {
	const m = getMessage();
	// SHIELD: demo — nobody closes the shared demo organisation (the server refuses it too).
	const inDemo = Boolean(useDemoSnapshot());
	const [closure, setClosure] = useState<Closure | null>(null);
	const [exports, setExports] = useState<ExportRow[]>([]);
	const [loading, setLoading] = useState(true);
	const [failed, setFailed] = useState(false);
	const [busy, setBusy] = useState(false);
	const [confirm, setConfirm] = useState("");
	const [immediate, setImmediate] = useState(false);

	const load = useCallback(async () => {
		const status = await call("/api/organisation/closure").catch(() => null);
		if (!status?.ok) {
			setFailed(true);
			setLoading(false);
			return;
		}
		setFailed(false);
		setClosure(status.json.data);
		if (status.json.data?.canManage) {
			const list = await call("/api/organisation/export").catch(() => null);
			setExports(list?.ok ? list.json.data || [] : []);
		}
		setLoading(false);
	}, []);

	useEffect(() => {
		load();
	}, [load]);

	// While an export is being built, look again every few seconds.
	useEffect(() => {
		if (!exports.some((e) => e.status === "queued" || e.status === "running")) return;
		const timer = setInterval(load, 5000);
		return () => clearInterval(timer);
	}, [exports, load]);

	const startExport = async () => {
		setBusy(true);
		const result = await call("/api/organisation/export", "POST").catch(() => null);
		setBusy(false);
		if (!result?.ok) {
			toast.error(result?.json?.err || m.OFFBOARDING_EXPORT_FAILED);
			return;
		}
		toast.success(m.OFFBOARDING_EXPORT_QUEUED);
		load();
	};

	const close = async () => {
		setBusy(true);
		const result = await call("/api/organisation/closure", "POST", { confirm, immediate }).catch(() => null);
		setBusy(false);
		if (!result?.ok) {
			toast.error(result?.json?.err || m.OFFBOARDING_CLOSE_FAILED);
			return;
		}
		setConfirm("");
		toast.success(m.OFFBOARDING_CLOSED_TOAST);
		load();
	};

	const cancelClosure = async () => {
		setBusy(true);
		const result = await call("/api/organisation/closure", "DELETE").catch(() => null);
		setBusy(false);
		if (!result?.ok) {
			toast.error(result?.json?.err || m.OFFBOARDING_CLOSE_FAILED);
			return;
		}
		toast.success(m.OFFBOARDING_CANCELLED);
		load();
	};

	if (loading) {
		return (
			<div className="flex items-center gap-2 px-4 py-4 text-xs text-stone-500 dark:text-stone-400">
				<Loader2 className="h-3.5 w-3.5 animate-spin" />
				{m.OFFBOARDING_LOADING}
			</div>
		);
	}
	if (failed || !closure) {
		return <p className="px-4 py-4 text-xs text-destructive">{m.OFFBOARDING_LOAD_FAILED}</p>;
	}

	const closing = closure.status === "closing";
	const deletionDate = closure.deletionScheduledFor ? new Date(closure.deletionScheduledFor).toLocaleDateString() : "-";

	return (
		<div className="space-y-4 border-t border-stone-200 px-4 pb-4 pt-4 dark:border-stone-800">
			{closing ? (
				<div className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
					<p>{m.OFFBOARDING_CLOSED_BANNER(deletionDate)}</p>
					<p>
						{closure.terminationReason === "subscription_ended"
							? m.OFFBOARDING_CLOSED_REASON_SUBSCRIPTION
							: closure.terminationReason === "idle_free"
								? m.OFFBOARDING_CLOSED_REASON_IDLE
								: m.OFFBOARDING_CLOSED_REASON_OWNER}
					</p>
					{closure.deletionBlockedReason?.startsWith("legal_hold") ? <p>{m.OFFBOARDING_HELD_BANNER}</p> : null}
					{closure.deletionBlockedReason === "failed" ? <p>{m.OFFBOARDING_DELETION_FAILED_BANNER}</p> : null}
					{closure.canManage ? (
						<Button variant="outline" size="sm" className="mt-2 h-7 text-xs" disabled={busy} onClick={cancelClosure}>
							<RotateCcw className="mr-1.5 h-3.5 w-3.5" />
							{m.OFFBOARDING_CANCEL_BUTTON}
						</Button>
					) : null}
				</div>
			) : null}

			<div className="space-y-2">
				<h4 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.OFFBOARDING_SECTION_TITLE}</h4>
				<p className="text-xs text-muted-foreground">{m.OFFBOARDING_SECTION_DESCRIPTION}</p>
				{closure.canManage ? (
					<>
						<DemoReadOnly>
							<Button variant="outline" size="sm" className="h-8" disabled={busy} onClick={startExport}>
								<Archive className="mr-1.5 h-3.5 w-3.5" />
								{m.OFFBOARDING_EXPORT_BUTTON}
							</Button>
						</DemoReadOnly>
						<ExportList rows={exports} />
					</>
				) : (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.OFFBOARDING_OWNER_HINT}</p>
				)}
			</div>

			{closure.canManage && !closing && !inDemo ? (
				<div className="space-y-2">
					<h4 className="text-sm font-medium text-destructive">{m.OFFBOARDING_CLOSE_TITLE}</h4>
					<p className="text-xs text-muted-foreground">{m.OFFBOARDING_CLOSE_DESCRIPTION(closure.retentionDays)}</p>
					<AlertDialog>
						<AlertDialogTrigger asChild>
							<Button variant="destructive" size="sm" className="h-8" disabled={busy}>
								<XCircle className="mr-1.5 h-3.5 w-3.5" />
								{m.OFFBOARDING_CLOSE_BUTTON}
							</Button>
						</AlertDialogTrigger>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>{m.OFFBOARDING_CLOSE_TITLE}</AlertDialogTitle>
								<AlertDialogDescription>{m.OFFBOARDING_CLOSE_DESCRIPTION(closure.retentionDays)}</AlertDialogDescription>
							</AlertDialogHeader>
							<div className="space-y-3">
								<Label htmlFor="close-confirm" className="text-xs">
									{m.OFFBOARDING_CLOSE_CONFIRM_LABEL(organisationName)}
								</Label>
								<Input id="close-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
								{closure.immediateAllowed ? (
									<label className="flex items-start gap-2 text-xs text-stone-600 dark:text-stone-300">
										<Checkbox checked={immediate} onCheckedChange={(v) => setImmediate(v === true)} />
										<span>{m.OFFBOARDING_CLOSE_IMMEDIATE}</span>
									</label>
								) : null}
							</div>
							<AlertDialogFooter>
								<AlertDialogCancel>{m.CANCEL}</AlertDialogCancel>
								<Button
									variant="destructive"
									disabled={busy || confirm.trim() !== organisationName.trim()}
									onClick={close}
								>
									{m.OFFBOARDING_CLOSE_BUTTON}
								</Button>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
				</div>
			) : null}
		</div>
	);
}
