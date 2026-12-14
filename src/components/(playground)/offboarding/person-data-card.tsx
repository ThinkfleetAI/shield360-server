"use client";

/**
 * One person's data, for answering their access or erasure request.
 *
 * Shown on the person's page. The server decides who may use it (the
 * permission to change what is collected); a caller without it sees why the
 * buttons are unavailable.
 */

import { useCallback, useEffect, useState } from "react";
import { Archive, Loader2, Trash2 } from "lucide-react";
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
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";

async function call(url: string, method = "GET", body?: unknown) {
	const response = await fetch(url, {
		method,
		headers: getRequestHeaders({ "Content-Type": "application/json" }),
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	});
	const json = await response.json().catch(() => ({}));
	return { ok: response.ok, status: response.status, json };
}

export default function PersonDataCard({ userName }: { userName: string }) {
	const m = getMessage();
	const [rows, setRows] = useState<ExportRow[]>([]);
	const [loading, setLoading] = useState(true);
	const [forbidden, setForbidden] = useState(false);
	const [failed, setFailed] = useState(false);
	const [busy, setBusy] = useState(false);
	const [confirm, setConfirm] = useState("");
	const [stopCollecting, setStopCollecting] = useState(false);

	const load = useCallback(async () => {
		const result = await call(`/api/visibility/person-data?user=${encodeURIComponent(userName)}`).catch(() => null);
		setLoading(false);
		if (result?.status === 403) {
			setForbidden(true);
			return;
		}
		if (!result?.ok) {
			setFailed(true);
			return;
		}
		setFailed(false);
		setRows(result.json.data || []);
	}, [userName]);

	useEffect(() => {
		setLoading(true);
		setForbidden(false);
		load();
	}, [load]);

	useEffect(() => {
		if (!rows.some((r) => r.status === "queued" || r.status === "running")) return;
		const timer = setInterval(load, 5000);
		return () => clearInterval(timer);
	}, [rows, load]);

	const startExport = async () => {
		setBusy(true);
		const result = await call("/api/visibility/person-data", "POST", { action: "export", userName }).catch(() => null);
		setBusy(false);
		if (!result?.ok) {
			toast.error(result?.json?.err || m.PERSON_DATA_FAILED);
			return;
		}
		toast.success(m.PERSON_DATA_EXPORT_QUEUED);
		load();
	};

	const erase = async () => {
		setBusy(true);
		const result = await call("/api/visibility/person-data", "POST", { action: "erase", userName, confirm, stopCollecting }).catch(() => null);
		setBusy(false);
		setConfirm("");
		setStopCollecting(false);
		if (!result) {
			toast.error(m.PERSON_DATA_FAILED);
			return;
		}
		if (result.status === 207) {
			toast.warning(m.PERSON_DATA_ERASE_PARTIAL(Object.keys(result.json.data?.failed || {}).length));
			return;
		}
		if (!result.ok) {
			toast.error(result.json?.err || m.PERSON_DATA_FAILED);
			return;
		}
		toast.success(m.PERSON_DATA_ERASED(result.json.data?.total || 0));
	};

	return (
		<div className="flex flex-col gap-3 rounded-md border border-stone-200 p-4 dark:border-stone-800">
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.PERSON_DATA_DESCRIPTION}</p>
			{loading ? (
				<div className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
					<Loader2 className="h-3.5 w-3.5 animate-spin" />
					{m.OFFBOARDING_LOADING}
				</div>
			) : forbidden ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.PERSON_DATA_FORBIDDEN}</p>
			) : failed ? (
				<p className="text-xs text-destructive">{m.PERSON_DATA_FAILED}</p>
			) : (
				<>
					<div className="flex flex-wrap gap-2">
						<Button variant="outline" size="sm" className="h-8" disabled={busy} onClick={startExport}>
							<Archive className="mr-1.5 h-3.5 w-3.5" />
							{m.PERSON_DATA_EXPORT}
						</Button>
						<AlertDialog>
							<AlertDialogTrigger asChild>
								<Button variant="destructive" size="sm" className="h-8" disabled={busy}>
									<Trash2 className="mr-1.5 h-3.5 w-3.5" />
									{m.PERSON_DATA_ERASE}
								</Button>
							</AlertDialogTrigger>
							<AlertDialogContent>
								<AlertDialogHeader>
									<AlertDialogTitle>{m.PERSON_DATA_ERASE_CONFIRM_TITLE}</AlertDialogTitle>
									<AlertDialogDescription>{m.PERSON_DATA_ERASE_CONFIRM_BODY(userName)}</AlertDialogDescription>
								</AlertDialogHeader>
								<Label htmlFor="erase-confirm" className="text-xs">
									{m.PERSON_DATA_ERASE_CONFIRM_LABEL(userName)}
								</Label>
								<Input id="erase-confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
								<div className="flex items-start gap-2">
									<Checkbox
										id="erase-stop-collecting"
										className="mt-0.5"
										checked={stopCollecting}
										disabled={busy}
										onCheckedChange={(value) => setStopCollecting(value === true)}
									/>
									<div className="flex flex-col gap-1">
										<Label htmlFor="erase-stop-collecting" className="text-xs">
											{m.PERSON_DATA_STOP_COLLECTING}
										</Label>
										<p className="text-xs text-stone-500 dark:text-stone-400">{m.PERSON_DATA_STOP_COLLECTING_HELP}</p>
									</div>
								</div>
								<AlertDialogFooter>
									<AlertDialogCancel>{m.CANCEL}</AlertDialogCancel>
									<Button variant="destructive" disabled={busy || confirm.trim() !== userName.trim()} onClick={erase}>
										{m.PERSON_DATA_ERASE}
									</Button>
								</AlertDialogFooter>
							</AlertDialogContent>
						</AlertDialog>
					</div>
					<ExportList rows={rows} />
				</>
			)}
		</div>
	);
}
