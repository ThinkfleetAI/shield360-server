"use client";

/**
 * SHIELD: NAIC AIS Program — the Governance tab: the bodies that oversee AI
 * (with the management reviews they held), the accountable roles and the
 * subject-matter experts regulators may contact.
 */

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { reviewHref } from "@/lib/platform/governance/management-system/types";
import {
	BOARD_REPORTING,
	COMMITTEE_KINDS,
	MEMBER_ROLES,
	type CommitteeMember,
	type CommitteeView,
	type DocumentView,
	type PersonKind,
	type PersonView,
} from "@/lib/platform/governance/ais-program/types";
import { BASE, Empty, Field, FormError, LINK, MUTED, Pick, TABLE, TD, TH, call, labelled, splitLines } from "./parts";

export type ReviewOption = { id: string; title: string; meetingDate: string; status: string; committeeId: string | null; environment: string };

const membersText = (members: CommitteeMember[]) => members.map((x) => [x.name, x.title, x.role].join(" | ")).join("\n");
const membersOf = (text: string): CommitteeMember[] =>
	splitLines(text).map(([name = "", title = "", role = "member"]) => ({ name, title, role: ((MEMBER_ROLES as readonly string[]).includes(role.toLowerCase()) ? role.toLowerCase() : "member") as CommitteeMember["role"] }));

type CommitteeForm = { name: string; kind: string; charter: string; charterDocumentId: string | null; members: string; meetingCadence: string; boardReporting: string; lastBoardReportOn: string };

const committeeForm = (c?: CommitteeView): CommitteeForm => ({
	name: c?.name ?? "",
	kind: c?.kind ?? "management_committee",
	charter: c?.charter ?? "",
	charterDocumentId: c?.charterDocumentId ?? null,
	members: membersText(c?.members ?? []),
	meetingCadence: c?.meetingCadence ?? "",
	boardReporting: c?.boardReporting ?? "quarterly",
	lastBoardReportOn: c?.lastBoardReportOn ?? "",
});

function CommitteeEditor({ committee, documents, onDone, onCancel }: { committee?: CommitteeView; documents: DocumentView[]; onDone: () => void; onCancel: () => void }) {
	const m = getMessage();
	const L = m.AIS_COMMITTEE_LABELS;
	const [form, setForm] = useState(committeeForm(committee));
	const [err, setErr] = useState("");
	const [busy, setBusy] = useState(false);
	const set = <K extends keyof CommitteeForm>(key: K, value: CommitteeForm[K]) => setForm((f) => ({ ...f, [key]: value }));
	const submit = async () => {
		setBusy(true);
		setErr("");
		const body = { ...form, members: membersOf(form.members), lastBoardReportOn: form.lastBoardReportOn || null };
		const result = committee ? await call("PATCH", `${BASE}/committees/${committee.id}`, body) : await call("POST", `${BASE}/committees`, body);
		setBusy(false);
		if (!result.ok) return setErr(result.err);
		toast.success(m.AIS_SAVED, { id: "ais-committee" });
		onDone();
	};
	return (
		<div className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-700" data-testid="ais-committee-form">
			<div className="grid gap-3 md:grid-cols-2">
				<Field id="ais-c-name" label={L.name}>
					<Input id="ais-c-name" className="h-8 text-sm" value={form.name} onChange={(e) => set("name", e.target.value)} disabled={busy} />
				</Field>
				<Field id="ais-c-kind" label={L.kind}>
					<Pick id="ais-c-kind" label={L.kind} value={form.kind} options={labelled(m.AIS_COMMITTEE_KIND_LABELS, COMMITTEE_KINDS)} onChange={(v) => set("kind", v ?? "other")} disabled={busy} />
				</Field>
				<Field id="ais-c-cadence" label={L.meetingCadence} hint={m.AIS_COMMITTEE_CADENCE_HINT}>
					<Input id="ais-c-cadence" className="h-8 text-sm" value={form.meetingCadence} onChange={(e) => set("meetingCadence", e.target.value)} disabled={busy} />
				</Field>
				<Field id="ais-c-reporting" label={L.boardReporting}>
					<Pick id="ais-c-reporting" label={L.boardReporting} value={form.boardReporting} options={labelled(m.AIS_BOARD_REPORTING_LABELS, BOARD_REPORTING)} onChange={(v) => set("boardReporting", v ?? "none")} disabled={busy} />
				</Field>
				<Field id="ais-c-last" label={L.lastBoardReportOn}>
					<Input id="ais-c-last" type="date" className="h-8 text-sm" value={form.lastBoardReportOn} onChange={(e) => set("lastBoardReportOn", e.target.value)} disabled={busy} />
				</Field>
				<Field id="ais-c-doc" label={L.charterDocumentId}>
					<Pick id="ais-c-doc" label={L.charterDocumentId} value={form.charterDocumentId} allowNone options={documents.map((d) => ({ value: d.id, label: `${d.title} ${d.version}` }))} onChange={(v) => set("charterDocumentId", v)} disabled={busy} />
				</Field>
				<Field id="ais-c-charter" label={L.charter} wide>
					<Textarea id="ais-c-charter" rows={3} className="text-sm" value={form.charter} onChange={(e) => set("charter", e.target.value)} disabled={busy} />
				</Field>
				<Field id="ais-c-members" label={L.members} hint={m.AIS_COMMITTEE_MEMBERS_HINT} wide>
					<Textarea id="ais-c-members" rows={4} className="font-mono text-xs" value={form.members} onChange={(e) => set("members", e.target.value)} disabled={busy} />
				</Field>
			</div>
			<FormError message={err} />
			<div className="flex gap-2">
				<Button size="sm" onClick={submit} disabled={busy || !form.name.trim()}>
					{m.AIS_SAVE}
				</Button>
				<Button size="sm" variant="outline" onClick={onCancel} disabled={busy}>
					{m.AIS_CANCEL}
				</Button>
			</div>
		</div>
	);
}

