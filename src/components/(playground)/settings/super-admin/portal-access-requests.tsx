"use client";

/**
 * SHIELD: customer portal — Settings → Super admin → Portal customers →
 * Access requests. People who asked for access on the portal's sign-in page.
 * Approving creates a customer (pre-filled from the request) or picks an
 * existing one, and invites the requester through the normal invitation;
 * declining just closes it. Presentation only: the routes check the platform
 * administrator themselves (/api/admin/portal/access-requests/**).
 */

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Empty, Failed, Field, Forbidden, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { issuerApi, IssuerApiError } from "@/components/(playground)/settings/super-admin/license-issuer";
import getMessage from "@/constants/messages";
import { PORTAL_ROLES, type PortalAccessRequestView, type PortalCustomerSummary } from "@/lib/portal/types";
import { cn } from "@/lib/utils";

type Load<T> = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: T };

const errorOf = (error: unknown) => (error instanceof Error ? error.message : getMessage().PORTAL_LOAD_FAILED);

function useLoad<T>(url: string): [Load<T>, () => void] {
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });
	const reload = useCallback(() => {
		setLoad({ state: "loading" });
		issuerApi<T>(url)
			.then((data) => setLoad({ state: "ready", data }))
			.catch((error: unknown) => {
				const message = errorOf(error);
				setLoad(error instanceof IssuerApiError && error.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [url]);
	useEffect(() => {
		reload();
	}, [reload]);
	return [load, reload];
}

/** A customer id suggested from the company name: lowercase letters, digits and dashes. */
export function suggestSlug(company: string): string {
	return company
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 63)
		.replace(/-+$/, "");
}

function ApproveForm({ request, customers, onDone, onCancel }: { request: PortalAccessRequestView; customers: PortalCustomerSummary[]; onDone: () => void; onCancel: () => void }) {
	const m = getMessage();
	const [target, setTarget] = useState<"new" | "existing">("new");
	const [name, setName] = useState(request.company);
	const [slug, setSlug] = useState(suggestSlug(request.company));
	const [customerId, setCustomerId] = useState("");
	const [role, setRole] = useState<string>("owner");
	const [busy, setBusy] = useState(false);
	const [link, setLink] = useState<string | null>(null);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		try {
			const result = await issuerApi<{ emailed?: boolean; inviteLink?: string | null }>(`/api/admin/portal/access-requests/${encodeURIComponent(request.id)}`, {
				method: "POST",
				body: JSON.stringify({ action: "approve", role, ...(target === "existing" ? { customerId } : { newCustomer: { name, slug } }) }),
			});
			if (result.emailed) {
				toast.success(m.PORTAL_ADMIN_REQUEST_APPROVED);
				onDone();
			} else {
				setLink(result.inviteLink || null);
			}
		} catch (error) {
			toast.error(errorOf(error));
		} finally {
			setBusy(false);
		}
	};

	if (link) {
		return (
			<div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
				<p>{m.PORTAL_ADMIN_INVITE_LINK_HELP}</p>
				<Textarea readOnly rows={2} className="mt-2 font-mono text-xs" value={link} aria-label={m.PORTAL_ADMIN_INVITE_LINK} onFocus={(e) => e.currentTarget.select()} />
				<Button className="mt-2" size="sm" variant="outline" onClick={onDone}>
					{m.PORTAL_ADMIN_REQUEST_DONE}
				</Button>
			</div>
		);
	}

	const ready = target === "existing" ? Boolean(customerId) : Boolean(name.trim() && slug.trim());
	return (
		<form onSubmit={submit} className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-800" noValidate aria-label={m.PORTAL_ADMIN_REQUEST_APPROVE}>
			<p className="text-xs text-stone-600 dark:text-stone-400">{m.PORTAL_ADMIN_REQUEST_APPROVE_HELP}</p>
			<div className="flex flex-wrap gap-4 text-sm">
				<label className="flex items-center gap-2">
					<input type="radio" name={`target-${request.id}`} checked={target === "new"} onChange={() => setTarget("new")} />
					{m.PORTAL_ADMIN_REQUEST_TARGET_NEW}
				</label>
				<label className="flex items-center gap-2">
					<input type="radio" name={`target-${request.id}`} checked={target === "existing"} onChange={() => setTarget("existing")} />
					{m.PORTAL_ADMIN_REQUEST_TARGET_EXISTING}
				</label>
			</div>
			<div className="grid grid-cols-1 gap-3 md:grid-cols-3">
				{target === "new" ? (
					<>
						<Field label={m.PORTAL_ADMIN_CUSTOMER_NAME}>
							<Input value={name} onChange={(e) => setName(e.target.value)} aria-label={m.PORTAL_ADMIN_CUSTOMER_NAME} />
						</Field>
						<Field label={m.PORTAL_ADMIN_CUSTOMER_SLUG} help={m.PORTAL_ADMIN_CUSTOMER_SLUG_HELP}>
							<Input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} aria-label={m.PORTAL_ADMIN_CUSTOMER_SLUG} className="font-mono" />
						</Field>
					</>
				) : (
					<Field label={m.PORTAL_ADMIN_CUSTOMER}>
						{customers.length ? (
							<select className={SELECT_CLASSES} value={customerId} onChange={(e) => setCustomerId(e.target.value)} aria-label={m.PORTAL_ADMIN_CUSTOMER}>
								<option value="">{m.PORTAL_ADMIN_REQUEST_CHOOSE_CUSTOMER}</option>
								{customers.map((customer) => (
									<option key={customer.id} value={customer.id}>
										{customer.name} ({customer.slug})
									</option>
								))}
							</select>
						) : (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.PORTAL_ADMIN_REQUEST_NO_CUSTOMERS}</p>
						)}
					</Field>
				)}
				<Field label={m.PORTAL_TEAM_ROLE}>
					<select className={SELECT_CLASSES} value={role} onChange={(e) => setRole(e.target.value)} aria-label={m.PORTAL_TEAM_ROLE}>
						{PORTAL_ROLES.map((value) => (
							<option key={value} value={value}>
								{m.PORTAL_ROLE_NAME(value)}
							</option>
						))}
					</select>
				</Field>
			</div>
			<div className="flex gap-2">
				<Button type="submit" size="sm" disabled={busy || !ready}>
					{busy ? m.PORTAL_WORKING : m.PORTAL_ADMIN_REQUEST_APPROVE_SUBMIT}
				</Button>
				<Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
					{m.PORTAL_CANCEL}
				</Button>
			</div>
		</form>
	);
}

