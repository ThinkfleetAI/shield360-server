"use client";

/**
 * SHIELD: virtual patching — verification on a Known CVEs row. For each layer
 * whose patch is on for the app (Edge, SDK): Verified, Failed or Unverified
 * and why, the run waiting for the runner, and the steps behind the verdict
 * (each sample as sent, what became of it, the rule it was recorded under).
 * A failed verification is a broken patch and says so loudly. "Verify" (red
 * team permission) makes a verification run for that protection, "Verify all
 * on <app>" one run for every protection on the app; the answer is the
 * command to run, as for any red team run (lib/red-team/cve/*).
 *
 * Presentation only: the server checks the permission, the environment and
 * every safety condition again.
 */

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import type { PendingVerification, ProtectionRef, VerificationView } from "@/lib/red-team/cve/store";
import type { CveLayer } from "@/lib/red-team/cve/plan";
import type { Exposure, ExposureAsset } from "@/lib/security/patch-feed/exposure";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

export type VerificationData = { verifications: VerificationView[]; pending: PendingVerification[]; canVerify: boolean; targets: { id: string; host: string }[] } | null;

export const CVE_RUNS_API = "/api/red-team/cve-runs";
const LAYERS: CveLayer[] = ["edge", "sdk"];
const MUTED = "text-stone-500 dark:text-stone-400";
const BADGE = "inline-flex rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset";
const TONE: Record<string, string> = {
	verified: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	failed: "bg-red-600 text-white ring-red-700 dark:bg-red-700 dark:ring-red-600",
	unverified: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
};

/** The layers whose patch is on for this app: the ones a verification can prove. */
// SHIELD: virtual patching, OS layer — an OS package's workload behind Edge: its Edge pack, verified like an app's.
export const verifiableLayers = (asset: Pick<ExposureAsset, "kind" | "edge" | "sdk">): CveLayer[] =>
	(asset.kind === "app" ? LAYERS : asset.kind === "workload" ? (["edge"] as CveLayer[]) : []).filter((l) => asset[l].available && asset[l].mode !== "off");

/** Every protection on for one app across the exposures shown, for "Verify all". */
export function protectionsOnApp(exposures: Exposure[], app: string): ProtectionRef[] {
	return exposures.flatMap((e) => (e.resolved ? [] : e.assets.filter((a) => a.name === app).flatMap((a) => verifiableLayers(a).map((layer) => ({ advisory: e.advisory, asset: app, layer })))));
}