function ReviewLinks({ committee, reviews, canLink, onChanged }: { committee: CommitteeView; reviews: ReviewOption[]; canLink: boolean; onChanged: () => void }) {
	const m = getMessage();
	const [choice, setChoice] = useState<string | null>(null);
	const link = async (reviewId: string, linked: boolean) => {
		const result = await call("POST", `${BASE}/committees/${committee.id}/reviews`, { reviewId, linked });
		if (!result.ok) return toast.error(result.err, { id: "ais-review-link" });
		setChoice(null);
		onChanged();
	};
	const available = reviews.filter((r) => r.committeeId !== committee.id);
	return (
		<div className="flex flex-col gap-1">
			<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.AIS_COMMITTEE_LABELS.reviews}</span>
			{committee.reviews.length ? (
				<ul className="flex flex-col gap-0.5 text-xs">
					{committee.reviews.map((r) => (
						<li key={r.id} className="flex items-center gap-2">
							<Link href={reviewHref(r.id)} className={LINK}>
								{r.meetingDate} · {r.title}
							</Link>
							{canLink ? (
								<button type="button" className="text-stone-500 hover:underline" onClick={() => link(r.id, false)}>
									{m.AIS_COMMITTEE_UNLINK}
								</button>
							) : null}
						</li>
					))}
				</ul>
			) : (
				<span className={MUTED}>{m.AIS_COMMITTEE_NO_REVIEWS}</span>
			)}
			{canLink && available.length ? (
				<div className="flex items-center gap-2">
					<Pick
						id={`ais-link-${committee.id}`}
						label={m.AIS_COMMITTEE_LINK_REVIEW}
						value={choice}
						allowNone
						className="h-8 w-[280px] text-xs"
						options={available.map((r) => ({ value: r.id, label: `${r.meetingDate} · ${r.title}${r.environment ? ` (${r.environment})` : ""}` }))}
						onChange={setChoice}
					/>
					<Button size="sm" variant="outline" disabled={!choice} onClick={() => choice && link(choice, true)}>
						{m.AIS_COMMITTEE_LINK_REVIEW}
					</Button>
				</div>
			) : null}
		</div>
	);
}

