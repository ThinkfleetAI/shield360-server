"use client";

/**
 * SHIELD: OpenShell enforcement — Policies → OpenShell sandboxes. For the
 * current environment: whether and how its policy is delivered to NVIDIA
 * OpenShell, what the policy translates to (with every rule OpenShell cannot
 * enforce named), the policy file, and what each collector reported. The
 * policy itself is changed on Policies → Coding agents → Agent sandboxes and
 * AI tools, under change control.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { CheckCircle2, Copy, Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Failed, Forbidden, Loading } from "@/components/(playground)/alerts/parts";
import { ChangeCommentField, ChangeControlBanner, commentMissing } from "@/components/(playground)/compliance/change-control/parts";
import { changeApi, commentModeOf, notifyChangeControl, useChangeControl, useChangeData, when } from "@/components/(playground)/compliance/change-control/api";
import { APPLIES, HINT, SECTION } from "@/components/(playground)/compliance/enforcement/controls";
import getMessage from "@/constants/messages";
import { DELIVERY_MODES, type OpenShellTarget } from "@/lib/platform/openshell/target";
import type { ReportEntry, ReportStatus } from "@/lib/platform/openshell/translate";
import type { BundleSource } from "@/lib/platform/openshell/bundle";
import type { DeliveryView } from "@/lib/platform/openshell/store";

export const OPENSHELL_URL = "/api/compliance/openshell";

export type OpenShellView = {
	databaseConfigId: string;
	environment: string;
	project: { id: string; name: string };
	target: OpenShellTarget;
	updatedAt: string | null;
	canEdit: boolean;
	preview: {
		yaml: string;
		policyHash: string;
		translatorVersion: string;
		report: ReportEntry[];
		summary: Record<ReportStatus, number>;
		source: BundleSource;
	};
	deliveries: DeliveryView[];
};

const FIELD =
	"w-full rounded-sm border border-stone-300 bg-white px-2 py-1 font-mono text-xs text-stone-900 disabled:opacity-60 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100";

const STATUS_TONE: Record<string, string> = {
	translated: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300",
	partial: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300",
	unsupported: "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300",
	not_applicable: "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300",
	applied: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300",
	unchanged: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300",
	failed: "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300",
	refused: "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300",
};

function Badge({ tone, children }: { tone: string; children: React.ReactNode }) {
	return <span className={`inline-flex whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[11px] font-medium ${STATUS_TONE[tone] ?? STATUS_TONE.not_applicable}`}>{children}</span>;
}

const version = (v: number | null) => (v === null ? getMessage().OPENSHELL_SOURCE_NO_VERSION : `v${v}`);
const shortHash = (hash: string) => hash.slice(0, 12);

function TargetSettings({ view, onSaved }: { view: OpenShellView; onSaved: (next: OpenShellView) => void }) {
	const m = getMessage();
	const [control] = useChangeControl();
	const mode = commentModeOf(control);
	const [enabled, setEnabled] = useState(view.target.enabled);
	const [delivery, setDelivery] = useState(view.target.delivery);
	const [sandboxes, setSandboxes] = useState(view.target.sandboxes.join("\n"));
	const [gateway, setGateway] = useState(view.target.gateway);
	const [comment, setComment] = useState("");
	const [saving, setSaving] = useState(false);
	const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
	useEffect(() => {
		setEnabled(view.target.enabled);
		setDelivery(view.target.delivery);
		setSandboxes(view.target.sandboxes.join("\n"));
		setGateway(view.target.gateway);
	}, [view.target]);
	const disabled = !view.canEdit || saving;
	const dirty =
		enabled !== view.target.enabled ||
		delivery !== view.target.delivery ||
		gateway.trim() !== view.target.gateway ||
		sandboxes.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).sort().join("\n") !== view.target.sandboxes.join("\n");

	const save = async () => {
		setSaving(true);
		setMessage(null);
		try {
			const { body } = await changeApi<OpenShellView>(OPENSHELL_URL, {
				method: "PUT",
				body: JSON.stringify({
					databaseConfigId: view.databaseConfigId,
					target: { enabled, delivery, gateway: gateway.trim(), sandboxes: sandboxes.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) },
					...(comment.trim() ? { changeComment: comment.trim() } : {}),
				}),
			});
			setComment("");
			setMessage({ ok: true, text: m.OPENSHELL_SAVED });
			onSaved(body);
			notifyChangeControl();
		} catch (err) {
			setMessage({ ok: false, text: err instanceof Error ? err.message : m.OPERATION_FAILED });
		} finally {
			setSaving(false);
		}
	};

	return (
		<section className={SECTION} aria-labelledby="openshell-target-title">
			<h2 id="openshell-target-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
				{m.OPENSHELL_TARGET_TITLE}
			</h2>
			{!view.canEdit ? <p className={`mt-1 ${HINT}`}>{m.OPENSHELL_READ_ONLY}</p> : null}
			<div className="mt-3 flex items-start justify-between gap-4">
				<div className="space-y-0.5">
					<label htmlFor="openshell-enabled" className="text-sm font-medium text-stone-900 dark:text-stone-100">
						{m.OPENSHELL_ENABLED_LABEL}
					</label>
					<p className={HINT}>{m.OPENSHELL_ENABLED_HINT}</p>
				</div>
				<Switch id="openshell-enabled" checked={enabled} disabled={disabled} onCheckedChange={setEnabled} />
			</div>
			<fieldset className="mt-3 border-t border-stone-200 pt-3 dark:border-stone-700" disabled={disabled}>
				<legend className="text-xs font-medium text-stone-700 dark:text-stone-200">{m.OPENSHELL_DELIVERY_LABEL}</legend>
				<div className="mt-2 grid gap-2">
					{DELIVERY_MODES.map((option) => (
						<label key={option} className="flex items-start gap-2 text-xs text-stone-700 dark:text-stone-200">
							<input type="radio" name="openshell-delivery" value={option} checked={delivery === option} onChange={() => setDelivery(option)} className="mt-0.5" />
							<span>
								<span className="font-medium">{m.OPENSHELL_DELIVERY_OPTIONS[option].label}</span>
								<span className={`block ${HINT}`}>{m.OPENSHELL_DELIVERY_OPTIONS[option].hint}</span>
							</span>
						</label>
					))}
				</div>
				<div className="mt-3 grid gap-3 sm:grid-cols-2">
					{delivery === "sandboxes" ? (
						<label className="grid gap-1 text-xs text-stone-600 dark:text-stone-300">
							{m.OPENSHELL_SANDBOXES_LABEL}
							<textarea rows={3} spellCheck={false} className={FIELD} value={sandboxes} onChange={(e) => setSandboxes(e.target.value)} />
							<span className={HINT}>{m.OPENSHELL_SANDBOXES_HINT}</span>
						</label>
					) : null}
					{delivery !== "file" ? (
						<label className="grid gap-1 text-xs text-stone-600 dark:text-stone-300">
							{m.OPENSHELL_GATEWAY_LABEL}
							<input type="text" autoComplete="off" spellCheck={false} placeholder={m.OPENSHELL_GATEWAY_PLACEHOLDER} className={FIELD} value={gateway} onChange={(e) => setGateway(e.target.value)} />
							<span className={HINT}>{m.OPENSHELL_GATEWAY_HINT}</span>
						</label>
					) : null}
				</div>
			</fieldset>
			{view.canEdit ? (
				<div className="mt-3 space-y-2 border-t border-stone-200 pt-3 dark:border-stone-700">
					<ChangeCommentField mode={mode} value={comment} onChange={setComment} disabled={disabled} />
					<div className="flex flex-wrap items-center gap-2">
						<Button size="sm" disabled={disabled || !dirty || commentMissing(mode, comment)} onClick={() => void save()}>
							{saving ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
							{saving ? m.OPENSHELL_SAVING : m.OPENSHELL_SAVE}
						</Button>
						{message ? (
							<span role={message.ok ? "status" : "alert"} className={`text-xs ${message.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400"}`}>
								{message.text}
							</span>
						) : null}
					</div>
				</div>
			) : null}
		</section>
	);
}

function Report({ view }: { view: OpenShellView }) {
	const m = getMessage();
	const { report, summary, source, policyHash, translatorVersion } = view.preview;
	return (
		<section className={SECTION} aria-labelledby="openshell-report-title">
			<h2 id="openshell-report-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
				{m.OPENSHELL_REPORT_TITLE}
			</h2>
			<p className={`mt-1 ${HINT}`}>{m.OPENSHELL_REPORT_HINT}</p>
			<p className={`mt-2 ${APPLIES}`}>{m.OPENSHELL_SOURCE_LINE(version(source.organisationVersion), version(source.environmentVersion))}</p>
			{source.requireApproval ? <p className={HINT}>{m.OPENSHELL_SOURCE_APPROVAL}</p> : null}
			<p className={`mt-1 ${HINT}`}>
				{m.OPENSHELL_POLICY_HASH}: <span className="font-mono">{shortHash(policyHash)}</span> · {m.OPENSHELL_TRANSLATOR}: <span className="font-mono">{translatorVersion}</span>
			</p>
			<div className="mt-2 flex flex-wrap gap-1.5" aria-label={m.OPENSHELL_REPORT_COL_STATUS}>
				{(Object.keys(m.OPENSHELL_REPORT_STATUS) as ReportStatus[]).map((status) => (
					<Badge key={status} tone={status}>
						{m.OPENSHELL_REPORT_STATUS[status]}: {summary[status] ?? 0}
					</Badge>
				))}
			</div>
			<Link href="/compliance/policies#coding-agents" className="mt-2 inline-block text-xs text-sky-700 underline dark:text-sky-400">
				{m.OPENSHELL_EDIT_RULES_LINK}
			</Link>
			{report.length === 0 ? (
				<p className={`mt-3 ${HINT}`}>{m.OPENSHELL_REPORT_EMPTY}</p>
			) : (
				<div className="mt-3 overflow-x-auto">
					<table className="w-full min-w-[640px] text-left text-xs">
						<thead className="text-stone-500 dark:text-stone-400">
							<tr>
								<th className="py-1 pr-3 font-medium">{m.OPENSHELL_REPORT_COL_RULE}</th>
								<th className="py-1 pr-3 font-medium">{m.OPENSHELL_REPORT_COL_STATUS}</th>
								<th className="py-1 pr-3 font-medium">{m.OPENSHELL_REPORT_COL_CONSTRUCT}</th>
								<th className="py-1 font-medium">{m.OPENSHELL_REPORT_COL_DETAIL}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{report.map((entry) => (
								<tr key={`${entry.rule}-${entry.reason}`} className="border-t border-stone-100 align-top dark:border-stone-800">
									<td className="py-1.5 pr-3">
										<span className="font-mono">{entry.rule}</span>
										{entry.value ? <span className={`block ${HINT}`}>{entry.value}</span> : null}
									</td>
									<td className="py-1.5 pr-3">
										<Badge tone={entry.status}>{m.OPENSHELL_REPORT_STATUS[entry.status]}</Badge>
									</td>
									<td className="py-1.5 pr-3 font-mono">{entry.openshell ?? ""}</td>
									<td className="py-1.5">{m.OPENSHELL_REPORT_REASONS[entry.reason] ?? entry.reason}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</section>
	);
}

function Preview({ view }: { view: OpenShellView }) {
	const m = getMessage();
	const [copied, setCopied] = useState(false);
	const copy = async () => {
		try {
			await navigator.clipboard.writeText(view.preview.yaml);
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		} catch {
			setCopied(false);
		}
	};
	const download = () => {
		const url = URL.createObjectURL(new Blob([view.preview.yaml], { type: "application/yaml" }));
		const a = document.createElement("a");
		a.href = url;
		a.download = `openshell-policy-${view.environment || "environment"}.yaml`;
		a.click();
		URL.revokeObjectURL(url);
	};
	return (
		<section className={SECTION} aria-labelledby="openshell-preview-title">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div>
					<h2 id="openshell-preview-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
						{m.OPENSHELL_PREVIEW_TITLE}
					</h2>
					<p className={HINT}>{m.OPENSHELL_PREVIEW_HINT}</p>
				</div>
				<div className="flex gap-2">
					<Button size="sm" variant="outline" onClick={() => void copy()}>
						{copied ? <CheckCircle2 className="mr-1.5 size-3.5" aria-hidden /> : <Copy className="mr-1.5 size-3.5" aria-hidden />}
						{copied ? m.OPENSHELL_COPIED : m.OPENSHELL_COPY}
					</Button>
					<Button size="sm" variant="outline" onClick={download}>
						<Download className="mr-1.5 size-3.5" aria-hidden />
						{m.OPENSHELL_DOWNLOAD}
					</Button>
				</div>
			</div>
			<pre className="mt-3 max-h-112 overflow-auto rounded-md border border-stone-200 bg-stone-50 p-3 font-mono text-[11px] leading-relaxed text-stone-800 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-200">
				{view.preview.yaml}
			</pre>
		</section>
	);
}

function Deliveries({ view }: { view: OpenShellView }) {
	const m = getMessage();
	return (
		<section className={SECTION} aria-labelledby="openshell-deliveries-title">
			<h2 id="openshell-deliveries-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
				{m.OPENSHELL_DELIVERIES_TITLE}
			</h2>
			{!view.target.enabled ? <p className={`mt-1 ${HINT}`}>{m.OPENSHELL_DELIVERIES_OFF}</p> : null}
			{view.deliveries.length === 0 ? (
				<p className={`mt-2 ${HINT}`}>{m.OPENSHELL_DELIVERIES_EMPTY}</p>
			) : (
				<div className="mt-2 overflow-x-auto">
					<table className="w-full min-w-[720px] text-left text-xs">
						<thead className="text-stone-500 dark:text-stone-400">
							<tr>
								<th className="py-1 pr-3 font-medium">{m.OPENSHELL_COL_HOST}</th>
								<th className="py-1 pr-3 font-medium">{m.OPENSHELL_COL_GATEWAY}</th>
								<th className="py-1 pr-3 font-medium">{m.OPENSHELL_COL_MODE}</th>
								<th className="py-1 pr-3 font-medium">{m.OPENSHELL_COL_STATE}</th>
								<th className="py-1 pr-3 font-medium">{m.OPENSHELL_COL_POLICY}</th>
								<th className="py-1 font-medium">{m.OPENSHELL_COL_REPORTED}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{view.deliveries.map((d) => (
								<tr key={`${d.deviceId}-${d.gateway}`} className="border-t border-stone-100 align-top dark:border-stone-800">
									<td className="py-1.5 pr-3">
										{d.hostname}
										{d.openshellVersion ? <span className={`block ${HINT}`}>{m.OPENSHELL_VERSION_LABEL(d.openshellVersion)}</span> : null}
									</td>
									<td className="py-1.5 pr-3 font-mono">{d.gateway || m.OPENSHELL_ACTIVE_GATEWAY}</td>
									<td className="py-1.5 pr-3">{m.OPENSHELL_DELIVERY_MODES_SHORT[d.mode] ?? d.mode}</td>
									<td className="py-1.5 pr-3">
										<Badge tone={d.state}>{m.OPENSHELL_DELIVERY_STATES[d.state] ?? d.state}</Badge>
										{d.error ? <span className="mt-1 block max-w-xs wrap-break-word text-red-700 dark:text-red-400">{d.error}</span> : null}
										{d.sandboxes.length ? (
											<ul className="mt-1 space-y-0.5">
												{d.sandboxes.map((s) => (
													<li key={s.name} className={HINT}>
														<span className="font-mono">{s.name}</span>: {m.OPENSHELL_SANDBOX_STATES[s.state] ?? s.state}
														{s.error ? ` — ${s.error}` : ""}
													</li>
												))}
											</ul>
										) : null}
									</td>
									<td className="py-1.5 pr-3">
										<span className="font-mono">{d.policyHash ? shortHash(d.policyHash) : "—"}</span>
										{d.policyHash ? (
											<span className={`block ${HINT}`}>
												{d.policyHash === view.preview.policyHash ? m.OPENSHELL_CURRENT_POLICY : m.OPENSHELL_OUTDATED_POLICY} ·{" "}
												{m.OPENSHELL_VERSIONS(version(d.organisationVersion), version(d.environmentVersion))}
											</span>
										) : null}
									</td>
									<td className="py-1.5">{when(d.reportedAt)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</section>
	);
}

export default function OpenShellSettings() {
	const m = getMessage();
	const [load, reload] = useChangeData<OpenShellView>(OPENSHELL_URL);
	const [saved, setSaved] = useState<OpenShellView | null>(null);
	useEffect(() => setSaved(null), [load]);
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message || m.OPENSHELL_LOAD_FAILED} onRetry={reload} />;
	const view = saved ?? load.data;
	return (
		<div className="space-y-4" data-testid="openshell-settings">
			<p className={APPLIES}>{m.OPENSHELL_SCOPE(view.project.name, view.environment)}</p>
			<ChangeControlBanner />
			<TargetSettings view={view} onSaved={setSaved} />
			<Deliveries view={view} />
			<Report view={view} />
			<Preview view={view} />
		</div>
	);
}
