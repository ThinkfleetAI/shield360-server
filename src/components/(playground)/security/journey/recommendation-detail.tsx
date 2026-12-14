"use client";

/**
 * SHIELD: security journey — one recommendation opened: why it matters, what
 * is still open (each opening its page), how it is checked, a dismissal and
 * its reason, the owner, and the comment thread. Dismissing, restoring and
 * assigning only for those who may manage; commenting for them and a
 * monitoring provider's staff. The routes decide again.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/base/buttons/button";
import { sendJson, useJson } from "@/components/(playground)/security/automation/api";
import { AREA, FIELD, LABEL, Note, Pill, when } from "@/components/(playground)/security/automation/parts";
import getMessage from "@/constants/messages";
import { COMMENT_MAX, DISMISS_REASON_MAX, journeyCommentsApi, journeyItemApi, type JourneyComment, type JourneyRecommendation, type SecurityJourneyView } from "@/lib/security/journey/shared";

function Comments({ rec, canComment }: { rec: JourneyRecommendation; canComment: boolean }) {
	const m = getMessage();
	const list = useJson<{ comments: JourneyComment[] }>(journeyCommentsApi(rec.id));
	const [text, setText] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const send = async () => {
		setBusy(true);
		setError(null);
		const sent = await sendJson("POST", journeyCommentsApi(rec.id), { body: text });
		setBusy(false);
		if (!sent.ok) return setError(sent.err);
		setText("");
		list.reload();
	};
	return (
		<section className="flex flex-col gap-2" aria-label={m.SJ_COMMENTS}>
			<h4 className="text-xs font-semibold text-text-primary">{m.SJ_COMMENTS}</h4>
			{list.loading && !list.data ? (
				<p className="text-xs text-tertiary">{m.SJ_LOADING}</p>
			) : list.error && !list.data ? (
				<Note tone="error">{list.error}</Note>
			) : !list.data?.comments.length ? (
				<p className="text-xs text-tertiary">{m.SJ_NO_COMMENTS}</p>
			) : (
				<ul className="flex flex-col gap-2">
					{list.data.comments.map((c) => (
						<li key={c.id} className="rounded-lg bg-bg-primary px-3 py-2 ring-1 ring-border-secondary">
							<p className="text-xs text-tertiary">
								{c.provider ? m.SJ_COMMENT_BY_PROVIDER(c.author, c.provider, when(c.createdAt)) : m.SJ_COMMENT_BY(c.author, when(c.createdAt))}
							</p>
							<p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-text-secondary">{c.body}</p>
						</li>
					))}
				</ul>
			)}
			{canComment ? (
				<div className="flex flex-col gap-2">
					<label className={LABEL}>
						{m.SJ_COMMENT_ADD}
						<textarea className={AREA} value={text} maxLength={COMMENT_MAX} onChange={(e) => setText(e.target.value)} />
					</label>
					{error ? <Note tone="error">{error}</Note> : null}
					<Button size="sm" color="secondary" className="self-start" isDisabled={busy || !text.trim()} isLoading={busy} onPress={send}>
						{m.SJ_COMMENT_SEND}
					</Button>
				</div>
			) : null}
		</section>
	);
}

export function RecommendationDetail({ rec, view, reload, subjectHref }: { rec: JourneyRecommendation; view: SecurityJourneyView; reload: () => void; subjectHref: (subject: string) => string }) {
	const m = getMessage();
	const copy = m.SJ_REC[rec.id];
	const [reason, setReason] = useState("");
	const [assignee, setAssignee] = useState(rec.assignee?.userId ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => setAssignee(rec.assignee?.userId ?? ""), [rec.assignee?.userId]);

	const act = async (body: Record<string, unknown>) => {
		setBusy(true);
		setError(null);
		const sent = await sendJson("POST", journeyItemApi(rec.id), body);
		setBusy(false);
		if (!sent.ok) return setError(sent.err);
		setReason("");
		reload();
	};
	const dismissible = rec.check !== "done" && rec.check !== "not_applicable";

	return (
		<div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
			<div className="flex flex-col gap-3">
				<div>
					<h4 className="text-xs font-semibold text-text-primary">{m.SJ_WHY}</h4>
					<p className="mt-0.5 text-sm text-text-secondary">{copy.why}</p>
				</div>
				<div>
					<h4 className="text-xs font-semibold text-text-primary">{m.SJ_CHECK}</h4>
					<p className="mt-0.5 text-sm text-text-secondary">{copy.check}</p>
					{rec.check === "unknown" ? <p className="mt-1 text-xs text-error-primary">{m.SJ_UNKNOWN_HINT}</p> : null}
				</div>
				{rec.subjects.length ? (
					<div>
						<h4 className="text-xs font-semibold text-text-primary">{m.SJ_OPEN_ITEMS(rec.subjects.length + rec.moreSubjects)}</h4>
						<ul className="mt-1 flex flex-wrap gap-1">
							{rec.subjects.map((s) => (
								<li key={s}>
									<Link href={subjectHref(s)} className="inline-flex rounded-md bg-bg-primary px-2 py-0.5 text-xs text-brand-secondary ring-1 ring-border-secondary hover:underline">
										{s}
									</Link>
								</li>
							))}
							{rec.moreSubjects ? (
								<li>
									<Link href={rec.href} className="text-xs text-brand-secondary hover:underline">
										{m.SJ_MORE(rec.moreSubjects)}
									</Link>
								</li>
							) : null}
						</ul>
					</div>
				) : null}
				<Link href={rec.href} className="self-start text-sm font-medium text-brand-secondary hover:underline">
					{m.SJ_GO_TO(copy.where)}
				</Link>
			</div>
			<div className="flex flex-col gap-3">
				{rec.dismissed ? (
					<div className="flex flex-col gap-1">
						<span>
							<Pill>{m.SJ_STATUS_LABELS.dismissed}</Pill>
						</span>
						<p className="text-sm text-text-secondary">{m.SJ_DISMISSED_REASON(rec.dismissed.reason, when(rec.dismissed.at))}</p>
						{rec.status !== "dismissed" ? <p className="text-xs text-tertiary">{m.SJ_DISMISSED_BUT_DONE}</p> : null}
						{view.canManage ? (
							<Button size="sm" color="secondary" className="self-start" isDisabled={busy} onPress={() => act({ action: "restore" })}>
								{m.SJ_RESTORE}
							</Button>
						) : null}
					</div>
				) : view.canManage && dismissible ? (
					<div className="flex flex-col gap-2">
						<label className={LABEL}>
							{m.SJ_DISMISS_REASON}
							<input className={FIELD} value={reason} maxLength={DISMISS_REASON_MAX} onChange={(e) => setReason(e.target.value)} placeholder={m.SJ_DISMISS_REASON_HINT} />
						</label>
						<Button size="sm" color="secondary" className="self-start" isDisabled={busy || !reason.trim()} onPress={() => act({ action: "dismiss", reason })}>
							{m.SJ_DISMISS}
						</Button>
					</div>
				) : null}
				{view.canManage ? (
					<div className="flex flex-wrap items-end gap-2">
						<label className={LABEL}>
							{m.SJ_ASSIGN_TO}
							<select className={FIELD} value={assignee} onChange={(e) => setAssignee(e.target.value)} disabled={busy || !view.members.length}>
								<option value="">{m.SJ_UNASSIGNED}</option>
								{view.members.map((p) => (
									<option key={p.userId} value={p.userId}>
										{p.name}
									</option>
								))}
							</select>
						</label>
						<Button size="sm" color="secondary" isDisabled={busy || assignee === (rec.assignee?.userId ?? "")} onPress={() => act(assignee ? { action: "assign", userId: assignee } : { action: "unassign" })}>
							{m.SJ_ASSIGN}
						</Button>
					</div>
				) : !view.canComment ? (
					<p className="text-xs text-tertiary">{m.SJ_READ_ONLY}</p>
				) : null}
				{error ? <Note tone="error">{error}</Note> : null}
				<Comments rec={rec} canComment={view.canComment} />
			</div>
		</div>
	);
}
