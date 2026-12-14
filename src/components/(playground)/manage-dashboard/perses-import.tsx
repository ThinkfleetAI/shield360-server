"use client";

/**
 * SHIELD: dashboards as code — import a Perses dashboard (paste or upload,
 * check each panel, import) and export a board as one.
 */

import { useRef, useState } from "react";
import { FileUp, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import getMessage from "@/constants/messages";
import type { PersesPreview } from "@/lib/platform/manage-dashboard/perses";
import { getRequestHeaders } from "@/utils/api";

const MAX_KB = 1024;

async function errorOf(response: Response, fallback: string): Promise<string> {
	return ((await response.json().catch(() => ({}))) as { err?: string }).err || fallback;
}

/** Download a board as a Perses dashboard (YAML). The environment rides in headers, so it is fetched, not linked. */
export async function exportPersesDashboard(id: string) {
	const m = getMessage();
	try {
		const response = await fetch(`/api/manage-dashboard/board/${encodeURIComponent(id)}/layout/perses`, { cache: "no-store", headers: getRequestHeaders() });
		if (!response.ok) throw new Error(await errorOf(response, m.PERSES_EXPORT_FAILED));
		const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || "dashboard.perses.yaml";
		const url = URL.createObjectURL(await response.blob());
		const link = document.createElement("a");
		link.href = url;
		link.download = name;
		link.click();
		URL.revokeObjectURL(url);
	} catch (err) {
		toast.error(err instanceof Error ? err.message : m.PERSES_EXPORT_FAILED);
	}
}

export function PersesImportDialog({ onClose, onImported }: { onClose: () => void; onImported: (id: string) => void }) {
	const m = getMessage();
	const [text, setText] = useState("");
	const [preview, setPreview] = useState<PersesPreview | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const fileInput = useRef<HTMLInputElement>(null);

	const upload = async (file: File | undefined) => {
		if (!file) return;
		if (file.size > MAX_KB * 1024) {
			setError(m.PERSES_IMPORT_FILE_TOO_LARGE(MAX_KB));
			return;
		}
		setError(null);
		setText(await file.text());
	};

	const send = async (url: string) => {
		const response = await fetch(url, { method: "POST", cache: "no-store", headers: getRequestHeaders({ "Content-Type": "application/yaml" }), body: text });
		const body = (await response.json().catch(() => ({}))) as { data?: unknown; err?: string };
		if (!response.ok || !body.data) throw new Error(body.err || m.PERSES_IMPORT_FAILED);
		return body.data;
	};

	const check = async () => {
		setBusy(true);
		setError(null);
		try {
			setPreview((await send("/api/manage-dashboard/board/layout/perses/preview")) as PersesPreview);
		} catch (err) {
			setError(err instanceof Error ? err.message : m.PERSES_IMPORT_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const save = async () => {
		setBusy(true);
		setError(null);
		try {
			const { id } = (await send("/api/manage-dashboard/board/layout/perses")) as { id: string };
			toast.success(m.PERSES_IMPORT_DONE);
			onImported(id);
		} catch (err) {
			setError(err instanceof Error ? err.message : m.PERSES_IMPORT_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{m.PERSES_IMPORT}</DialogTitle>
					<DialogDescription>{m.PERSES_IMPORT_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				{preview ? (
					<div className="flex flex-col gap-2">
						<p className="text-sm text-stone-700 dark:text-stone-300">{m.PERSES_IMPORT_SUMMARY(preview.title, preview.importable, preview.panels.length)}</p>
						{preview.notes.length ? (
							<ul className="list-disc pl-4 text-xs text-amber-700 dark:text-amber-400">
								{preview.notes.map((note, i) => (
									<li key={i} className="wrap-break-word">
										{note}
									</li>
								))}
							</ul>
						) : null}
						<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
							{preview.panels.map((panel) => (
								<li key={panel.key} className="px-3 py-2">
									<p className="wrap-break-word text-sm font-medium text-stone-900 dark:text-stone-100">
										{panel.title}
										<span className="ml-2 text-xs font-normal text-stone-500 dark:text-stone-400">{panel.kind}</span>
									</p>
									{panel.ok ? (
										<p className="wrap-break-word text-xs text-stone-700 dark:text-stone-300">{m.PERSES_IMPORT_WILL(m.PERSES_WIDGET_LABELS[panel.type || ""] || panel.type || "")}</p>
									) : (
										<p className="wrap-break-word text-xs text-red-700 dark:text-red-400">{m.PERSES_IMPORT_CANNOT(panel.reason || "")}</p>
									)}
									{panel.notes.length ? (
										<ul className="mt-1 list-disc pl-4 text-xs text-amber-700 dark:text-amber-400">
											{panel.notes.map((note, i) => (
												<li key={i} className="wrap-break-word">
													{note}
												</li>
											))}
										</ul>
									) : null}
								</li>
							))}
						</ul>
					</div>
				) : (
					<div className="flex flex-col gap-2">
						<Textarea value={text} rows={14} className="font-mono text-xs" aria-label={m.PERSES_IMPORT_FILE_LABEL} placeholder={m.PERSES_IMPORT_PLACEHOLDER} onChange={(e) => setText(e.target.value)} />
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
								{m.PERSES_IMPORT_UPLOAD}
							</Button>
						</div>
					</div>
				)}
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
								{m.PERSES_IMPORT_BACK}
							</Button>
							<Button onClick={save} disabled={busy || !preview.importable}>
								{busy ? m.PERSES_IMPORT_SAVING : m.PERSES_IMPORT_SAVE(preview.importable)}
							</Button>
						</>
					) : (
						<Button onClick={check} disabled={busy || !text.trim()}>
							<FileUp className="mr-1.5 h-3.5 w-3.5" aria-hidden />
							{busy ? m.PERSES_IMPORT_CHECKING : m.PERSES_IMPORT_CHECK}
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
