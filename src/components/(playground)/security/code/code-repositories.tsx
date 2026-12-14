"use client";

/**
 * SHIELD: Security → Code — repository dependency scanning, per connected
 * GitHub repository and off by default (GET/PATCH
 * /api/code-security/repositories). Turning one on saves the setting and runs
 * a first scan; turning it off deletes what the scans stored. The switch is
 * disabled without permission to manage AI app security and while a change
 * is saving; a failed change keeps the previous setting and says so.
 *
 * SHIELD: "Add repository" opens the connector dialog the Scanner page uses,
 * limited to scanner connector types: a repository is a GitHub scanner
 * connector of this project and environment, with its read-only token. The
 * button needs permission to create connectors and is hidden without it.
 */

import { useState } from "react";
import { Plus } from "lucide-react";
import FeatureAccess from "@/components/rbac/feature-access";
import { SourceFormDialog, type TypeDescriptor } from "@/components/(playground)/telemetry-source/data-sources-page";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import getMessage from "@/constants/messages";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { BODY_ROW, HEAD_ROW, LoadState, MUTED, TABLE, useCodeSecurityLoad, when } from "./shared";

export const REPOSITORIES_API = "/api/code-security/repositories";

type LastScan = { at?: string; ok?: boolean; message?: string; branch?: string; commit?: string; packages?: number; vulnerabilities?: number };
/** `app` is the name its scans are stored under; null when the connector names no repository. */
export type CodeRepository = { connectorId: string; name: string; repoKey: string | null; app?: string | null; dependencyScan: boolean; lastScan: LastScan };
type Repositories = { repositories: CodeRepository[]; canManage: boolean };

function LastScanCell({ scan }: { scan: LastScan }) {
	const m = getMessage();
	if (!scan?.at) return <span className={MUTED}>{m.CODE_REPO_SCAN_NEVER}</span>;
	return (
		<div>
			<div>{when(scan.at)}</div>
			{scan.ok ? (
				<div className={MUTED}>{m.CODE_REPO_SCAN_LAST_OK(scan.packages ?? 0, scan.vulnerabilities ?? 0)}</div>
			) : (
				<div className="text-red-700 dark:text-red-300" title={scan.message}>
					{m.CODE_REPO_SCAN_LAST_FAILED}
					{scan.message ? `: ${scan.message}` : ""}
				</div>
			)}
			{scan.branch ? (
				<div className={`font-mono ${MUTED}`}>
					{scan.branch}
					{scan.commit ? ` · ${scan.commit.slice(0, 12)}` : ""}
				</div>
			) : null}
		</div>
	);
}

/** "Add repository": the scanner connector types, then the connector dialog. */
function AddRepository({ onAdded }: { onAdded: () => void }) {
	const m = getMessage();
	const project = useRootStore(getCurrentProject);
	const environment = useRootStore(getCurrentProjectEnvironment) || "production";
	const [descriptors, setDescriptors] = useState<TypeDescriptor[] | null>(null);
	const [opening, setOpening] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const open = async () => {
		setOpening(true);
		setError(null);
		try {
			const response = await fetch("/api/connectors/types", { headers: getRequestHeaders() });
			const body = (await response.json().catch(() => ({}))) as { types?: TypeDescriptor[] };
			const scanners = (body.types || []).filter((t) => t.category === "scanner");
			if (!response.ok || !scanners.length) {
				setError(m.CODE_REPO_ADD_UNAVAILABLE);
				return;
			}
			setDescriptors(scanners);
		} catch {
			setError(m.CODE_REPO_ADD_UNAVAILABLE);
		} finally {
			setOpening(false);
		}
	};

	return (
		<FeatureAccess access="connectors.create" hideWhenDenied>
			<div className="flex flex-col items-start gap-1">
				<Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => void open()} disabled={!project?.id || opening}>
					<Plus className="size-3.5" />
					{opening ? m.CODE_REPO_ADD_OPENING : m.CODE_REPO_ADD}
				</Button>
				{error ? (
					<p role="alert" className="text-xs text-red-700 dark:text-red-300">
						{error}
					</p>
				) : null}
			</div>
			{descriptors ? (
				<SourceFormDialog
					source={null}
					descriptors={descriptors}
					initialType={descriptors[0]?.type}
					initialEnvironment={environment}
					onClose={() => setDescriptors(null)}
					onSaved={() => {
						setDescriptors(null);
						onAdded();
					}}
				/>
			) : null}
		</FeatureAccess>
	);
}

