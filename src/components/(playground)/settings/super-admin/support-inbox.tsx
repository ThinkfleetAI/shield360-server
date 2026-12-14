"use client";

/**
 * SHIELD: customer portal — Settings → Super admin → Support inbox, in the
 * hosted SaaS. Every customer's tickets with filters; a ticket's whole thread
 * (internal notes included, marked); reply, add an internal note, assign, and
 * change status and priority. Presentation only: the routes check the
 * platform administrator themselves (/api/admin/portal/tickets/**).
 */

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Empty, Failed, Field, Forbidden, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { issuerApi, IssuerApiError } from "@/components/(playground)/settings/super-admin/license-issuer";
import getMessage from "@/constants/messages";
import { MAX_MESSAGE_BODY, TICKET_PRIORITIES, TICKET_STATUSES, type TicketThread, type TicketView } from "@/lib/portal/types";

type Inbox = { tickets: TicketView[]; staff: { id: string; label: string }[]; customers: { id: string; name: string }[] };
type Load<T> = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: T };

const when = (iso: string) => iso.slice(0, 16).replace("T", " ");
const errorOf = (error: unknown) => (error instanceof Error ? error.message : getMessage().PORTAL_LOAD_FAILED);

function useLoad<T>(url: string | null): [Load<T>, () => void, (data: T) => void] {
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });
	const reload = useCallback(() => {
		if (!url) return;
		// A refresh keeps what is shown (and the open ticket) until the answer arrives.
		setLoad((previous) => (previous.state === "ready" ? previous : { state: "loading" }));
		issuerApi<T>(url)
			.then((data) => setLoad({ state: "ready", data }))
			.catch((error: unknown) =>
				setLoad(error instanceof IssuerApiError && error.status === 403 ? { state: "forbidden", message: errorOf(error) } : { state: "error", message: errorOf(error) })
			);
	}, [url]);
	useEffect(() => {
		reload();
	}, [reload]);
	return [load, reload, useCallback((data: T) => setLoad({ state: "ready", data }), [])];
}

