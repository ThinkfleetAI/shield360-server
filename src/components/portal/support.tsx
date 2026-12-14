"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { portalApi, usePortalData } from "@/components/portal/api";
import { PORTAL_SELECT, PortalEmpty, PortalFailed, PortalField, PortalLoading, PortalPanel } from "@/components/portal/states";
import {
	MAX_MESSAGE_BODY,
	MAX_SUBJECT,
	TICKET_CATEGORIES,
	TICKET_PRIORITIES,
	type PortalDeploymentView,
	type TicketThread,
	type TicketView,
} from "@/lib/portal/types";

// SHIELD: customer portal — Support: the customer's tickets, a new-ticket
// form, and a ticket's thread with replies, close and reopen. Staff internal
// notes never reach this page: the API does not return them.

const when = (iso: string) => iso.slice(0, 16).replace("T", " ");

function NewTicketForm({ onCreated, onCancel }: { onCreated: (ticket: TicketView) => void; onCancel: () => void }) {
	const m = getMessage();
	const [deployments] = usePortalData<PortalDeploymentView[]>("/api/portal/deployments");
	const [subject, setSubject] = useState("");
	const [category, setCategory] = useState<string>("question");
	const [priority, setPriority] = useState<string>("normal");
	const [deploymentId, setDeploymentId] = useState("");
	const [body, setBody] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			onCreated(await portalApi<TicketView>("/api/portal/tickets", { method: "POST", json: { subject, category, priority, body, deploymentId: deploymentId || null } }));
		} catch (err) {
			setError(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
			setBusy(false);
		}
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-4" noValidate>
			<PortalField label={m.PORTAL_TICKET_SUBJECT} htmlFor="portal-ticket-subject">
				<Input id="portal-ticket-subject" maxLength={MAX_SUBJECT} value={subject} onChange={(e) => setSubject(e.target.value)} />
			</PortalField>
			<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
				<PortalField label={m.PORTAL_TICKET_CATEGORY} htmlFor="portal-ticket-category">
					<select id="portal-ticket-category" className={PORTAL_SELECT} value={category} onChange={(e) => setCategory(e.target.value)}>
						{TICKET_CATEGORIES.map((value) => (
							<option key={value} value={value}>
								{m.PORTAL_TICKET_CATEGORY_NAME(value)}
							</option>
						))}
					</select>
				</PortalField>
				<PortalField label={m.PORTAL_TICKET_PRIORITY} htmlFor="portal-ticket-priority">
					<select id="portal-ticket-priority" className={PORTAL_SELECT} value={priority} onChange={(e) => setPriority(e.target.value)}>
						{TICKET_PRIORITIES.map((value) => (
							<option key={value} value={value}>
								{m.PORTAL_TICKET_PRIORITY_NAME(value)}
							</option>
						))}
					</select>
				</PortalField>
				<PortalField label={m.PORTAL_TICKET_DEPLOYMENT} htmlFor="portal-ticket-deployment">
					<select id="portal-ticket-deployment" className={PORTAL_SELECT} value={deploymentId} onChange={(e) => setDeploymentId(e.target.value)}>
						<option value="">{m.PORTAL_TICKET_NO_DEPLOYMENT}</option>
						{deployments.state === "ready"
							? deployments.data.filter((d) => !d.archivedAt).map((d) => (
									<option key={d.id} value={d.id}>
										{d.name}
									</option>
								))
							: null}
					</select>
				</PortalField>
			</div>
			<PortalField label={m.PORTAL_TICKET_BODY} htmlFor="portal-ticket-body" help={m.PORTAL_TICKET_BODY_HELP}>
				<Textarea id="portal-ticket-body" rows={8} maxLength={MAX_MESSAGE_BODY} value={body} onChange={(e) => setBody(e.target.value)} />
			</PortalField>
			{error ? <PortalFailed message={error} /> : null}
			<div className="flex gap-2">
				<Button type="submit" disabled={busy || !subject.trim() || !body.trim()}>
					{busy ? m.PORTAL_WORKING : m.PORTAL_TICKET_SUBMIT}
				</Button>
				<Button type="button" variant="outline" onClick={onCancel}>
					{m.PORTAL_CANCEL}
				</Button>
			</div>
		</form>
	);
}

