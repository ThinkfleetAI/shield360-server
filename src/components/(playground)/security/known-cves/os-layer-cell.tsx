"use client";

/**
 * SHIELD: virtual patching, OS layer — on Known CVEs, an OS package asset's
 * host or workload: whether Edge shields its network surface (coverage, not
 * a patch) and the controller's runtime containment for it, with Protect
 * (monitor first, block as a confirmed second step, off for what was
 * switched on here), its recent containment events and its allow list.
 *
 * Presentation only: the containment route checks every permission, the
 * change freeze and change control again; what block actually does on the
 * target's kernel is what its controller reported, said as is.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { ContainmentAllow, ContainmentLearned, ContainmentMode } from "@/lib/security/os-layer/containment";
import type { ContainmentEventRow } from "@/lib/security/os-layer/containment-store";
import type { Exposure, ExposureAsset } from "@/lib/security/patch-feed/exposure";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

export const CONTAINMENT_API = "/api/security/virtual-patching/containment";

const MUTED = "text-stone-500 dark:text-stone-400";
const BADGE = "inline-flex rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset";
const NEUTRAL = "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700";
const GOOD = "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900";
const INFO = "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900";
const WARN = "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900";
const MODE_TONE: Record<ContainmentMode, string> = { off: NEUTRAL, monitor: INFO, block: GOOD };
const FIELD = "w-full rounded-md border border-stone-300 bg-white px-2 py-1 font-mono text-xs dark:border-stone-700 dark:bg-stone-950";

const when = (iso: string | null) => (iso ? formatDateTime(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`, { dateStyle: "medium", timeStyle: "short" }) : "—");

type Policy = { mode: ContainmentMode; learnUntil: string | null; learningHours: number; allow: ContainmentAllow; learned: ContainmentLearned; reported: { mechanisms?: { exec: string; write: string; enforce: string }; kernel?: string }; reportedAt: string | null };
type Detail = { target: string; policy: Policy | null; events: ContainmentEventRow[] | null; eventsDays: number; canManage: boolean };
type DetailLoad = { state: "loading" } | { state: "error" } | { state: "ready"; data: Detail };

const lines = (text: string) =>
	text
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean);

/** The directory of a written file, as an allow-list entry. */
const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "");

