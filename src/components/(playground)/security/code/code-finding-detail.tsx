"use client";

/**
 * SHIELD: Security → Code — one finding: its advisory and aliases, package
 * and versions, CVSS, CWE, file and line, when this environment first saw it,
 * the other apps whose latest scans report the same flaw, its app's exposure
 * and priority, and its status with a note.
 */

import { DOCS_BASE_URL } from "@/constants/documentation-links";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { CODE_FINDING_NOTE_MAX, CODE_FINDING_STATUSES, type AppExposure, type CodeFindingDetail, type CodeFindingStatusValue } from "@/lib/security/code/types";
import { getRequestHeaders } from "@/utils/api";
import { AiMark, FINDINGS_API, findingTitle, LoadState, MUTED, PriorityMark, SeverityMark, StatusMark, targetLabel, useCodeSecurityLoad, when } from "./shared";

type Saved = { status: CodeFindingStatusValue; note: string; updatedAt: string };

const yesNo = (v: boolean | null) => (v === null ? "unknown" : v ? "yes" : "no");

export function exposureLines(e: AppExposure): string[] {
	const m = getMessage();
	return [m.CODE_SECURITY_EXPOSURE_LIVE[yesNo(e.live)], m.CODE_SECURITY_EXPOSURE_ATTACKS(e.attacks), m.CODE_SECURITY_EXPOSURE_RASP(e.raspVulnerabilities), m.CODE_SECURITY_EXPOSURE_EDGE[yesNo(e.behindEdge)]];
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="grid grid-cols-[10rem_1fr] gap-2 border-b border-stone-100 py-1.5 text-xs last:border-0 dark:border-stone-800/60">
			<dt className={MUTED}>{label}</dt>
			<dd className="min-w-0 wrap-break-word">{children}</dd>
		</div>
	);
}