function TicketPanel({ id, staff, onChanged }: { id: string; staff: Inbox["staff"]; onChanged: () => void }) {
	const m = getMessage();
	const url = `/api/admin/portal/tickets/${encodeURIComponent(id)}`;
	const [load, reload, setData] = useLoad<TicketThread>(url);
	const [body, setBody] = useState("");
	const [internal, setInternal] = useState(false);
	const [busy, setBusy] = useState(false);
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const ticket = load.data;

	const patch = async (change: Record<string, unknown>) => {
		try {
			setData(await issuerApi<TicketThread>(url, { method: "PATCH", body: JSON.stringify(change) }));
			onChanged();
		} catch (error) {
			toast.error(errorOf(error));
		}
	};
	const send = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		try {
			setData(await issuerApi<TicketThread>(`${url}/messages`, { method: "POST", body: JSON.stringify({ body, internal }) }));
			setBody("");
			setInternal(false);
			onChanged();
		} catch (error) {
			toast.error(errorOf(error));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col gap-4">
			<div>
				<h2 className="text-lg font-semibold text-stone-900 dark:text-stone-100">
					#{ticket.number} {ticket.subject}
				</h2>
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{ticket.customerName} · {m.PORTAL_TICKET_CATEGORY_NAME(ticket.category)}
					{ticket.deploymentName ? ` · ${ticket.deploymentName}` : ""} · {ticket.createdBy || m.PORTAL_SUPPORT_UNKNOWN_AUTHOR}
				</p>
			</div>
			<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
				<Field label={m.PORTAL_ADMIN_STATUS}>
					<select className={SELECT_CLASSES} aria-label={m.PORTAL_ADMIN_STATUS} value={ticket.status} onChange={(e) => patch({ status: e.target.value })}>
						{TICKET_STATUSES.map((value) => (
							<option key={value} value={value}>
								{m.PORTAL_TICKET_STATUS(value)}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.PORTAL_TICKET_PRIORITY}>
					<select className={SELECT_CLASSES} aria-label={m.PORTAL_TICKET_PRIORITY} value={ticket.priority} onChange={(e) => patch({ priority: e.target.value })}>
						{TICKET_PRIORITIES.map((value) => (
							<option key={value} value={value}>
								{m.PORTAL_TICKET_PRIORITY_NAME(value)}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.PORTAL_ADMIN_ASSIGNEE}>
					<select
						className={SELECT_CLASSES}
						aria-label={m.PORTAL_ADMIN_ASSIGNEE}
						value={ticket.assignedToUserId || ""}
						onChange={(e) => patch({ assignedToUserId: e.target.value || null })}
					>
						<option value="">{m.PORTAL_ADMIN_UNASSIGNED}</option>
						{staff.map((person) => (
							<option key={person.id} value={person.id}>
								{person.label}
							</option>
						))}
					</select>
				</Field>
			</div>
			<ol className="flex flex-col gap-3">
				{ticket.messages.map((message) => (
					<li
						key={message.id}
						className={`rounded-lg border p-3 ${
							message.internal
								? "border-amber-300 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30"
								: message.authorType === "staff"
									? "border-orange-200 bg-orange-50 dark:border-orange-900/60 dark:bg-orange-950/20"
									: "border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900"
						}`}
					>
						<div className="mb-1 text-xs text-stone-500 dark:text-stone-400">
							{message.authorName || m.PORTAL_SUPPORT_UNKNOWN_AUTHOR} · {when(message.createdAt)}
							{message.internal ? ` · ${m.PORTAL_ADMIN_INTERNAL_NOTE}` : ""}
						</div>
						<p className="whitespace-pre-wrap text-sm text-stone-900 dark:text-stone-100">{message.body}</p>
					</li>
				))}
			</ol>
			<form onSubmit={send} className="flex flex-col gap-2" noValidate>
				<Textarea rows={5} maxLength={MAX_MESSAGE_BODY} value={body} onChange={(e) => setBody(e.target.value)} aria-label={m.PORTAL_TICKET_REPLY} />
				<label className="flex items-center gap-2 text-sm">
					<input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />
					{m.PORTAL_ADMIN_INTERNAL_TOGGLE}
				</label>
				<div>
					<Button type="submit" disabled={busy || !body.trim()}>
						{internal ? m.PORTAL_ADMIN_ADD_NOTE : m.PORTAL_TICKET_SEND}
					</Button>
				</div>
			</form>
		</div>
	);
}

export default function SupportInbox({ initialTicket }: { initialTicket?: string | null }) {
	const m = getMessage();
	const [status, setStatus] = useState("active");
	const [priority, setPriority] = useState("");
	const [customerId, setCustomerId] = useState("");
	const query = new URLSearchParams({ ...(status ? { status } : {}), ...(priority ? { priority } : {}), ...(customerId ? { customerId } : {}) }).toString();
	const [load, reload] = useLoad<Inbox>(`/api/admin/portal/tickets${query ? `?${query}` : ""}`);
	const [selected, setSelected] = useState<string | null>(initialTicket || null);

	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
				<Field label={m.PORTAL_ADMIN_STATUS}>
					<select className={SELECT_CLASSES} aria-label={m.PORTAL_ADMIN_STATUS} value={status} onChange={(e) => setStatus(e.target.value)}>
						<option value="active">{m.PORTAL_ADMIN_FILTER_ACTIVE}</option>
						<option value="">{m.PORTAL_ADMIN_FILTER_ALL}</option>
						{TICKET_STATUSES.map((value) => (
							<option key={value} value={value}>
								{m.PORTAL_TICKET_STATUS(value)}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.PORTAL_TICKET_PRIORITY}>
					<select className={SELECT_CLASSES} aria-label={m.PORTAL_TICKET_PRIORITY} value={priority} onChange={(e) => setPriority(e.target.value)}>
						<option value="">{m.PORTAL_ADMIN_FILTER_ALL}</option>
						{TICKET_PRIORITIES.map((value) => (
							<option key={value} value={value}>
								{m.PORTAL_TICKET_PRIORITY_NAME(value)}
							</option>
						))}
					</select>
				</Field>
				<Field label={m.PORTAL_ADMIN_CUSTOMER}>
					<select className={SELECT_CLASSES} aria-label={m.PORTAL_ADMIN_CUSTOMER} value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
						<option value="">{m.PORTAL_ADMIN_FILTER_ALL}</option>
						{load.state === "ready"
							? load.data.customers.map((customer) => (
									<option key={customer.id} value={customer.id}>
										{customer.name}
									</option>
								))
							: null}
					</select>
				</Field>
			</div>
			{load.state === "loading" ? (
				<Loading />
			) : load.state === "error" ? (
				<Failed message={load.message} onRetry={reload} />
			) : (
				<div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
					{!load.data.tickets.length ? (
						<Empty>{m.PORTAL_ADMIN_TICKETS_EMPTY}</Empty>
					) : (
						<ul className="divide-y divide-stone-100 rounded-lg border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
							{load.data.tickets.map((ticket) => (
								<li key={ticket.id}>
									<button
										type="button"
										onClick={() => setSelected(ticket.id)}
										className={`w-full px-3 py-2 text-left hover:bg-stone-50 dark:hover:bg-stone-900 ${selected === ticket.id ? "bg-stone-50 dark:bg-stone-900" : ""}`}
									>
										<span className="block text-sm font-medium text-stone-900 dark:text-stone-100">
											#{ticket.number} {ticket.subject}
										</span>
										<span className="block text-xs text-stone-500 dark:text-stone-400">
											{ticket.customerName} · {m.PORTAL_TICKET_STATUS(ticket.status)} · {m.PORTAL_TICKET_PRIORITY_NAME(ticket.priority)} · {when(ticket.updatedAt)}
										</span>
									</button>
								</li>
							))}
						</ul>
					)}
					<div>
						{selected ? (
							<TicketPanel key={selected} id={selected} staff={load.data.staff} onChanged={reload} />
						) : (
							<Empty>{m.PORTAL_ADMIN_PICK_TICKET}</Empty>
						)}
					</div>
				</div>
			)}
		</div>
	);
}