function ContainmentPanel({ target, canAct, commentMode, generation }: { target: string; canAct: boolean; commentMode: "off" | "optional" | "required"; generation: number }) {
	const m = getMessage();
	const [load, setLoad] = useState<DetailLoad>({ state: "loading" });
	const [draft, setDraft] = useState({ exec: "", write: "", hosts: "", protectedPaths: "", learningHours: "" });
	const [comment, setComment] = useState("");
	const [notice, setNotice] = useState<{ tone: "error" | "info"; text: string } | null>(null);
	const [saving, setSaving] = useState(false);
	const seq = useRef(0);

	const fetchDetail = useCallback(async () => {
		const mine = ++seq.current;
		setLoad({ state: "loading" });
		try {
			const response = await fetch(`${CONTAINMENT_API}?${new URLSearchParams({ target }).toString()}`, { headers: getRequestHeaders({}) });
			const body = (await response.json().catch(() => ({}))) as { data?: Detail };
			if (seq.current !== mine) return;
			if (!response.ok || !body.data) return setLoad({ state: "error" });
			const allow = body.data.policy?.allow ?? { exec: [], write: [], hosts: [], protectedPaths: [] };
			setDraft({ exec: allow.exec.join("\n"), write: allow.write.join("\n"), hosts: allow.hosts.join("\n"), protectedPaths: allow.protectedPaths.join("\n"), learningHours: String(body.data.policy?.learningHours ?? 24) });
			setLoad({ state: "ready", data: body.data });
		} catch {
			if (seq.current === mine) setLoad({ state: "error" });
		}
	}, [target]);

	useEffect(() => {
		void fetchDetail();
	}, [fetchDetail, generation]);

	const save = async (next: typeof draft) => {
		setSaving(true);
		setNotice(null);
		try {
			const response = await fetch(CONTAINMENT_API, {
				method: "PATCH",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({
					target,
					exec: lines(next.exec),
					write: lines(next.write),
					hosts: lines(next.hosts),
					protectedPaths: lines(next.protectedPaths),
					learningHours: Number(next.learningHours),
					...(comment.trim() ? { changeComment: comment.trim() } : {}),
				}),
			});
			const body = (await response.json().catch(() => ({}))) as { err?: string };
			if (!response.ok) setNotice({ tone: "error", text: body.err || m.KCVE_CONTAINMENT_FAILED });
			else {
				setNotice({ tone: "info", text: m.KCVE_CONTAINMENT_SAVED });
				setComment("");
				void fetchDetail();
			}
		} catch {
			setNotice({ tone: "error", text: m.KCVE_CONTAINMENT_FAILED });
		} finally {
			setSaving(false);
		}
	};

	const allowFromEvent = (e: ContainmentEventRow) => {
		const add = (text: string, entry: string) => (entry && !lines(text).includes(entry) ? [...lines(text), entry].join("\n") : text);
		const next = { ...draft };
		if (e.kind === "exec") next.exec = add(draft.exec, e.exe);
		else if (e.kind === "write") next.write = add(draft.write, dirOf(e.path));
		else if (e.kind === "connect") next.hosts = add(draft.hosts, e.dst);
		setDraft(next);
		void save(next);
	};

	if (load.state === "loading") return <p className={`text-xs ${MUTED}`}>{m.KCVE_CONTAINMENT_LOADING}</p>;
	if (load.state === "error")
		return (
			<div className="flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
				<span>{m.KCVE_CONTAINMENT_READ_FAILED}</span>
				<Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => void fetchDetail()}>
					{m.KCVE_RETRY}
				</Button>
			</div>
		);
	const { policy, events, eventsDays } = load.data;
	const editable = canAct && load.data.canManage;
	const commentBlocks = commentMode === "required" && !comment.trim();
	const mech = policy?.reported?.mechanisms;
	return (
		<div className="mt-2 flex flex-col gap-3 rounded-md border border-stone-200 p-2 text-xs dark:border-stone-800" onClick={(ev) => ev.stopPropagation()}>
			{mech ? <p className={MUTED}>{m.KCVE_CONTAINMENT_MECHANISMS(mech.exec, mech.write, mech.enforce, policy?.reported?.kernel ?? "")}</p> : null}
			{policy ? <p className={MUTED}>{m.KCVE_CONTAINMENT_LEARNED(policy.learned.exec.length, policy.learned.write.length, policy.learned.hosts.length)}</p> : null}
			{notice ? <p className={notice.tone === "error" ? "text-red-700 dark:text-red-300" : "text-emerald-700 dark:text-emerald-300"}>{notice.text}</p> : null}
			<div>
				<div className="mb-1 font-medium">{m.KCVE_CONTAINMENT_EVENTS}</div>
				{events === null ? (
					<p className={MUTED}>{m.KCVE_CONTAINMENT_EVENTS_UNAVAILABLE}</p>
				) : !events.length ? (
					<p className={MUTED}>{m.KCVE_CONTAINMENT_EVENTS_EMPTY(eventsDays)}</p>
				) : (
					<ul className="flex flex-col gap-1">
						{events.map((e, i) => {
							const subject = e.kind === "connect" ? e.dst : e.kind === "write" ? e.path : e.exe;
							return (
								<li key={`${e.at}-${i}`} className="flex flex-wrap items-center gap-1">
									<span className={MUTED}>{when(e.at)}</span>
									<span className={`${BADGE} ${NEUTRAL}`}>{m.KCVE_CONTAINMENT_KIND[e.kind as "exec"] ?? e.kind}</span>
									<span className={`${BADGE} ${e.action === "killed" || e.action === "denied" ? GOOD : e.action === "reported" ? INFO : WARN}`}>{m.KCVE_CONTAINMENT_ACTION[e.action as "reported"] ?? e.action}</span>
									<span className="font-mono">{subject}</span>
									{e.args ? <span className={`font-mono ${MUTED}`}>{e.args}</span> : null}
									{e.parentExe ? <span className={MUTED}>{m.KCVE_CONTAINMENT_EVENT_PARENT(e.parentExe)}</span> : null}
									{e.count > 1 ? <span className={MUTED}>{m.KCVE_CONTAINMENT_EVENT_COUNT(e.count)}</span> : null}
									{editable && subject && !(e.kind === "write" && !dirOf(e.path).startsWith("/")) ? (
										<Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={saving || commentBlocks} onClick={() => allowFromEvent(e)} aria-label={m.KCVE_CONTAINMENT_ALLOW_ARIA(subject)}>
											{m.KCVE_CONTAINMENT_ALLOW}
										</Button>
									) : null}
								</li>
							);
						})}
					</ul>
				)}
			</div>
			<div className="flex flex-col gap-2">
				<div className="font-medium">{m.KCVE_CONTAINMENT_ALLOW_LIST}</div>
				{(
					[
						["exec", m.KCVE_CONTAINMENT_ALLOW_EXEC],
						["write", m.KCVE_CONTAINMENT_ALLOW_WRITE],
						["hosts", m.KCVE_CONTAINMENT_ALLOW_HOSTS],
						["protectedPaths", m.KCVE_CONTAINMENT_PROTECTED],
					] as const
				).map(([key, label]) => (
					<label key={key} className="flex flex-col gap-1">
						<span className={MUTED}>{label}</span>
						<textarea className={FIELD} rows={3} value={draft[key]} disabled={!editable || saving} onChange={(ev) => setDraft({ ...draft, [key]: ev.target.value })} />
					</label>
				))}
				<label className="flex items-center gap-2">
					<span className={MUTED}>{m.KCVE_CONTAINMENT_LEARNING_HOURS}</span>
					<input type="number" min={0} max={720} className={`${FIELD} w-24`} value={draft.learningHours} disabled={!editable || saving} onChange={(ev) => setDraft({ ...draft, learningHours: ev.target.value })} />
				</label>
				{editable && commentMode !== "off" ? (
					<label className="flex flex-col gap-1">
						<span className={MUTED}>{commentMode === "required" ? m.KCVE_COMMENT_REQUIRED : m.KCVE_COMMENT_OPTIONAL}</span>
						<input className={FIELD} value={comment} onChange={(ev) => setComment(ev.target.value)} />
					</label>
				) : null}
				{editable ? (
					<div>
						<Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={saving || commentBlocks} onClick={() => void save(draft)}>
							{m.KCVE_CONTAINMENT_SAVE}
						</Button>
					</div>
				) : null}
			</div>
		</div>
	);
}