export default function PortalAccessRequests({ onChanged }: { onChanged?: () => void }) {
	const m = getMessage();
	const [filter, setFilter] = useState<"pending" | "all">("pending");
	const [load, reload] = useLoad<PortalAccessRequestView[]>(`/api/admin/portal/access-requests?status=${filter}`);
	const [customers, reloadCustomers] = useLoad<PortalCustomerSummary[]>("/api/admin/portal/customers");
	const [approving, setApproving] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);

	const done = () => {
		setApproving(null);
		reload();
		reloadCustomers();
		onChanged?.();
	};

	const decline = async (request: PortalAccessRequestView) => {
		if (!window.confirm(m.PORTAL_ADMIN_REQUEST_DECLINE_CONFIRM(request.name))) return;
		setBusy(request.id);
		try {
			await issuerApi(`/api/admin/portal/access-requests/${encodeURIComponent(request.id)}`, { method: "POST", body: JSON.stringify({ action: "decline" }) });
			toast.success(m.PORTAL_ADMIN_REQUEST_DECLINED);
			done();
		} catch (error) {
			toast.error(errorOf(error));
		} finally {
			setBusy(null);
		}
	};

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<p className="text-sm text-stone-600 dark:text-stone-400">{m.PORTAL_ADMIN_REQUESTS_DESCRIPTION}</p>
				<select className={cn(SELECT_CLASSES, "w-auto")} value={filter} onChange={(e) => setFilter(e.target.value === "all" ? "all" : "pending")} aria-label={m.PORTAL_ADMIN_STATUS}>
					<option value="pending">{m.PORTAL_ADMIN_REQUESTS_FILTER_PENDING}</option>
					<option value="all">{m.PORTAL_ADMIN_FILTER_ALL}</option>
				</select>
			</div>
			{load.state === "loading" ? (
				<Loading />
			) : load.state === "forbidden" ? (
				<Forbidden message={load.message} />
			) : load.state === "error" ? (
				<Failed message={load.message} onRetry={reload} />
			) : !load.data.length ? (
				<Empty>{m.PORTAL_ADMIN_REQUESTS_EMPTY}</Empty>
			) : (
				<ul className="flex flex-col divide-y divide-stone-100 rounded-lg border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
					{load.data.map((request) => (
						<li key={request.id} className="flex flex-col gap-2 p-3 text-sm">
							<div className="flex flex-wrap items-start justify-between gap-3">
								<div className="min-w-0">
									<div className="font-medium text-stone-900 dark:text-stone-100">
										{request.name} · <span className="font-normal">{request.email}</span>
									</div>
									<div className="text-stone-600 dark:text-stone-400">
										{m.PORTAL_ADMIN_REQUEST_COMPANY}: {request.company} · {m.PORTAL_ADMIN_REQUEST_RECEIVED} {request.createdAt.slice(0, 10)} · {m.PORTAL_ADMIN_REQUEST_STATUS(request.status)}
									</div>
									{request.message ? <p className="mt-1 whitespace-pre-wrap wrap-break-word text-stone-700 dark:text-stone-300">{request.message}</p> : null}
								</div>
								{request.status === "pending" && approving !== request.id ? (
									<div className="flex gap-2">
										<Button size="sm" onClick={() => setApproving(request.id)} disabled={busy === request.id}>
											{m.PORTAL_ADMIN_REQUEST_APPROVE}
										</Button>
										<Button size="sm" variant="outline" onClick={() => decline(request)} disabled={busy === request.id}>
											{m.PORTAL_ADMIN_REQUEST_DECLINE}
										</Button>
									</div>
								) : null}
							</div>
							{approving === request.id ? (
								customers.state === "ready" ? (
									<ApproveForm request={request} customers={customers.data} onDone={done} onCancel={() => setApproving(null)} />
								) : customers.state === "loading" ? (
									<Loading />
								) : (
									<Failed message={customers.message} onRetry={reloadCustomers} />
								)
							) : null}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
