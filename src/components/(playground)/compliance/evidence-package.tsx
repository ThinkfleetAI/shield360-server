"use client";

// SHIELD: evidence packages — generate and download a signed package of this
// environment's evidence for the framework on screen and a period, and see
// the ones generated before. The route checks the permission and the period
// itself; this only offers what it would accept. "Download PDF report" asks
// the same route for the package's report.pdf alone (format=pdf).

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { FileArchive, FileText, ShieldCheck, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { historyRangeForPeriod } from "@/lib/platform/governance/controls/history-model";
import { shortId } from "@/lib/platform/governance/report-format";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type PackageRow = {
	id: string;
	framework: string;
	from: string;
	to: string;
	signed: boolean;
	keyId: string | null;
	manifestSha256: string;
	createdAt: string;
};

type History = { packages: PackageRow[]; signing: { enabled: boolean; keyId: string | null }; canGenerate: boolean };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_DAYS = 366;

/** Whole days in a range, both ends included; NaN when either end is not a day. */
export function rangeDays(from: string, to: string): number {
	if (!DAY.test(from) || !DAY.test(to)) return Number.NaN;
	return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

type Format = "zip" | "pdf";

async function downloadPackage(framework: string, from: string, to: string, format: Format = "zip"): Promise<{ signed: boolean } | { err: string }> {
	const m = getMessage();
	const params = new URLSearchParams({ framework, from, to, ...(format === "pdf" ? { format } : {}) });
	const response = await fetch(`/api/governance/evidence-package?${params.toString()}`, { headers: getRequestHeaders() });
	if (!response.ok) {
		const body = (await response.json().catch(() => null)) as { err?: string } | null;
		return { err: body?.err || m.EVIDENCE_FAILED };
	}
	const blob = await response.blob();
	const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || `shield360-evidence.${format}`;
	const href = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = href;
	anchor.download = name;
	anchor.click();
	URL.revokeObjectURL(href);
	return { signed: response.headers.get("X-Shield360-Evidence-Signed") === "true" };
}

export default function EvidencePackage({ framework, frameworkName, reloadKey }: { framework: string; frameworkName: string; reloadKey?: string }) {
	const m = getMessage();
	const initial = useMemo(() => historyRangeForPeriod("90d"), []);
	const [from, setFrom] = useState(initial.from);
	const [to, setTo] = useState(initial.to);
	const [busy, setBusy] = useState<Format | null>(null);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<History>();

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/governance/evidence-package/history", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => {
		load();
	}, [load, reloadKey]);

	const history = data as History | null;
	const days = rangeDays(from, to);
	const rangeError = !Number.isFinite(days) || days < 1 || days > MAX_DAYS || to > initial.to ? m.EVIDENCE_RANGE_HINT(MAX_DAYS) : "";

	const generate = async (format: Format) => {
		setBusy(format);
		try {
			const result = await downloadPackage(framework, from, to, format);
			if ("err" in result) toast.error(result.err, { id: "evidence-package" });
			else if (format === "pdf") toast.success(m.EVIDENCE_PDF_DOWNLOADED, { id: "evidence-package" });
			else toast.success(result.signed ? m.EVIDENCE_DOWNLOADED_SIGNED : m.EVIDENCE_DOWNLOADED_UNSIGNED, { id: "evidence-package" });
			load();
		} catch {
			toast.error(m.EVIDENCE_FAILED, { id: "evidence-package" });
		} finally {
			setBusy(null);
		}
	};
	const blocked = !!busy || !!rangeError || !history?.canGenerate;

	return (
		<Panel title={m.EVIDENCE_PANEL_TITLE} actions={<Link href="/evidence/verify" className="text-xs text-sky-700 hover:underline dark:text-sky-400">{m.EVIDENCE_VERIFY_LINK}</Link>}>
			<div className="flex flex-col gap-3" data-testid="evidence-package">
				<p className="text-sm text-stone-700 dark:text-stone-300">{m.EVIDENCE_PANEL_DESCRIPTION(frameworkName)}</p>
				{!isFetched && isLoading ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.EVIDENCE_LOADING}</p>
				) : error && !history ? (
					<div className="flex flex-wrap items-center gap-2 text-xs text-red-700 dark:text-red-300">
						<span>{m.EVIDENCE_HISTORY_FAILED}</span>
						<Button size="sm" variant="outline" className="h-7" onClick={load}>
							{m.EVIDENCE_RELOAD}
						</Button>
					</div>
				) : history ? (
					<p className={`flex items-center gap-1.5 text-xs ${history.signing.enabled ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}`}>
						{history.signing.enabled ? <ShieldCheck className="h-3.5 w-3.5" /> : <ShieldAlert className="h-3.5 w-3.5" />}
						{history.signing.enabled ? m.EVIDENCE_SIGNING_ON(history.signing.keyId || "") : m.EVIDENCE_SIGNING_OFF}
					</p>
				) : null}
				<div className="flex flex-wrap items-end gap-3">
					<div className="flex flex-col gap-1">
						<Label htmlFor="evidence-from" className="text-xs">{m.EVIDENCE_FROM}</Label>
						<Input id="evidence-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="h-8 w-[160px] text-xs" />
					</div>
					<div className="flex flex-col gap-1">
						<Label htmlFor="evidence-to" className="text-xs">{m.EVIDENCE_TO}</Label>
						<Input id="evidence-to" type="date" value={to} min={from} max={initial.to} onChange={(e) => setTo(e.target.value)} className="h-8 w-[160px] text-xs" />
					</div>
					<Button size="sm" onClick={() => generate("zip")} disabled={blocked}>
						<FileArchive className="mr-1.5 h-3.5 w-3.5" />
						{busy === "zip" ? m.EVIDENCE_GENERATING : m.EVIDENCE_GENERATE}
					</Button>
					<Button size="sm" variant="outline" onClick={() => generate("pdf")} disabled={blocked}>
						<FileText className="mr-1.5 h-3.5 w-3.5" />
						{busy === "pdf" ? m.EVIDENCE_DOWNLOADING_PDF : m.EVIDENCE_DOWNLOAD_PDF}
					</Button>
				</div>
				{rangeError ? <p className="text-xs text-amber-700 dark:text-amber-400">{rangeError}</p> : null}
				{history && !history.canGenerate ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.EVIDENCE_NOT_ALLOWED}</p> : null}
				{history ? (
					history.packages.length ? (
						<ul className="flex flex-col divide-y divide-stone-100 text-xs dark:divide-stone-800/60">
							{history.packages.slice(0, 10).map((p) => (
								<li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-stone-600 dark:text-stone-300">
									<span className="font-mono text-[11px] text-stone-500 dark:text-stone-400" title={m.EVIDENCE_PACKAGE_FULL_ID(p.id)} data-testid="evidence-package-id">
										{m.EVIDENCE_PACKAGE_SHORT(shortId(p.id))}
									</span>
									<span>{m.CONTROLS_FRAMEWORK_LABELS[p.framework] || p.framework}</span>
									<span>{m.EVIDENCE_PERIOD(p.from, p.to)}</span>
									<span>{p.signed ? m.EVIDENCE_SIGNED_WITH(p.keyId || "") : m.EVIDENCE_UNSIGNED}</span>
									<span className="text-stone-500 dark:text-stone-400">{formatDateTime(p.createdAt)}</span>
								</li>
							))}
						</ul>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.EVIDENCE_NONE_YET}</p>
					)
				) : null}
			</div>
		</Panel>
	);
}