export default function OsLayerCell({
	exposure,
	asset,
	canAct,
	commentMode,
	onChanged,
}: {
	exposure: Exposure;
	asset: ExposureAsset;
	canAct: boolean;
	commentMode: "off" | "optional" | "required";
	onChanged: () => void;
}) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const [confirming, setConfirming] = useState<ContainmentMode | null>(null);
	const [comment, setComment] = useState("");
	const [saving, setSaving] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [generation, setGeneration] = useState(0);
	const os = asset.os;
	if (!os) return null;
	const c = os.containment;

	const act = async (mode: ContainmentMode) => {
		setSaving(true);
		setNotice(null);
		try {
			const response = await fetch(CONTAINMENT_API, {
				method: "POST",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ advisory: exposure.advisory, asset: asset.name, mode, ...(mode === "block" ? { confirmBlock: true } : {}), ...(comment.trim() ? { changeComment: comment.trim() } : {}) }),
			});
			const body = (await response.json().catch(() => ({}))) as { err?: string };
			if (!response.ok) setNotice(body.err || m.KCVE_CONTAINMENT_FAILED);
			else {
				setConfirming(null);
				setComment("");
				setGeneration((g) => g + 1);
				onChanged();
			}
		} catch {
			setNotice(m.KCVE_CONTAINMENT_FAILED);
		} finally {
			setSaving(false);
		}
	};

	const shieldTone = os.shield.state === "shielded" ? GOOD : os.shield.state === "behind_edge_unknown" ? INFO : NEUTRAL;
	const commentBlocks = commentMode === "required" && !comment.trim();
	return (
		<div className="mt-1 flex flex-col gap-1" onClick={(ev) => ev.stopPropagation()}>
			<div className="flex flex-wrap items-center gap-1">
				<span className={`${BADGE} ${NEUTRAL}`}>{m.KCVE_OS_TARGET_LABEL[os.target]}</span>
				<span className={`${BADGE} ${shieldTone}`} title={os.shield.surface ? m.KCVE_OS_SHIELD_HINT[os.shield.surface] : undefined}>
					{m.KCVE_OS_SHIELD_LABEL[os.shield.state]}
				</span>
			</div>
			{os.shield.state === "shielded" ? <span className={MUTED}>{m.KCVE_OS_SHIELD_PRIVATE}</span> : null}
			<div className="flex flex-wrap items-center gap-1">
				<span className={MUTED}>{m.KCVE_CONTAINMENT}</span>
				{c.available ? <span className={`${BADGE} ${MODE_TONE[c.mode]}`}>{m.KCVE_MODE_LABEL[c.mode]}</span> : <span className={MUTED}>{m.KCVE_CONTAINMENT_UNAVAILABLE}</span>}
				{c.viaFlow ? <span className={MUTED}>{m.KCVE_VIA_FLOW}</span> : null}
			</div>
			{c.learning && c.learnUntil ? <span className={MUTED}>{m.KCVE_CONTAINMENT_LEARNING(when(c.learnUntil))}</span> : null}
			{c.mode !== "off" ? <span className={MUTED}>{m.KCVE_CONTAINMENT_ENFORCEMENT[c.enforcement]}</span> : null}
			{c.reportedAt ? <span className={MUTED}>{m.KCVE_CONTAINMENT_REPORTED(when(c.reportedAt))}</span> : null}
			{notice ? <span className="text-red-700 dark:text-red-300">{notice}</span> : null}
			{canAct && c.available ? (
				confirming ? (
					<div className="flex flex-col gap-1 rounded-md border border-stone-200 p-2 dark:border-stone-800">
						<span>{confirming === "block" ? m.KCVE_CONTAINMENT_BLOCK_WARNING : confirming === "monitor" ? m.KCVE_CONTAINMENT_MONITOR_HINT : m.KCVE_CONTAINMENT_OFF_HINT}</span>
						{commentMode !== "off" ? (
							<label className="flex flex-col gap-1">
								<span className={MUTED}>{commentMode === "required" ? m.KCVE_COMMENT_REQUIRED : m.KCVE_COMMENT_OPTIONAL}</span>
								<input className={FIELD} value={comment} onChange={(ev) => setComment(ev.target.value)} />
							</label>
						) : null}
						<div className="flex gap-1">
							<Button size="sm" className="h-7 px-2 text-xs" disabled={saving || commentBlocks} onClick={() => void act(confirming)}>
								{confirming === "block" ? m.KCVE_CONFIRM_BLOCK : m.KCVE_CONFIRM}
							</Button>
							<Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={saving} onClick={() => setConfirming(null)}>
								{m.KCVE_CANCEL}
							</Button>
						</div>
					</div>
				) : (
					<div className="flex flex-wrap gap-1">
						{c.mode === "off" ? (
							<Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setConfirming("monitor")} aria-label={m.KCVE_ACTION_ARIA(m.KCVE_ACTION_MONITOR, m.KCVE_CONTAINMENT, exposure.advisory, asset.name)}>
								{m.KCVE_ACTION_MONITOR}
							</Button>
						) : null}
						{c.mode === "monitor" ? (
							<Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setConfirming("block")} aria-label={m.KCVE_ACTION_ARIA(m.KCVE_ACTION_BLOCK, m.KCVE_CONTAINMENT, exposure.advisory, asset.name)}>
								{m.KCVE_ACTION_BLOCK}
							</Button>
						) : null}
						{c.viaFlow ? (
							<Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setConfirming("off")} aria-label={m.KCVE_ACTION_ARIA(m.KCVE_ACTION_OFF, m.KCVE_CONTAINMENT, exposure.advisory, asset.name)}>
								{m.KCVE_ACTION_OFF}
							</Button>
						) : null}
					</div>
				)
			) : null}
			<div>
				<Button size="sm" variant="ghost" className="h-6 px-1 text-xs" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
					{open ? m.KCVE_CONTAINMENT_EVENTS_HIDE : m.KCVE_CONTAINMENT_EVENTS_SHOW}
				</Button>
			</div>
			{open ? <ContainmentPanel target={asset.name} canAct={canAct} commentMode={commentMode} generation={generation} /> : null}
		</div>
	);
}