const when = (iso: string) => (iso ? formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" }) : "—");

function Steps({ v }: { v: VerificationView }) {
	const m = getMessage();
	return (
		<ul className="ml-2 mt-1 flex flex-col gap-1" data-testid="kcve-verify-steps">
			{v.detail.steps.map((s) => (
				<li key={s.sample} className={s.outcome === "missed" ? "text-red-700 dark:text-red-300" : ""}>
					<div className="font-mono">{m.VPV_STEP(s.sample, s.stepId ? `${s.method} ${s.path}` : "", s.status)}</div>
					<div className={MUTED}>
						{s.skipped ? (m.VPV_SKIP[s.skipped] ?? s.skipped) : s.outcome ? (m.VPV_OUTCOME[s.outcome] ?? s.outcome) : ""}
						{s.rule ? ` · ${m.VPV_RECORDED_AS(s.rule, when(s.recordedAt ? (s.recordedAt.includes("T") ? s.recordedAt : `${s.recordedAt.replace(" ", "T")}Z`) : ""))}` : ""}
						{s.traceId ? ` · ${s.traceId}` : ""}
					</div>
					{s.classes.length ? <div className={MUTED}>{m.VPV_MADE_SAFE(s.classes.map((c) => m.VPV_CLASS[c] ?? c).join(", "))}</div> : null}
				</li>
			))}
		</ul>
	);
}

function LayerVerification({ layer, v, pending, promoteGated, canVerify, onVerify, exposure, asset }: { layer: CveLayer; v: VerificationView | undefined; pending: PendingVerification | undefined; promoteGated: boolean; canVerify: boolean; onVerify: () => void; exposure: Exposure; asset: ExposureAsset }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const state = v?.state ?? "unverified";
	const reason = v ? v.reason : "never";
	return (
		<div className="flex flex-col gap-1" data-testid={`kcve-verify-${layer}`}>
			<div className="flex flex-wrap items-center gap-1">
				<span className="font-medium">{m.KCVE_LAYER_LABEL[layer]}</span>
				<span className={`${BADGE} ${TONE[state]}`}>{m.VPV_STATE_LABEL[state]}</span>
				{canVerify ? (
					<Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={onVerify} aria-label={m.VPV_VERIFY_ARIA(m.KCVE_LAYER_LABEL[layer], exposure.advisory, asset.name)}>
						{m.VPV_VERIFY}
					</Button>
				) : null}
			</div>
			{state === "failed" && v ? (
				<div role="alert" className="rounded-md border border-red-300 bg-red-50 p-2 text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
					{m.VPV_FAILED_LOUD(v.detail.missed, v.detail.sent)}
				</div>
			) : null}
			{reason && state !== "failed" ? <div className={MUTED}>{m.VPV_REASON[reason] ?? m.VPV_REASON.unverifiable}</div> : null}
			{promoteGated && state !== "verified" ? <div className={MUTED}>{m.VPV_NOT_PROMOTED}</div> : null}
			{v ? (
				<div className={MUTED}>
					{m.VPV_CHECKED(when(v.checkedAt))} · {m.VPV_COUNTS(v.detail.recorded, v.detail.sent, v.detail.skipped)}
				</div>
			) : null}
			{pending ? <div className={`font-mono ${MUTED}`}>{m.VPV_PENDING(pending.command)}</div> : null}
			{v && v.detail.steps.length ? (
				<>
					<button type="button" className="self-start text-sky-700 underline dark:text-sky-400" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
						{open ? m.VPV_STEPS_HIDE : m.VPV_STEPS_SHOW}
					</button>
					{open ? <Steps v={v} /> : null}
				</>
			) : null}
		</div>
	);
}

function VerifyDialog({ protections, targets, onDone, onCancel }: { protections: ProtectionRef[]; targets: { id: string; host: string }[]; onDone: () => void; onCancel: () => void }) {
	const m = getMessage();
	const [targetId, setTargetId] = useState(targets[0]?.id ?? "");
	const [testSafe, setTestSafe] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const [command, setCommand] = useState<string | null>(null);
	const [noRun, setNoRun] = useState(false);
	const create = async () => {
		setSaving(true);
		setError("");
		try {
			const testSafePaths = testSafe
				.split(",")
				.map((p) => p.trim())
				.filter(Boolean);
			const response = await fetch(CVE_RUNS_API, {
				method: "POST",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ targetId, protections, scope: { paths: ["/"], testSafePaths, methods: testSafePaths.length ? ["GET", "HEAD", "POST"] : ["GET", "HEAD"] } }),
			});
			const body = (await response.json().catch(() => ({}))) as { run?: { command: string } | null; err?: string };
			if (!response.ok) {
				setError(body.err || m.VPV_CREATE_FAILED);
				return;
			}
			if (body.run) setCommand(body.run.command);
			else setNoRun(true);
			onDone();
		} catch {
			setError(m.VPV_CREATE_FAILED);
		} finally {
			setSaving(false);
		}
	};
	return (
		<div role="dialog" aria-label={m.VPV_DIALOG_TITLE(protections.length)} className="mt-1 flex flex-col gap-2 rounded-lg border border-stone-200 bg-stone-50 p-2 dark:border-stone-800 dark:bg-stone-900" onClick={(e) => e.stopPropagation()}>
			<div className="font-medium">{m.VPV_DIALOG_TITLE(protections.length)}</div>
			<div className={MUTED}>{m.VPV_DIALOG_HINT}</div>
			{command ? (
				<div data-testid="kcve-verify-command">
					<div>{m.VPV_CREATED}</div>
					<code className="block break-all rounded bg-stone-100 p-1 dark:bg-stone-800">{command}</code>
				</div>
			) : noRun ? (
				<div>{m.VPV_NO_RUN}</div>
			) : !targets.length ? (
				<div className={MUTED}>{m.VPV_NO_HOSTS}</div>
			) : (
				<>
					<label className="flex flex-col gap-1">
						<span>{m.VPV_HOST}</span>
						<select className="h-7 rounded-md border border-stone-300 bg-white px-2 text-xs dark:border-stone-700 dark:bg-stone-950" value={targetId} onChange={(e) => setTargetId(e.target.value)}>
							{targets.map((t) => (
								<option key={t.id} value={t.id}>
									{t.host}
								</option>
							))}
						</select>
					</label>
					<label className="flex flex-col gap-1">
						<span>{m.VPV_TEST_SAFE}</span>
						<Input className="h-7 text-xs" value={testSafe} onChange={(e) => setTestSafe(e.target.value)} placeholder={m.VPV_TEST_SAFE_PLACEHOLDER} />
					</label>
				</>
			)}
			{error ? <p className="text-red-600 dark:text-red-400">{error}</p> : null}
			<div className="flex gap-2">
				{!command && !noRun && targets.length ? (
					<Button size="sm" className="h-7 px-2 text-xs" disabled={saving || !targetId} onClick={() => void create()}>
						{m.VPV_START}
					</Button>
				) : null}
				<Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={onCancel}>
					{m.VPV_CANCEL}
				</Button>
			</div>
		</div>
	);
}

export default function VerifyCell({ data, exposure, asset, allOnApp, promoteOn, onChanged }: { data: VerificationData | undefined; exposure: Exposure; asset: ExposureAsset; allOnApp: ProtectionRef[]; promoteOn: boolean; onChanged: () => void }) {
	const m = getMessage();
	const [dialog, setDialog] = useState<ProtectionRef[] | null>(null);
	const layers = verifiableLayers(asset);
	if (!layers.length || data === undefined || exposure.resolved) return null;
	if (data === null) return <div className={`mt-2 text-xs ${MUTED}`}>{m.VPV_UNAVAILABLE}</div>;
	const find = <T extends { advisory: string; asset: string; layer: string }>(list: T[], layer: CveLayer) => list.find((x) => x.advisory === exposure.advisory && x.asset === asset.name && x.layer === layer);
	return (
		<div className="mt-2 space-y-2 text-xs" data-testid="kcve-verify" onClick={(e) => e.stopPropagation()}>
			<div className="font-medium">{m.VPV_TITLE}</div>
			{layers.map((layer) => (
				<LayerVerification
					key={layer}
					layer={layer}
					v={find(data.verifications, layer)}
					pending={find(data.pending, layer)}
					// Only Edge packs are promoted (promote.ts); verification is one of the conditions.
					promoteGated={promoteOn && layer === "edge" && asset[layer].mode === "monitor"}
					canVerify={data.canVerify}
					onVerify={() => setDialog([{ advisory: exposure.advisory, asset: asset.name, layer }])}
					exposure={exposure}
					asset={asset}
				/>
			))}
			{data.canVerify && allOnApp.length > 1 ? (
				<Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setDialog(allOnApp)}>
					{m.VPV_VERIFY_ALL(asset.name)}
				</Button>
			) : null}
			{dialog ? <VerifyDialog protections={dialog} targets={data.targets} onDone={onChanged} onCancel={() => setDialog(null)} /> : null}
		</div>
	);
}