export default function CodeFindingDetailSheet({ fingerprint, onClose, onSaved }: { fingerprint: string | null; onClose: () => void; onSaved: (fingerprint: string, saved: Saved) => void }) {
	const m = getMessage();
	const { load, reload, pending } = useCodeSecurityLoad<CodeFindingDetail>(fingerprint ? `${FINDINGS_API}/${fingerprint}` : null);
	const [status, setStatus] = useState<CodeFindingStatusValue>("open");
	const [note, setNote] = useState("");
	const [saving, setSaving] = useState(false);
	const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

	useEffect(() => {
		if (load.state === "ready") {
			setStatus(load.data.finding.status);
			setNote(load.data.finding.note);
			setMessage(null);
		}
	}, [load]);

	const save = async () => {
		if (!fingerprint) return;
		setSaving(true);
		setMessage(null);
		try {
			const response = await fetch(FINDINGS_API, { method: "PUT", headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ fingerprint, status, note }) });
			const body = (await response.json().catch(() => ({}))) as { data?: Saved; err?: string };
			if (!response.ok || !body.data) return setMessage({ ok: false, text: body.err || m.CODE_FINDING_SAVE_FAILED });
			onSaved(fingerprint, body.data);
			setMessage({ ok: true, text: m.CODE_SECURITY_DETAIL_SAVED });
		} catch {
			setMessage({ ok: false, text: m.CODE_FINDING_SAVE_FAILED });
		} finally {
			setSaving(false);
		}
	};

	return (
		<Sheet open={!!fingerprint} onOpenChange={(open) => (open ? null : onClose())}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
				<SheetHeader>
					<SheetTitle>{load.state === "ready" ? findingTitle(load.data.finding) : m.CODE_SECURITY_DETAIL_TITLE}</SheetTitle>
					<SheetDescription className="font-mono text-xs">{fingerprint}</SheetDescription>
				</SheetHeader>
				{load.state !== "ready" ? (
					<div className="mt-4">
						<LoadState load={load.state === "error" ? { state: "error", message: load.message || m.CODE_SECURITY_DETAIL_LOAD_FAILED } : load} pending={pending} onRetry={() => void reload()} />
					</div>
				) : (
					(() => {
						const { finding: f, alsoIn, exposure, canManage } = load.data;
						return (
							<div className="mt-4 flex flex-col gap-5">
								<div className="flex flex-wrap items-center gap-2">
									<PriorityMark priority={f.priority.priority} score={f.priority.score} />
									<SeverityMark severity={f.severity} />
									<StatusMark status={f.status} />
									{f.aiComponent ? <AiMark /> : null}
									<span className={`text-xs ${MUTED}`}>{m.CODE_SECURITY_KIND_LABEL[f.kind]}</span>
								</div>
								<dl>
									<Field label={m.CODE_SECURITY_DETAIL_ADVISORY}>
										<span className="font-mono">{f.ruleId}</span>
										{f.title !== f.ruleId ? <div>{f.title}</div> : null}
									</Field>
									{f.aliases.length ? <Field label={m.CODE_SECURITY_DETAIL_ALIASES}>{f.aliases.join(", ")}</Field> : null}
									{f.kind === "vulnerability" ? (
										<>
											<Field label={m.CODE_SECURITY_DETAIL_PACKAGE}>
												<span className="font-mono">{f.packageName}</span>
												{f.ecosystem ? <span className={MUTED}> · {f.ecosystem}</span> : null}
												{f.purl ? <div className={`font-mono ${MUTED}`}>{f.purl}</div> : null}
											</Field>
											<Field label={m.CODE_SECURITY_DETAIL_INSTALLED}>
												<span className="font-mono">{f.packageVersion}</span>
											</Field>
											<Field label={m.CODE_SECURITY_DETAIL_FIXED}>{f.fixedVersion ? <span className="font-mono">{f.fixedVersion}</span> : m.CODE_SECURITY_NO_FIX}</Field>
											{f.cvss !== null ? <Field label={m.CODE_SECURITY_DETAIL_CVSS}>{f.cvss.toFixed(1)}</Field> : null}
											{f.cwe.length ? <Field label={m.CODE_SECURITY_DETAIL_CWE}>{f.cwe.join(", ")}</Field> : null}
											{f.publishedAt ? <Field label={m.CODE_SECURITY_DETAIL_PUBLISHED}>{when(f.publishedAt)}</Field> : null}
										</>
									) : null}
									{f.file ? (
										<Field label={m.CODE_SECURITY_DETAIL_FILE}>
											<span className="font-mono">{f.line ? `${f.file}:${f.line}` : f.file}</span>
										</Field>
									) : null}
									{f.resolution ? <Field label={m.CODE_SECURITY_DETAIL_RESOLUTION}>{f.resolution}</Field> : null}
									<Field label={m.CODE_SECURITY_COL_APP}>
										{f.app} · {targetLabel(f.targetType)} {f.targetName}
									</Field>
									<Field label={m.CODE_SECURITY_DETAIL_FIRST_SEEN}>{when(f.firstSeen)}</Field>
									<Field label={m.CODE_SECURITY_DETAIL_LAST_SCAN}>{when(f.scannedAt)}</Field>
								</dl>
								{f.kind === "secret" ? <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">{m.CODE_SECURITY_DETAIL_SECRET_NOTE}</p> : null}
								{f.kind === "code" ? (
									<p className={`rounded-lg border border-stone-200 p-3 text-xs dark:border-stone-800 ${MUTED}`}>
										{m.CODE_SECURITY_DETAIL_CODE_NOTE}{" "}
										<a href={`${DOCS_BASE_URL}/latest/shield360/code-rules`} target="_blank" rel="noreferrer" className="text-emerald-700 hover:underline dark:text-emerald-300">
											{m.CODE_SECURITY_DETAIL_CODE_RULES}
										</a>
									</p>
								) : null}

								<section>
									<h3 className="text-sm font-medium">{m.CODE_SECURITY_DETAIL_PRIORITY}</h3>
									<p className={`text-xs ${MUTED}`}>{m.CODE_SECURITY_PRIORITY_SCORE(f.priority.score)}</p>
									{f.priority.factors.length ? (
										<ul className="mt-1 list-disc pl-5 text-xs">
											{f.priority.factors.map((x) => (
												<li key={x}>{m.CODE_SECURITY_FACTOR_LABEL[x]}</li>
											))}
										</ul>
									) : null}
									<h3 className="mt-3 text-sm font-medium">{m.CODE_SECURITY_DETAIL_EXPOSURE}</h3>
									<ul className="mt-1 list-disc pl-5 text-xs">
										{exposureLines(exposure).map((line) => (
											<li key={line}>{line}</li>
										))}
									</ul>
								</section>

								<section>
									<h3 className="text-sm font-medium">{m.CODE_SECURITY_DETAIL_ALSO_IN}</h3>
									{alsoIn.length ? (
										<ul className="mt-1 text-xs">
											{alsoIn.map((a) => (
												<li key={a.fingerprint}>
													{a.app} · {targetLabel(a.targetType)} {a.targetName}
													{a.packageVersion ? <span className={`font-mono ${MUTED}`}> {a.packageVersion}</span> : null}
												</li>
											))}
										</ul>
									) : (
										<p className={`text-xs ${MUTED}`}>{m.CODE_SECURITY_DETAIL_ALSO_IN_NONE}</p>
									)}
								</section>

								<section className="flex flex-col gap-2">
									<h3 className="text-sm font-medium">{m.CODE_SECURITY_COL_STATUS}</h3>
									{canManage ? (
										<>
											<Select value={status} onValueChange={(v) => setStatus(v as CodeFindingStatusValue)}>
												<SelectTrigger className="h-8 w-[180px] text-xs" aria-label={m.CODE_SECURITY_STATUS_FOR(findingTitle(f))}>
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													{CODE_FINDING_STATUSES.map((s) => (
														<SelectItem key={s} value={s}>
															{m.CODE_SECURITY_STATUS_LABEL[s] || s}
														</SelectItem>
													))}
												</SelectContent>
											</Select>
											<label className="text-xs">
												<span className={MUTED}>{m.CODE_SECURITY_DETAIL_NOTE}</span>
												<Textarea
													className="mt-1 text-xs"
													value={note}
													maxLength={CODE_FINDING_NOTE_MAX}
													placeholder={m.CODE_SECURITY_DETAIL_NOTE_PLACEHOLDER}
													onChange={(e) => setNote(e.target.value)}
												/>
											</label>
											<div className="flex items-center gap-3">
												<Button size="sm" disabled={saving} onClick={() => void save()}>
													{saving ? m.CODE_SECURITY_DETAIL_SAVING : m.CODE_SECURITY_DETAIL_SAVE}
												</Button>
												{message ? (
													<span role={message.ok ? "status" : "alert"} className={`text-xs ${message.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"}`}>
														{message.text}
													</span>
												) : null}
											</div>
										</>
									) : (
										<div className="text-xs">
											<StatusMark status={f.status} />
											{f.note ? <p className="mt-1">{f.note}</p> : null}
											<p className={`mt-1 ${MUTED}`}>{m.CODE_SECURITY_READ_ONLY}</p>
										</div>
									)}
								</section>
							</div>
						);
					})()
				)}
			</SheetContent>
		</Sheet>
	);
}
