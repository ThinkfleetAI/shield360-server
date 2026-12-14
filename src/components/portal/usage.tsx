"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { FileUp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { portalApi, usePortalData } from "@/components/portal/api";
import { PortalEmpty, PortalFailed, PortalField, PortalLoading, PortalPanel } from "@/components/portal/states";
import type { PortalUsageMonthView } from "@/lib/usage/reporting-shared";

// SHIELD: usage reporting — the portal's Usage page: what the customer's
// self-hosted installs reported (daily, or by an uploaded statement), and the
// upload for an offline usage statement downloaded from Settings → Licence
// on an install that cannot connect out. Presentation only: the API verifies
// the statement's signature and that it names one of this customer's installs.

const MAX_FILE_BYTES = 256 * 1024;

type UploadResult = { deploymentId: string; months: { month: string; result: string }[]; keyPinned: boolean };

function UploadStatement({ onUploaded }: { onUploaded: () => void }) {
	const m = getMessage();
	const fileInput = useRef<HTMLInputElement>(null);
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const pick = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		if (file.size > MAX_FILE_BYTES) {
			setError(m.PORTAL_USAGE_FILE_TOO_LARGE);
			return;
		}
		try {
			setText((await file.text()).trim());
			setError(null);
		} catch {
			setError(m.PORTAL_USAGE_FILE_UNREADABLE);
		}
	};

	const upload = async () => {
		if (!text.trim()) {
			setError(m.PORTAL_USAGE_UPLOAD_EMPTY);
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const result = await portalApi<UploadResult>("/api/portal/usage/statements", { method: "POST", json: { statement: text } });
			toast.success(m.PORTAL_USAGE_UPLOADED(result.months.length));
			setText("");
			onUploaded();
		} catch (err) {
			setError(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<PortalPanel title={m.PORTAL_USAGE_UPLOAD_TITLE} description={m.PORTAL_USAGE_UPLOAD_DESCRIPTION}>
			<div className="flex flex-col gap-3">
				<div>
					<input ref={fileInput} type="file" accept=".json,application/json,text/plain" className="hidden" onChange={pick} data-testid="portal-usage-file" />
					<Button type="button" variant="outline" onClick={() => fileInput.current?.click()} disabled={busy}>
						<FileUp className="mr-1.5 h-3.5 w-3.5" aria-hidden />
						{m.PORTAL_USAGE_CHOOSE_FILE}
					</Button>
				</div>
				<PortalField label={m.PORTAL_USAGE_STATEMENT_LABEL} htmlFor="portal-usage-statement" help={m.PORTAL_USAGE_STATEMENT_HELP}>
					<Textarea id="portal-usage-statement" value={text} onChange={(e) => setText(e.target.value)} rows={4} className="font-mono text-xs" disabled={busy} />
				</PortalField>
				{error ? <PortalFailed message={error} /> : null}
				<div>
					<Button type="button" onClick={upload} disabled={busy || !text.trim()}>
						{busy ? m.PORTAL_WORKING : m.PORTAL_USAGE_UPLOAD}
					</Button>
				</div>
			</div>
		</PortalPanel>
	);
}

export default function PortalUsage() {
	const m = getMessage();
	const [load, reload] = usePortalData<PortalUsageMonthView[]>("/api/portal/usage/reports");
	return (
		<>
			<div>
				<h1 className="text-2xl font-semibold text-stone-900 dark:text-stone-100">{m.PORTAL_NAV_USAGE}</h1>
				<p className="mt-1 text-sm text-stone-600 dark:text-stone-400">{m.PORTAL_USAGE_DESCRIPTION}</p>
			</div>
			<UploadStatement onUploaded={reload} />
			<PortalPanel title={m.PORTAL_USAGE_REPORTED_TITLE}>
				{load.state === "loading" ? (
					<PortalLoading />
				) : load.state === "error" ? (
					<PortalFailed message={load.message} onRetry={reload} />
				) : !load.data.length ? (
					<PortalEmpty>{m.PORTAL_USAGE_EMPTY}</PortalEmpty>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full text-left text-sm" data-testid="portal-usage-table">
							<thead className="text-xs text-stone-500 dark:text-stone-400">
								<tr>
									<th className="py-1.5 pr-3 font-medium">{m.PORTAL_USAGE_COL_DEPLOYMENT}</th>
									<th className="py-1.5 pr-3 font-medium">{m.PORTAL_USAGE_COL_MONTH}</th>
									<th className="py-1.5 pr-3 text-right font-medium">{m.PORTAL_USAGE_COL_PEOPLE}</th>
									<th className="py-1.5 pr-3 text-right font-medium">{m.PORTAL_USAGE_COL_APPS}</th>
									<th className="py-1.5 pr-3 text-right font-medium">{m.PORTAL_USAGE_COL_CALLS}</th>
									<th className="py-1.5 font-medium">{m.PORTAL_USAGE_COL_RECEIVED}</th>
								</tr>
							</thead>
							<tbody className="text-stone-800 dark:text-stone-200">
								{load.data.map((row) => (
									<tr key={`${row.deploymentRowId}:${row.month}`} className="border-t border-stone-100 dark:border-stone-800">
										<td className="py-1.5 pr-3">
											<span className="block">{row.deploymentName}</span>
											<span className="block font-mono text-xs text-stone-500 dark:text-stone-400">{row.deploymentId}</span>
										</td>
										<td className="py-1.5 pr-3">{m.USAGE_MONTH_LABEL(row.month)}</td>
										<td className="py-1.5 pr-3 text-right tabular-nums">{row.monitoredPeople.toLocaleString()}</td>
										<td className="py-1.5 pr-3 text-right tabular-nums">{row.productionApps.toLocaleString()}</td>
										<td className="py-1.5 pr-3 text-right tabular-nums">{row.appCalls.toLocaleString()}</td>
										<td className="py-1.5 text-xs text-stone-600 dark:text-stone-400">{m.PORTAL_USAGE_RECEIVED(new Date(row.receivedAt).toLocaleDateString(), row.source)}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</PortalPanel>
		</>
	);
}