export function CommitteesPanel({
	committees,
	documents,
	reviews,
	canManage,
	canLinkReviews,
	onChanged,
}: {
	committees: CommitteeView[];
	documents: DocumentView[];
	reviews: ReviewOption[];
	canManage: boolean;
	canLinkReviews: boolean;
	onChanged: () => void;
}) {
	const m = getMessage();
	const L = m.AIS_COMMITTEE_LABELS;
	const [editing, setEditing] = useState<string | "new" | null>(null);
	const done = () => {
		setEditing(null);
		onChanged();
	};
	const remove = async (c: CommitteeView) => {
		if (!window.confirm(m.AIS_CONFIRM_DELETE)) return;
		const result = await call("DELETE", `${BASE}/committees/${c.id}`);
		if (!result.ok) return toast.error(result.err, { id: "ais-committee-delete" });
		onChanged();
	};
	return (
		<Panel
			title={m.AIS_COMMITTEES_TITLE}
			actions={
				canManage && !editing ? (
					<Button size="sm" variant="outline" onClick={() => setEditing("new")}>
						{m.AIS_COMMITTEE_ADD}
					</Button>
				) : null
			}
		>
			<div className="flex flex-col gap-3" data-testid="ais-committees">
				<p className={MUTED}>{m.AIS_COMMITTEES_HINT}</p>
				{editing === "new" ? <CommitteeEditor documents={documents} onDone={done} onCancel={() => setEditing(null)} /> : null}
				{committees.length ? null : <Empty />}
				{committees.map((c) =>
					editing === c.id ? (
						<CommitteeEditor key={c.id} committee={c} documents={documents} onDone={done} onCancel={() => setEditing(null)} />
					) : (
						<div key={c.id} className="flex flex-col gap-2 border-t border-stone-100 pt-3 first:border-0 first:pt-0 dark:border-stone-800" data-testid="ais-committee">
							<div className="flex flex-wrap items-baseline justify-between gap-2">
								<span className="text-sm font-medium text-stone-900 dark:text-stone-100">
									{c.name} <span className={MUTED}>· {m.AIS_COMMITTEE_KIND_LABELS[c.kind] ?? c.kind}</span>
								</span>
								{canManage ? (
									<span className="flex gap-2 text-xs">
										<button type="button" className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => setEditing(c.id)}>
											{m.AIS_EDIT}
										</button>
										<button type="button" className="text-red-700 hover:underline dark:text-red-400" onClick={() => remove(c)}>
											{m.AIS_DELETE}
										</button>
									</span>
								) : null}
							</div>
							<dl className="grid gap-x-4 gap-y-1 text-xs md:grid-cols-[max-content_1fr]">
								{c.meetingCadence ? (
									<>
										<dt className="text-stone-500 dark:text-stone-400">{L.meetingCadence}</dt>
										<dd className="text-stone-800 dark:text-stone-200">{c.meetingCadence}</dd>
									</>
								) : null}
								<dt className="text-stone-500 dark:text-stone-400">{L.boardReporting}</dt>
								<dd className="text-stone-800 dark:text-stone-200">
									{m.AIS_BOARD_REPORTING_LABELS[c.boardReporting]}
									{c.lastBoardReportOn ? ` · ${L.lastBoardReportOn}: ${c.lastBoardReportOn}` : ""}
									{c.nextBoardReportDue ? ` · ${L.nextBoardReport}: ${c.nextBoardReportDue}` : ""}
								</dd>
								{c.members.length ? (
									<>
										<dt className="text-stone-500 dark:text-stone-400">{L.members}</dt>
										<dd className="text-stone-800 dark:text-stone-200">
											{c.members.map((x) => `${x.name}${x.title ? `, ${x.title}` : ""} (${m.AIS_MEMBER_ROLE_LABELS[x.role] ?? x.role})`).join("; ")}
										</dd>
									</>
								) : null}
								{c.charter ? (
									<>
										<dt className="text-stone-500 dark:text-stone-400">{L.charter}</dt>
										<dd className="whitespace-pre-wrap text-stone-800 dark:text-stone-200">{c.charter}</dd>
									</>
								) : null}
							</dl>
							<ReviewLinks committee={c} reviews={reviews} canLink={canLinkReviews} onChanged={onChanged} />
						</div>
					)
				)}
			</div>
		</Panel>
	);
}

type PersonForm = { name: string; title: string; area: string; contact: string; committeeId: string | null };

