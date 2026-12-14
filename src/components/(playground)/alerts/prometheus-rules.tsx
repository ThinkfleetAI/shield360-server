"use client";

/**
 * SHIELD: alerts as code — import a Prometheus rule file (paste or upload,
 * check each rule, pick, import) and export the project's rules as one.
 */

import { useRef, useState } from "react";
import { Download, FileUp, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import getMessage from "@/constants/messages";
import { PROM_RULE_FILE_MAX_KB, type PromImportResult, type PromPreview } from "@/lib/alerts/prometheus/shared";
import { getRequestHeaders } from "@/utils/api";
import { alertsApi } from "./parts";

async function readError(response: Response): Promise<string> {
	return ((await response.json().catch(() => ({}))) as { err?: string }).err || getMessage().ALERTS_LOAD_FAILED;
}

/** Download the project's rules as a Prometheus rule file. The environment rides in headers, so it is fetched, not linked. */
export function PrometheusExportButton() {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const download = async () => {
		setBusy(true);
		try {
			const response = await fetch("/api/alerting/rules/prometheus", { cache: "no-store", headers: getRequestHeaders() });
			if (!response.ok) throw new Error(await readError(response));
			const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || "shield360-alert-rules.yaml";
			const url = URL.createObjectURL(await response.blob());
			const link = document.createElement("a");
			link.href = url;
			link.download = name;
			link.click();
			URL.revokeObjectURL(url);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.PROM_EXPORT_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<Button size="sm" variant="outline" onClick={download} disabled={busy}>
			<Download className="mr-1.5 h-3.5 w-3.5" aria-hidden />
			{m.PROM_EXPORT}
		</Button>
	);
}

export function PrometheusImportDialog({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
	const m = getMessage();
	const [text, setText] = useState("");
	const [preview, setPreview] = useState<PromPreview | null>(null);
	const [picked, setPicked] = useState<Set<number>>(new Set());
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [failed, setFailed] = useState<PromImportResult["failed"]>([]);
	const fileInput = useRef<HTMLInputElement>(null);

	const upload = async (file: File | undefined) => {
		if (!file) return;
		if (file.size > PROM_RULE_FILE_MAX_KB * 1024) {
			setError(m.PROM_IMPORT_FILE_TOO_LARGE(PROM_RULE_FILE_MAX_KB));
			return;
		}
		setError(null);
		setText(await file.text());
	};

	const check = async () => {
		setBusy(true);
		setError(null);
		setFailed([]);
		try {
			const response = await fetch("/api/alerting/rules/prometheus/preview", {
				method: "POST",
				cache: "no-store",
				headers: getRequestHeaders({ "Content-Type": "application/yaml" }),
				body: text,
			});
			const body = (await response.json().catch(() => ({}))) as { data?: PromPreview; err?: string };
			if (!response.ok || !body.data) throw new Error(body.err || m.ALERTS_LOAD_FAILED);
			setPreview(body.data);
			setPicked(new Set(body.data.items.filter((i) => i.ok).map((i) => i.index)));
		} catch (err) {
			setError(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const save = async () => {
		setBusy(true);
		setError(null);
		try {
			const result = await alertsApi<PromImportResult>("/api/alerting/rules/prometheus", {
				method: "POST",
				body: JSON.stringify({ yaml: text, indexes: Array.from(picked) }),
			});
			if (result.created.length) {
				toast.success(m.PROM_IMPORT_DONE(result.created.length));
				onImported();
			}
			if (result.failed.length) {
				// What was created is not offered again.
				setFailed(result.failed);
				setPicked(new Set(result.failed.map((f) => f.index)));
			} else onClose();
		} catch (err) {
			setError(err instanceof Error ? err.message : m.ALERTS_RULE_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const toggle = (index: number) =>
		setPicked((current) => {
			const next = new Set(current);
			if (next.has(index)) next.delete(index);
			else next.add(index);
			return next;
		});

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{m.PROM_IMPORT}</DialogTitle>
					<DialogDescription>{m.PROM_IMPORT_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				{preview ? (
					<div className="flex flex-col gap-2">
						<p className="text-sm text-stone-700 dark:text-stone-300">{m.PROM_IMPORT_SUMMARY(preview.importable, preview.items.length)}</p>
						<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
							{preview.items.map((item) => (
								<li key={item.index} className="flex items-start gap-2 px-3 py-2">
									<input
										type="checkbox"
										className="mt-1 h-4 w-4 shrink-0"
										checked={picked.has(item.index)}
										disabled={!item.ok || busy}
										onChange={() => toggle(item.index)}
										aria-label={m.PROM_IMPORT_SELECT(item.alert || String(item.index + 1))}
									/>
									<div className="min-w-0 flex-1">
										<p className="wrap-break-word text-sm font-medium text-stone-900 dark:text-stone-100">
											{item.name || item.alert || `#${item.index + 1}`}
											<span className="ml-2 text-xs font-normal text-stone-500 dark:text-stone-400">{item.group}</span>
										</p>
										{item.ok ? (
											<p className="wrap-break-word text-xs text-stone-700 dark:text-stone-300">{m.PROM_IMPORT_WILL(item.summary || "")}</p>
										) : (
											<p className="wrap-break-word text-xs text-red-700 dark:text-red-400">{m.PROM_IMPORT_CANNOT(item.reason || "")}</p>
										)}
										{item.notes.length ? (
											<ul className="mt-1 list-disc pl-4 text-xs text-amber-700 dark:text-amber-400">
												{item.notes.map((note, i) => (
													<li key={i} className="wrap-break-word">
														{note}
													</li>
												))}
											</ul>
										) : null}
									</div>
								</li>
							))}
						</ul>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.PROM_IMPORT_NO_CHANNELS}</p>
					</div>
				) : (
					<div className="flex flex-col gap-2">
						<Textarea value={text} rows={14} className="font-mono text-xs" aria-label={m.PROM_IMPORT_FILE_LABEL} placeholder={m.PROM_IMPORT_PLACEHOLDER} onChange={(e) => setText(e.target.value)} />
						<div>
							<input
								ref={fileInput}
								type="file"
								accept=".yaml,.yml,.json,application/yaml,application/json,text/yaml"
								className="hidden"
								onChange={(e) => {
									void upload(e.target.files?.[0]);
									e.target.value = "";
								}}
							/>
							<Button size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
								<Upload className="mr-1.5 h-3.5 w-3.5" aria-hidden />
								{m.PROM_IMPORT_UPLOAD}
							</Button>
						</div>
					</div>
				)}
				{failed.length ? (
					<div role="alert" className="text-sm text-red-700 dark:text-red-400">
						<p>{m.PROM_IMPORT_FAILED_TITLE(failed.length)}</p>
						<ul className="list-disc pl-4 text-xs">
							{failed.map((f) => (
								<li key={f.index} className="wrap-break-word">
									{f.alert || `#${f.index + 1}`}: {f.reason}
								</li>
							))}
						</ul>
					</div>
				) : null}
				{error ? (
					<p role="alert" className="wrap-break-word text-sm text-red-700 dark:text-red-400">
						{error}
					</p>
				) : null}
				<DialogFooter className="gap-2">
					<Button variant="outline" onClick={onClose}>
						{m.ALERTS_CANCEL}
					</Button>
					{preview ? (
						<>
							<Button variant="outline" onClick={() => setPreview(null)} disabled={busy}>
								{m.PROM_IMPORT_BACK}
							</Button>
							<Button onClick={save} disabled={busy || !picked.size}>
								{busy ? m.PROM_IMPORT_SAVING : m.PROM_IMPORT_SAVE(picked.size)}
							</Button>
						</>
					) : (
						<Button onClick={check} disabled={busy || !text.trim()}>
							<FileUp className="mr-1.5 h-3.5 w-3.5" aria-hidden />
							{busy ? m.PROM_IMPORT_CHECKING : m.PROM_IMPORT_CHECK}
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