export function StatusBadge({ status }: { status: TicketView["status"] }) {
	const m = getMessage();
	const done = status === "resolved" || status === "closed";
	return (
		<span
			className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${
				done
					? "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700"
					: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900"
			}`}
		>
			{m.PORTAL_TICKET_STATUS(status)}
		</span>
	);
}

export function PortalSupportList() {
	const m = getMessage();
	const [load, reload] = usePortalData<TicketView[]>("/api/portal/tickets");
	const [creating, setCreating] = useState(false);
	return (
		<>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h1 className="text-2xl font-semibold text-stone-900 dark:text-stone-100">{m.PORTAL_NAV_SUPPORT}</h1>
					<p className="mt-1 text-sm text-stone-600 dark:text-stone-400">{m.PORTAL_SUPPORT_DESCRIPTION}</p>
				</div>
				{creating ? null : (
					<Button onClick={() => setCreating(true)}>
						<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
						{m.PORTAL_TICKET_NEW}
					</Button>
				)}
			</div>
			{creating ? (
				<PortalPanel title={m.PORTAL_TICKET_NEW}>
					<NewTicketForm
						onCancel={() => setCreating(false)}
						onCreated={(ticket) => {
							toast.success(m.PORTAL_TICKET_CREATED(ticket.number));
							window.location.assign(`/support/${encodeURIComponent(ticket.id)}`);
						}}
					/>
				</PortalPanel>
			) : null}
			<PortalPanel title={m.PORTAL_TICKETS_TITLE}>
				{load.state === "loading" ? (
					<PortalLoading />
				) : load.state === "error" ? (
					<PortalFailed message={load.message} onRetry={reload} />
				) : !load.data.length ? (
					<PortalEmpty>{m.PORTAL_TICKETS_EMPTY}</PortalEmpty>
				) : (
					<ul className="divide-y divide-stone-100 dark:divide-stone-800">
						{load.data.map((ticket) => (
							<li key={ticket.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
								<Link href={`/support/${encodeURIComponent(ticket.id)}`} className="min-w-0 flex-1 hover:underline">
									<span className="text-sm font-medium text-stone-900 dark:text-stone-100">
										#{ticket.number} {ticket.subject}
									</span>
									<span className="block text-xs text-stone-500 dark:text-stone-400">
										{m.PORTAL_TICKET_CATEGORY_NAME(ticket.category)} · {m.PORTAL_TICKET_PRIORITY_NAME(ticket.priority)} · {when(ticket.updatedAt)}
									</span>
								</Link>
								<StatusBadge status={ticket.status} />
							</li>
						))}
					</ul>
				)}
			</PortalPanel>
		</>
	);
}

export function PortalTicketThread({ ticketId }: { ticketId: string }) {
	const m = getMessage();
	const url = `/api/portal/tickets/${encodeURIComponent(ticketId)}`;
	const [load, reload, setData] = usePortalData<TicketThread>(url);
	const [reply, setReply] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	if (load.state === "loading") return <PortalLoading />;
	if (load.state === "error") return <PortalFailed message={load.message} onRetry={reload} />;
	const ticket = load.data;
	const done = ticket.status === "resolved" || ticket.status === "closed";

	const send = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			setData(await portalApi<TicketThread>(`${url}/messages`, { method: "POST", json: { body: reply } }));
			setReply("");
		} catch (err) {
			setError(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};
	const setOpen = async (open: boolean) => {
		try {
			setData(await portalApi<TicketThread>(url, { method: "PATCH", json: { open } }));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
		}
	};

	return (
		<>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<Link href="/support" className="text-sm text-stone-600 hover:underline dark:text-stone-400">
						{m.PORTAL_BACK_TO_TICKETS}
					</Link>
					<h1 className="mt-1 text-2xl font-semibold text-stone-900 dark:text-stone-100">
						#{ticket.number} {ticket.subject}
					</h1>
					<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
						{m.PORTAL_TICKET_CATEGORY_NAME(ticket.category)} · {m.PORTAL_TICKET_PRIORITY_NAME(ticket.priority)}
						{ticket.deploymentName ? ` · ${ticket.deploymentName}` : ""}
					</p>
				</div>
				<div className="flex items-center gap-2">
					<StatusBadge status={ticket.status} />
					<Button size="sm" variant="outline" onClick={() => setOpen(done)}>
						{done ? m.PORTAL_TICKET_REOPEN : m.PORTAL_TICKET_CLOSE}
					</Button>
				</div>
			</div>
			<ol className="flex flex-col gap-3">
				{ticket.messages.map((message) => (
					<li
						key={message.id}
						className={`rounded-lg border p-4 ${
							message.authorType === "staff"
								? "border-orange-200 bg-orange-50 dark:border-orange-900/60 dark:bg-orange-950/20"
								: "border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900"
						}`}
					>
						<div className="mb-2 text-xs text-stone-500 dark:text-stone-400">
							{message.authorName || m.PORTAL_SUPPORT_UNKNOWN_AUTHOR} · {when(message.createdAt)}
						</div>
						<p className="whitespace-pre-wrap text-sm text-stone-900 dark:text-stone-100">{message.body}</p>
					</li>
				))}
			</ol>
			<PortalPanel title={m.PORTAL_TICKET_REPLY}>
				<form onSubmit={send} className="flex flex-col gap-3" noValidate>
					<Textarea aria-label={m.PORTAL_TICKET_REPLY} rows={5} maxLength={MAX_MESSAGE_BODY} value={reply} onChange={(e) => setReply(e.target.value)} />
					{error ? <PortalFailed message={error} /> : null}
					<div>
						<Button type="submit" disabled={busy || !reply.trim()}>
							{busy ? m.PORTAL_WORKING : m.PORTAL_TICKET_SEND}
						</Button>
					</div>
				</form>
			</PortalPanel>
		</>
	);
}