/** `onShowFindings` opens Findings on one repository's scan results (its app name). */
export default function CodeRepositories({ onShowFindings }: { onShowFindings?: (app: string) => void } = {}) {
	const m = getMessage();
	const { load, setLoad, reload, pending } = useCodeSecurityLoad<Repositories>(REPOSITORIES_API);
	const [saving, setSaving] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	if (load.state !== "ready") return <LoadState load={load} pending={pending} onRetry={() => void reload()} />;
	const { repositories, canManage } = load.data;

	const toggle = async (repo: CodeRepository, enabled: boolean) => {
		setSaving(repo.connectorId);
		setError(null);
		try {
			const response = await fetch(REPOSITORIES_API, {
				method: "PATCH",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ connectorId: repo.connectorId, dependencyScan: enabled }),
			});
			const body = (await response.json().catch(() => ({}))) as { data?: { dependencyScan: boolean; lastScan: LastScan | null }; err?: string };
			if (!response.ok || !body.data) {
				setError(body.err || m.CODE_REPO_SCAN_SAVE_FAILED);
				return;
			}
			const next = body.data;
			setLoad({
				state: "ready",
				data: {
					canManage,
					repositories: repositories.map((r) => (r.connectorId === repo.connectorId ? { ...r, dependencyScan: next.dependencyScan, lastScan: next.lastScan ?? {} } : r)),
				},
			});
		} catch {
			setError(m.CODE_REPO_SCAN_SAVE_FAILED);
		} finally {
			setSaving(null);
		}
	};

	return (
		<section className="flex flex-col gap-3">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0 flex-1">
					<h3 className="text-sm font-medium">{m.CODE_REPO_SCAN_TITLE}</h3>
					<p className={`mt-1 text-xs ${MUTED}`}>{m.CODE_REPO_SCAN_DESCRIPTION}</p>
					{canManage ? null : <p className={`mt-1 text-xs ${MUTED}`}>{m.CODE_REPO_SCAN_READ_ONLY}</p>}
				</div>
				<AddRepository onAdded={() => void reload()} />
			</div>
			{error ? (
				<div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
					{error}
				</div>
			) : null}
			{!repositories.length ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">
					<p className="font-medium text-stone-800 dark:text-stone-200">{m.CODE_REPO_SCAN_EMPTY}</p>
					<p className="mt-1 text-xs">{m.CODE_REPO_SCAN_EMPTY_HINT}</p>
				</div>
			) : (
				<div className={TABLE}>
					<table className="w-full text-left text-sm">
						<thead className={`text-xs ${MUTED}`}>
							<tr className={HEAD_ROW}>
								<th className="px-3 py-2 font-medium">{m.CODE_REPO_SCAN_COL_REPOSITORY}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_REPO_SCAN_COL_ENABLED}</th>
								<th className="px-3 py-2 font-medium">{m.CODE_REPO_SCAN_COL_LAST}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{repositories.map((r) => {
								const label = r.repoKey || r.name;
								const busy = saving === r.connectorId;
								// A repository with a stored scan opens its findings; one never scanned has none to show.
								const app = r.app && r.lastScan?.ok && onShowFindings ? r.app : null;
								const names = (
									<>
										<div className="font-medium">{r.name}</div>
										{r.repoKey ? <div className={`font-mono ${MUTED}`}>{r.repoKey}</div> : null}
									</>
								);
								return (
									<tr key={r.connectorId} className={BODY_ROW}>
										<td className="px-3 py-2 text-xs">
											{app ? (
												<button
													type="button"
													className="text-left hover:underline focus-visible:underline focus-visible:outline-hidden [&>div:first-child]:text-blue-700 dark:[&>div:first-child]:text-blue-300"
													aria-label={m.CODE_REPO_SCAN_SHOW_FINDINGS(label)}
													title={m.CODE_REPO_SCAN_SHOW_FINDINGS(label)}
													onClick={() => onShowFindings?.(app)}
												>
													{names}
												</button>
											) : (
												names
											)}
										</td>
										<td className="px-3 py-2 text-xs">
											<div className="flex items-center gap-2">
												<Switch
													checked={r.dependencyScan}
													disabled={!canManage || saving !== null}
													aria-label={m.CODE_REPO_SCAN_TOGGLE_LABEL(label)}
													onCheckedChange={(checked) => void toggle(r, checked)}
												/>
												{busy ? <span className={MUTED}>{m.CODE_REPO_SCAN_SAVING}</span> : null}
											</div>
										</td>
										<td className="px-3 py-2 text-xs">{r.dependencyScan || r.lastScan?.at ? <LastScanCell scan={r.lastScan} /> : <span className={MUTED}>—</span>}</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}
		</section>
	);
}