function PersonEditor({ kind, person, committees, onDone, onCancel }: { kind: PersonKind; person?: PersonView; committees: CommitteeView[]; onDone: () => void; onCancel: () => void }) {
	const m = getMessage();
	const L = m.AIS_PERSON_LABELS;
	const [form, setForm] = useState<PersonForm>({ name: person?.name ?? "", title: person?.title ?? "", area: person?.area ?? "", contact: person?.contact ?? "", committeeId: person?.committeeId ?? null });
	const [err, setErr] = useState("");
	const [busy, setBusy] = useState(false);
	const submit = async () => {
		setBusy(true);
		setErr("");
		const result = person ? await call("PATCH", `${BASE}/people/${person.id}`, form) : await call("POST", `${BASE}/people`, { ...form, kind });
		setBusy(false);
		if (!result.ok) return setErr(result.err);
		toast.success(m.AIS_SAVED, { id: "ais-person" });
		onDone();
	};
	const field = (key: "name" | "title" | "area" | "contact", hint?: string) => (
		<Field id={`ais-p-${key}`} label={L[key]} hint={hint}>
			<Input id={`ais-p-${key}`} className="h-8 text-sm" value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} disabled={busy} />
		</Field>
	);
	return (
		<div className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-700" data-testid="ais-person-form">
			<div className="grid gap-3 md:grid-cols-2">
				{field("name")}
				{field("title")}
				{field("area", m.AIS_PERSON_AREA_HINT)}
				{field("contact")}
				<Field id="ais-p-committee" label={L.committeeId}>
					<Pick id="ais-p-committee" label={L.committeeId} value={form.committeeId} allowNone options={committees.map((c) => ({ value: c.id, label: c.name }))} onChange={(v) => setForm((f) => ({ ...f, committeeId: v }))} disabled={busy} />
				</Field>
			</div>
			<FormError message={err} />
			<div className="flex gap-2">
				<Button size="sm" onClick={submit} disabled={busy || !form.name.trim()}>
					{m.AIS_SAVE}
				</Button>
				<Button size="sm" variant="outline" onClick={onCancel} disabled={busy}>
					{m.AIS_CANCEL}
				</Button>
			</div>
		</div>
	);
}

export function PeoplePanel({ kind, people, committees, canManage, onChanged }: { kind: PersonKind; people: PersonView[]; committees: CommitteeView[]; canManage: boolean; onChanged: () => void }) {
	const m = getMessage();
	const L = m.AIS_PERSON_LABELS;
	const [editing, setEditing] = useState<string | "new" | null>(null);
	const done = () => {
		setEditing(null);
		onChanged();
	};
	const remove = async (p: PersonView) => {
		if (!window.confirm(m.AIS_CONFIRM_DELETE)) return;
		const result = await call("DELETE", `${BASE}/people/${p.id}`);
		if (!result.ok) return toast.error(result.err, { id: "ais-person-delete" });
		onChanged();
	};
	const committeeName = (id: string | null) => (id ? committees.find((c) => c.id === id)?.name ?? "" : "");
	return (
		<Panel
			title={kind === "sme" ? m.AIS_PEOPLE_SMES_TITLE : m.AIS_PEOPLE_ROLES_TITLE}
			actions={
				canManage && !editing ? (
					<Button size="sm" variant="outline" onClick={() => setEditing("new")}>
						{kind === "sme" ? m.AIS_PERSON_ADD_SME : m.AIS_PERSON_ADD_ROLE}
					</Button>
				) : null
			}
		>
			<div className="flex flex-col gap-3" data-testid={`ais-people-${kind}`}>
				<p className={MUTED}>{kind === "sme" ? m.AIS_PEOPLE_SMES_HINT : m.AIS_PEOPLE_ROLES_HINT}</p>
				{editing === "new" ? <PersonEditor kind={kind} committees={committees} onDone={done} onCancel={() => setEditing(null)} /> : null}
				{people.length ? (
					<div className="overflow-x-auto">
						<table className={TABLE}>
							<thead>
								<tr>
									<th className={TH}>{L.name}</th>
									<th className={TH}>{L.title}</th>
									<th className={TH}>{L.area}</th>
									<th className={TH}>{L.contact}</th>
									<th className={TH}>{L.committeeId}</th>
									{canManage ? <th className={TH} /> : null}
								</tr>
							</thead>
							<tbody>
								{people.map((p) =>
									editing === p.id ? (
										<tr key={p.id}>
											<td className={TD} colSpan={6}>
												<PersonEditor kind={kind} person={p} committees={committees} onDone={done} onCancel={() => setEditing(null)} />
											</td>
										</tr>
									) : (
										<tr key={p.id}>
											<td className={TD}>{p.name}</td>
											<td className={TD}>{p.title}</td>
											<td className={TD}>{p.area}</td>
											<td className={TD}>{p.contact}</td>
											<td className={TD}>{committeeName(p.committeeId)}</td>
											{canManage ? (
												<td className={TD}>
													<span className="flex gap-2 text-xs">
														<button type="button" className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => setEditing(p.id)}>
															{m.AIS_EDIT}
														</button>
														<button type="button" className="text-red-700 hover:underline dark:text-red-400" onClick={() => remove(p)}>
															{m.AIS_DELETE}
														</button>
													</span>
												</td>
											) : null}
										</tr>
									)
								)}
							</tbody>
						</table>
					</div>
				) : (
					<Empty />
				)}
			</div>
		</Panel>
	);
}
