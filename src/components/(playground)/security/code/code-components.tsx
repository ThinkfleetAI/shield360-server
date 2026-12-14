"use client";

/**
 * SHIELD: Security → Code — the components (SBOM) each target's latest scan
 * listed, AI components first and marked, with a CycloneDX download per
 * target.
 */

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import type { CodeComponentList } from "@/lib/security/code/types";
import { getRequestHeaders } from "@/utils/api";
import { AiMark, BODY_ROW, COMPONENTS_API, FilterSelect, HEAD_ROW, LoadState, MUTED, NoScans, TABLE, targetLabel, useCodeSecurityLoad } from "./shared";

/** Downloads one scan's CycloneDX JSON with the environment's request headers, which a plain link would not send. */
export function DownloadCycloneDx({ scanId }: { scanId: string }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	const download = async () => {
		setBusy(true);
		setFailed(false);
		try {
			const response = await fetch(`${COMPONENTS_API}/export?scan=${encodeURIComponent(scanId)}`, { headers: getRequestHeaders({}) });
			if (!response.ok) return setFailed(true);
			const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || "sbom.cdx.json";
			const url = URL.createObjectURL(await response.blob());
			const a = document.createElement("a");
			a.href = url;
			a.download = name;
			a.click();
			URL.revokeObjectURL(url);
		} catch {
			setFailed(true);
		} finally {
			setBusy(false);
		}
	};
	return (
		<span className="inline-flex items-center gap-2">
			<Button size="sm" variant="outline" disabled={busy} onClick={() => void download()} title={m.CODE_SECURITY_EXPORT_HINT}>
				{m.CODE_SECURITY_EXPORT}
			</Button>
			{failed ? (
				<span role="alert" className="text-xs text-red-700 dark:text-red-300">
					{m.CODE_SECURITY_LOAD_FAILED}
				</span>
			) : null}
		</span>
	);
}

export function componentsUrl(f: { app: string; ai: boolean; q: string }): string {
	const p = new URLSearchParams();
	if (f.app) p.set("app", f.app);
	if (f.ai) p.set("ai", "1");
	if (f.q) p.set("q", f.q);
	const q = p.toString();
	return q ? `${COMPONENTS_API}?${q}` : COMPONENTS_API;
}

export default function CodeComponents() {
	const m = getMessage();
	const [app, setApp] = useState("");
	const [ai, setAi] = useState(false);
	const [search, setSearch] = useState("");
	const [q, setQ] = useState("");
	const url = useMemo(() => componentsUrl({ app, ai, q }), [app, ai, q]);
	const { load, reload, pending } = useCodeSecurityLoad<CodeComponentList>(url);

	if (load.state !== "ready") return <LoadState load={load} pending={pending} onRetry={() => void reload()} />;
	const data = load.data;
	if (!data.apps.length) return <NoScans />;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<FilterSelect label={m.CODE_SECURITY_FILTER_APP} value={app} options={data.apps.map((a) => ({ value: a, label: a }))} onChange={setApp} />
				<form
					className="flex items-center gap-2"
					onSubmit={(e) => {
						e.preventDefault();
						setQ(search.trim().slice(0, 100));
					}}
				>
					<Input className="h-8 w-[220px] text-xs" value={search} maxLength={100} placeholder={m.CODE_SECURITY_COMPONENTS_SEARCH} aria-label={m.CODE_SECURITY_COMPONENTS_SEARCH} onChange={(e) => setSearch(e.target.value)} />
				</form>
				<label className="flex items-center gap-2 text-xs">
					<Switch checked={ai} onCheckedChange={setAi} aria-label={m.CODE_SECURITY_FILTER_AI} />
					{m.CODE_SECURITY_FILTER_AI}
				</label>
				<span className="text-xs text-violet-700 dark:text-violet-300">{m.CODE_SECURITY_COMPONENTS_AI(data.aiComponents)}</span>
			</div>
			<p className={`text-xs ${MUTED}`}>{m.CODE_SECURITY_EXPORT_HINT}</p>
			{data.truncated ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.CODE_SECURITY_COMPONENTS_TRUNCATED(data.components.length)}</p> : null}
			{data.components.length === 0 ? (
				<p className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">{m.CODE_SECURITY_COMPONENTS_EMPTY}</p>
			) : (
				<div className={TABLE}>
					<table className="w-full text-left text-sm">
						<thead className={`text-xs ${MUTED}`}>
							<tr className={HEAD_ROW}>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COMPONENTS_COL_NAME}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COMPONENTS_COL_VERSION}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COMPONENTS_COL_ECOSYSTEM}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COL_APP}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_SECURITY_COMPONENTS_COL_DIRECT}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{data.components.map((c, i) => (
								<tr key={`${c.scanId}:${c.ecosystem}:${c.name}:${c.version}:${i}`} className={`${BODY_ROW} ${c.aiComponent ? "bg-violet-50/50 dark:bg-violet-950/20" : ""}`}>
									<td className="max-w-88 break-all px-3 py-2 text-xs">
										<span className="font-mono">{c.name}</span> {c.aiComponent ? <AiMark /> : null}
										{c.file ? <div className={`font-mono ${MUTED}`}>{c.file}</div> : null}
									</td>
									<td className="px-3 py-2 font-mono text-xs">{c.version}</td>
									<td className="px-3 py-2 text-xs">{c.ecosystem}</td>
									<td className="px-3 py-2 text-xs">
										<div>{c.app}</div>
										<div className={MUTED}>
											{targetLabel(c.targetType)} {c.targetName}
										</div>
									</td>
									<td className="px-3 py-2 text-xs">{c.direct ? m.CODE_SECURITY_COMPONENTS_DIRECT : m.CODE_SECURITY_COMPONENTS_TRANSITIVE}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}
