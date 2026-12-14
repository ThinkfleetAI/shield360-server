"use client";

/**
 * SHIELD: customer portal — Settings → Super admin → Portal customers, in the
 * hosted SaaS. A platform administrator creates customers, sets their
 * entitlement, invites their people, suspends them, and sees their
 * deployments and licences; the Access requests tab reviews requests from the
 * portal's sign-in page. Presentation only: every route checks the platform
 * administrator itself (/api/admin/portal/**).
 */

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Empty, Failed, Field, Forbidden, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { issuerApi, IssuerApiError } from "@/components/(playground)/settings/super-admin/license-issuer";
import PortalAccessRequests from "@/components/(playground)/settings/super-admin/portal-access-requests";
import PortalCustomerSso from "@/components/(playground)/settings/super-admin/portal-customer-sso";
// SHIELD: usage reporting — reported usage, true-up and stale flags.
import PortalUsageAdmin from "@/components/(playground)/settings/super-admin/portal-usage";
import getMessage from "@/constants/messages";
import { MODULE_IDS, type ModuleId } from "@/lib/modules/catalog";
import { TRIAL_MAX_DAYS, trialEndDate, trialLatestEndDate } from "@/lib/licensing/trial";
import { PORTAL_ROLES, type PortalAccessRequestView, type PortalCustomerDetail, type PortalCustomerSummary } from "@/lib/portal/types";

type Load<T> = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: T };

const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "—");

function useAdminData<T>(url: string | null): [Load<T>, () => void] {
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });
	const reload = useCallback(() => {
		if (!url) return;
		setLoad({ state: "loading" });
		issuerApi<T>(url)
			.then((data) => setLoad({ state: "ready", data }))
			.catch((error: unknown) => {
				const message = error instanceof Error ? error.message : getMessage().PORTAL_LOAD_FAILED;
				setLoad(error instanceof IssuerApiError && error.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [url]);
	useEffect(() => {
		reload();
	}, [reload]);
	return [load, reload];
}

const errorOf = (error: unknown) => (error instanceof Error ? error.message : getMessage().PORTAL_LOAD_FAILED);

function NewCustomerForm({ onCreated }: { onCreated: (id: string) => void }) {
	const m = getMessage();
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");
	const [busy, setBusy] = useState(false);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		try {
			const created = await issuerApi<PortalCustomerSummary>("/api/admin/portal/customers", { method: "POST", body: JSON.stringify({ name, slug }) });
			toast.success(m.PORTAL_ADMIN_CUSTOMER_CREATED);
			setName("");
			setSlug("");
			onCreated(created.id);
		} catch (error) {
			toast.error(errorOf(error));
		} finally {
			setBusy(false);
		}
	};
	return (
		<form onSubmit={submit} className="grid grid-cols-1 gap-3 md:grid-cols-3" noValidate>
			<Field label={m.PORTAL_ADMIN_CUSTOMER_NAME}>
				<Input value={name} onChange={(e) => setName(e.target.value)} aria-label={m.PORTAL_ADMIN_CUSTOMER_NAME} />
			</Field>
			<Field label={m.PORTAL_ADMIN_CUSTOMER_SLUG} help={m.PORTAL_ADMIN_CUSTOMER_SLUG_HELP}>
				<Input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} aria-label={m.PORTAL_ADMIN_CUSTOMER_SLUG} className="font-mono" />
			</Field>
			<div className="flex items-end">
				<Button type="submit" disabled={busy || !name.trim() || !slug.trim()}>
					<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.PORTAL_ADMIN_CUSTOMER_CREATE}
				</Button>
			</div>
		</form>
	);
}

function EntitlementForm({ customer, onSaved }: { customer: PortalCustomerDetail; onSaved: () => void }) {
	const m = getMessage();
	const current = customer.entitlement;
	const [modules, setModules] = useState<Record<string, { on: boolean; seats: string }>>(() =>
		Object.fromEntries(
			MODULE_IDS.map((id) => {
				const entry = current?.modules.find((item) => item.id === id);
				return [id, { on: Boolean(entry), seats: entry?.seats ? String(entry.seats) : "" }];
			})
		)
	);
	const [seats, setSeats] = useState(current ? String(current.seats) : "");
	const [startsAt, setStartsAt] = useState(current ? day(current.startsAt) : "");
	const [endsAt, setEndsAt] = useState(current ? day(current.endsAt) : "");
	const [maxDeployments, setMaxDeployments] = useState(current ? String(current.maxDeployments) : "1");
	const [maxCollectors, setMaxCollectors] = useState(current?.maxCollectors ? String(current.maxCollectors) : "");
	const [features, setFeatures] = useState(current ? current.features.join(", ") : "");
	const [registryAccess, setRegistryAccess] = useState(current?.registryAccess ?? true);
	// SHIELD: a trial — every module, 30 days from today unless changed, at most 45.
	const [trial, setTrial] = useState(current?.trial ?? false);
	const applyTrialPreset = () => {
		const today = new Date();
		setModules(Object.fromEntries(MODULE_IDS.map((id) => [id, { on: true, seats: "" }])));
		setStartsAt(today.toISOString().slice(0, 10));
		setEndsAt(trialEndDate(today));
		setMaxDeployments((value) => value || "1");
		setTrial(true);
	};
	const trialLatest = trialLatestEndDate(startsAt ? new Date(`${startsAt}T00:00:00Z`) : new Date());
	const [busy, setBusy] = useState(false);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		try {
			await issuerApi(`/api/admin/portal/customers/${encodeURIComponent(customer.id)}/entitlement`, {
				method: "POST",
				body: JSON.stringify({
					modules: MODULE_IDS.filter((id) => modules[id]?.on).map((id) => ({ id, ...(modules[id].seats ? { seats: Number(modules[id].seats) } : {}) })),
					seats: Number(seats),
					startsAt: startsAt || undefined,
					endsAt,
					maxDeployments: Number(maxDeployments),
					maxCollectors: maxCollectors ? Number(maxCollectors) : null,
					features: features.split(",").map((f) => f.trim()).filter(Boolean),
					registryAccess,
					trial,
				}),
			});
			toast.success(m.PORTAL_ADMIN_ENTITLEMENT_SAVED);
			onSaved();
		} catch (error) {
			toast.error(errorOf(error));
		} finally {
			setBusy(false);
		}
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-3" noValidate>
			<div className="flex flex-wrap items-center gap-3">
				<Button type="button" size="sm" variant="outline" onClick={applyTrialPreset}>
					{m.PORTAL_ADMIN_TRIAL_PRESET}
				</Button>
				<label className="flex items-center gap-2 text-sm">
					<input type="checkbox" checked={trial} onChange={(e) => setTrial(e.target.checked)} />
					{m.PORTAL_ADMIN_TRIAL}
				</label>
				<span className="text-xs text-stone-500 dark:text-stone-400">{m.PORTAL_ADMIN_TRIAL_HELP(TRIAL_MAX_DAYS)}</span>
			</div>
			<fieldset className="flex flex-wrap gap-3">
				<legend className="mb-1 text-xs font-medium text-stone-700 dark:text-stone-300">{m.PORTAL_STAT_MODULES}</legend>
				{MODULE_IDS.map((id: ModuleId) => (
					<label key={id} className="flex items-center gap-2 rounded-md border border-stone-200 px-2 py-1 text-sm dark:border-stone-800">
						<input type="checkbox" checked={modules[id]?.on ?? false} onChange={(e) => setModules({ ...modules, [id]: { ...modules[id], on: e.target.checked } })} />
						{m.MODULE_NAME(id)}
						<Input
							className="h-7 w-20"
							inputMode="numeric"
							placeholder={m.PORTAL_ADMIN_MODULE_SEATS_PLACEHOLDER}
							aria-label={m.PORTAL_ADMIN_MODULE_SEATS(m.MODULE_NAME(id))}
							value={modules[id]?.seats ?? ""}
							onChange={(e) => setModules({ ...modules, [id]: { ...modules[id], seats: e.target.value.replace(/\D/g, "") } })}
						/>
					</label>
				))}
			</fieldset>
			<div className="grid grid-cols-2 gap-3 md:grid-cols-5">
				<Field label={m.PORTAL_STAT_SEATS}>
					<Input inputMode="numeric" value={seats} onChange={(e) => setSeats(e.target.value.replace(/\D/g, ""))} aria-label={m.PORTAL_STAT_SEATS} />
				</Field>
				<Field label={m.PORTAL_ADMIN_STARTS}>
					<Input type="date" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} aria-label={m.PORTAL_ADMIN_STARTS} />
				</Field>
				<Field label={m.PORTAL_ADMIN_ENDS}>
					<Input type="date" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} max={trial ? trialLatest : undefined} aria-label={m.PORTAL_ADMIN_ENDS} />
				</Field>
				<Field label={m.PORTAL_ADMIN_MAX_DEPLOYMENTS}>
					<Input inputMode="numeric" value={maxDeployments} onChange={(e) => setMaxDeployments(e.target.value.replace(/\D/g, ""))} aria-label={m.PORTAL_ADMIN_MAX_DEPLOYMENTS} />
				</Field>
				<Field label={m.PORTAL_ADMIN_MAX_COLLECTORS} help={m.PORTAL_ADMIN_MAX_COLLECTORS_HELP}>
					<Input
						inputMode="numeric"
						placeholder={m.PORTAL_ADMIN_MAX_COLLECTORS_PLACEHOLDER}
						value={maxCollectors}
						onChange={(e) => setMaxCollectors(e.target.value.replace(/\D/g, ""))}
						aria-label={m.PORTAL_ADMIN_MAX_COLLECTORS}
					/>
				</Field>
			</div>
			<Field label={m.PORTAL_ADMIN_FEATURES} help={m.PORTAL_ADMIN_FEATURES_HELP}>
				<Input value={features} onChange={(e) => setFeatures(e.target.value)} aria-label={m.PORTAL_ADMIN_FEATURES} />
			</Field>
			<label className="flex items-center gap-2 text-sm">
				<input type="checkbox" checked={registryAccess} onChange={(e) => setRegistryAccess(e.target.checked)} />
				{m.PORTAL_ADMIN_REGISTRY_ACCESS}
			</label>
			<div>
				<Button type="submit" disabled={busy || !seats || !endsAt}>
					{current ? m.PORTAL_ADMIN_ENTITLEMENT_REPLACE : m.PORTAL_ADMIN_ENTITLEMENT_SET}
				</Button>
			</div>
		</form>
	);
}

function InviteForm({ customerId, onInvited }: { customerId: string; onInvited: () => void }) {
	const m = getMessage();
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [role, setRole] = useState("owner");
	const [link, setLink] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setLink(null);
		try {
			const result = await issuerApi<{ emailed: boolean; inviteLink?: string | null }>(`/api/admin/portal/customers/${encodeURIComponent(customerId)}/users`, {
				method: "POST",
				body: JSON.stringify({ email, name, role }),
			});
			if (result.emailed) toast.success(m.PORTAL_TEAM_INVITED);
			else setLink(result.inviteLink || null);
			setEmail("");
			setName("");
			onInvited();
		} catch (error) {
			toast.error(errorOf(error));
		} finally {
			setBusy(false);
		}
	};
	return (
		<form onSubmit={submit} className="flex flex-col gap-3" noValidate>
			<div className="grid grid-cols-1 gap-3 md:grid-cols-4">
				<Field label={m.PORTAL_EMAIL_LABEL}>
					<Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-label={m.PORTAL_EMAIL_LABEL} />
				</Field>
				<Field label={m.PORTAL_NAME_LABEL}>
					<Input value={name} onChange={(e) => setName(e.target.value)} aria-label={m.PORTAL_NAME_LABEL} />
				</Field>
				<Field label={m.PORTAL_TEAM_ROLE}>
					<select className={SELECT_CLASSES} value={role} onChange={(e) => setRole(e.target.value)} aria-label={m.PORTAL_TEAM_ROLE}>
						{PORTAL_ROLES.map((value) => (
							<option key={value} value={value}>
								{m.PORTAL_ROLE_NAME(value)}
							</option>
						))}
					</select>
				</Field>
				<div className="flex items-end">
					<Button type="submit" disabled={busy || !email}>
						{m.PORTAL_TEAM_INVITE}
					</Button>
				</div>
			</div>
			{link ? (
				<div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
					<p>{m.PORTAL_ADMIN_INVITE_LINK_HELP}</p>
					<Textarea readOnly rows={2} className="mt-2 font-mono text-xs" value={link} aria-label={m.PORTAL_ADMIN_INVITE_LINK} onFocus={(e) => e.currentTarget.select()} />
				</div>
			) : null}
		</form>
	);
}

function CustomerDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
	const m = getMessage();
	const [load, reload] = useAdminData<PortalCustomerDetail>(`/api/admin/portal/customers/${encodeURIComponent(id)}`);
	const [notes, setNotes] = useState<string | null>(null);
	// SHIELD: portal SSO — the customer's details or its single sign-on tab.
	const [tab, setTab] = useState<"details" | "sso">("details");
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const customer = load.data;
	const refresh = () => {
		reload();
		onChanged();
	};
	const patch = async (body: Record<string, unknown>) => {
		try {
			await issuerApi(`/api/admin/portal/customers/${encodeURIComponent(customer.id)}`, { method: "PATCH", body: JSON.stringify(body) });
			refresh();
		} catch (error) {
			toast.error(errorOf(error));
		}
	};
	const setUser = async (userId: string, body: Record<string, unknown>) => {
		try {
			await issuerApi(`/api/admin/portal/customers/${encodeURIComponent(customer.id)}/users/${encodeURIComponent(userId)}`, { method: "PATCH", body: JSON.stringify(body) });
			refresh();
		} catch (error) {
			toast.error(errorOf(error));
		}
	};
	const section = "rounded-lg border border-stone-200 p-4 dark:border-stone-800";
	const heading = "mb-3 text-sm font-semibold text-stone-900 dark:text-stone-100";
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h2 className="text-lg font-semibold text-stone-900 dark:text-stone-100">{customer.name}</h2>
					<p className="font-mono text-xs text-stone-500 dark:text-stone-400">{customer.slug}</p>
				</div>
				<Button
					variant="outline"
					size="sm"
					onClick={() => {
						if (customer.status === "active" && !window.confirm(m.PORTAL_ADMIN_SUSPEND_CONFIRM(customer.name))) return;
						patch({ status: customer.status === "active" ? "suspended" : "active" });
					}}
				>
					{customer.status === "active" ? m.PORTAL_ADMIN_SUSPEND : m.PORTAL_ADMIN_REACTIVATE}
				</Button>
			</div>
			<div role="tablist" aria-label={m.PORTAL_ADMIN_CUSTOMER} className="flex gap-1 border-b border-stone-200 dark:border-stone-800">
				{(["details", "sso"] as const).map((value) => (
					<button
						key={value}
						type="button"
						role="tab"
						aria-selected={tab === value}
						onClick={() => setTab(value)}
						className={`-mb-px border-b-2 px-3 py-1.5 text-sm ${tab === value ? "border-orange-500 font-medium text-stone-900 dark:text-stone-100" : "border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200"}`}
					>
						{value === "details" ? m.PORTAL_SSO_TAB_DETAILS : m.PORTAL_SSO_TAB}
					</button>
				))}
			</div>
			{tab === "sso" ? <PortalCustomerSso customerId={customer.id} /> : null}
			{tab === "details" ? (
			<>
			<div className={section}>
				<h3 className={heading}>{m.PORTAL_ADMIN_NOTES}</h3>
				<Textarea rows={3} value={notes ?? customer.notes ?? ""} onChange={(e) => setNotes(e.target.value)} aria-label={m.PORTAL_ADMIN_NOTES} />
				<Button className="mt-2" size="sm" variant="outline" disabled={notes === null} onClick={() => patch({ notes: notes ?? "" })}>
					{m.PORTAL_ADMIN_SAVE}
				</Button>
			</div>
			<div className={section}>
				<h3 className={heading}>{m.PORTAL_ENTITLEMENT_TITLE}</h3>
				<EntitlementForm key={customer.entitlement?.id || "none"} customer={customer} onSaved={refresh} />
				{customer.entitlementHistory.length > 1 ? (
					<details className="mt-3 text-xs text-stone-600 dark:text-stone-400">
						<summary className="cursor-pointer">{m.PORTAL_ADMIN_ENTITLEMENT_HISTORY(customer.entitlementHistory.length)}</summary>
						<ul className="mt-2 flex flex-col gap-1">
							{customer.entitlementHistory.map((entry) => (
								<li key={entry.id}>
									{day(entry.createdAt)}: {entry.modules.map((mod) => mod.id).join(", ")} · {m.MODULES_SEATS(entry.seats)} · {day(entry.startsAt)} – {day(entry.endsAt)}
										{entry.maxCollectors ? ` · ${m.LICENSE_ISSUER_COLLECTORS_VALUE(entry.maxCollectors)}` : ""}
									{entry.supersededAt ? ` · ${m.PORTAL_ADMIN_SUPERSEDED}` : ""}
								</li>
							))}
						</ul>
					</details>
				) : null}
			</div>
			<div className={section}>
				<h3 className={heading}>{m.PORTAL_TEAM_PEOPLE}</h3>
				<InviteForm customerId={customer.id} onInvited={refresh} />
				{customer.userList.length ? (
					<ul className="mt-3 divide-y divide-stone-100 text-sm dark:divide-stone-800">
						{customer.userList.map((user) => (
							<li key={user.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
								<span>
									{user.email} · {m.PORTAL_ROLE_NAME(user.role)} · {m.PORTAL_USER_STATUS(user.status)}
								</span>
								<Button size="sm" variant="ghost" onClick={() => setUser(user.id, { status: user.status === "disabled" ? "active" : "disabled" })}>
									{user.status === "disabled" ? m.PORTAL_TEAM_ENABLE : m.PORTAL_TEAM_DISABLE}
								</Button>
							</li>
						))}
					</ul>
				) : null}
			</div>
			<div className={section}>
				<h3 className={heading}>{m.PORTAL_NAV_DEPLOYMENTS}</h3>
				{!customer.deploymentList.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.PORTAL_DEPLOYMENTS_EMPTY}</p>
				) : (
					<ul className="flex flex-col gap-1 text-sm">
						{customer.deploymentList.map((deployment) => (
							<li key={deployment.id}>
								{deployment.name} · <span className="font-mono text-xs">{deployment.deploymentId}</span> · {m.PORTAL_DEPLOYMENT_LICENSES(deployment.licenseCount)}
								{deployment.archivedAt ? ` · ${m.PORTAL_DEPLOYMENT_ARCHIVED_BADGE}` : ""}
							</li>
						))}
					</ul>
				)}
			</div>
			<div className={section}>
				<h3 className={heading}>{m.PORTAL_ADMIN_LICENSES}</h3>
				{!customer.licenses.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.PORTAL_LICENSES_EMPTY}</p>
				) : (
					<ul className="flex flex-col gap-1 text-sm">
						{customer.licenses.map((license) => (
							<li key={license.id}>
								<span className="font-mono text-xs">{license.licenseId}</span> · {day(license.createdAt)} → {day(license.expiresAt)} · {m.PORTAL_LICENSE_STATE(license.status)}
							</li>
						))}
					</ul>
				)}
			</div>
			</>
			) : null}
		</div>
	);
}

export default function PortalCustomers() {
	const m = getMessage();
	const [tab, setTab] = useState<"customers" | "requests" | "usage">("customers");
	const [pending, reloadPending] = useAdminData<PortalAccessRequestView[]>("/api/admin/portal/access-requests?status=pending");
	const [listKey, setListKey] = useState(0);
	useEffect(() => {
		// The staff email links to ?tab=requests.
		if (new URLSearchParams(window.location.search).get("tab") === "requests") setTab("requests");
	}, []);
	const pendingCount = pending.state === "ready" ? pending.data.length : 0;
	const tabClass = (active: boolean) =>
		`border-b-2 px-3 py-2 text-sm font-medium ${
			active ? "border-orange-500 text-stone-900 dark:text-stone-100" : "border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200"
		}`;
	return (
		<div className="flex flex-col gap-4">
			<div role="tablist" className="flex gap-1 border-b border-stone-200 dark:border-stone-800">
				<button type="button" role="tab" aria-selected={tab === "customers"} className={tabClass(tab === "customers")} onClick={() => setTab("customers")}>
					{m.PORTAL_ADMIN_TAB_CUSTOMERS}
				</button>
				<button type="button" role="tab" aria-selected={tab === "requests"} className={tabClass(tab === "requests")} onClick={() => setTab("requests")}>
					{m.PORTAL_ADMIN_TAB_REQUESTS(pendingCount)}
				</button>
				<button type="button" role="tab" aria-selected={tab === "usage"} className={tabClass(tab === "usage")} onClick={() => setTab("usage")}>
					{m.PORTAL_USAGE_ADMIN_TAB}
				</button>
			</div>
			{tab === "requests" ? (
				<PortalAccessRequests
					onChanged={() => {
						reloadPending();
						setListKey((key) => key + 1);
					}}
				/>
			) : tab === "usage" ? (
				<PortalUsageAdmin />
			) : (
				<CustomerList key={listKey} />
			)}
		</div>
	);
}

function CustomerList() {
	const m = getMessage();
	const [load, reload] = useAdminData<PortalCustomerSummary[]>("/api/admin/portal/customers");
	const [selected, setSelected] = useState<string | null>(null);
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	return (
		<div className="flex flex-col gap-4">
			<NewCustomerForm
				onCreated={(id) => {
					reload();
					setSelected(id);
				}}
			/>
			{!load.data.length ? (
				<Empty>{m.PORTAL_ADMIN_CUSTOMERS_EMPTY}</Empty>
			) : (
				<div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
					<table className="w-full text-left text-sm">
						<thead className="bg-stone-50 text-xs text-stone-500 dark:bg-stone-900 dark:text-stone-400">
							<tr>
								<th className="px-3 py-2 font-medium">{m.PORTAL_ADMIN_CUSTOMER_NAME}</th>
								<th className="px-3 py-2 font-medium">{m.PORTAL_ADMIN_STATUS}</th>
								<th className="px-3 py-2 font-medium">{m.PORTAL_ADMIN_ENDS}</th>
								<th className="px-3 py-2 font-medium">{m.PORTAL_NAV_DEPLOYMENTS}</th>
								<th className="px-3 py-2 font-medium">{m.PORTAL_ADMIN_OPEN_TICKETS}</th>
							</tr>
						</thead>
						<tbody>
							{load.data.map((customer) => (
								<tr
									key={customer.id}
									className={`cursor-pointer border-t border-stone-100 hover:bg-stone-50 dark:border-stone-800 dark:hover:bg-stone-900 ${selected === customer.id ? "bg-stone-50 dark:bg-stone-900" : ""}`}
									onClick={() => setSelected(customer.id)}
								>
									<td className="px-3 py-2">
										<button type="button" className="text-left font-medium hover:underline" onClick={() => setSelected(customer.id)}>
											{customer.name}
										</button>
										<div className="font-mono text-xs text-stone-500">{customer.slug}</div>
									</td>
									<td className="px-3 py-2">{m.PORTAL_ADMIN_CUSTOMER_STATUS(customer.status)}</td>
									<td className="px-3 py-2">
										{customer.entitlement
											? customer.entitlement.trial
												? `${m.LICENSE_TRIAL_ENDS(day(customer.entitlement.endsAt))} (${m.PORTAL_ENTITLEMENT_STATUS(customer.entitlement.status)})`
												: `${day(customer.entitlement.endsAt)} (${m.PORTAL_ENTITLEMENT_STATUS(customer.entitlement.status)})`
											: m.PORTAL_ADMIN_NO_ENTITLEMENT}
									</td>
									<td className="px-3 py-2">{customer.entitlement ? m.PORTAL_DEPLOYMENTS_USED(customer.deployments, customer.entitlement.maxDeployments) : customer.deployments}</td>
									<td className="px-3 py-2">{customer.openTickets}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{selected ? <CustomerDetail key={selected} id={selected} onChanged={reload} /> : null}
		</div>
	);
}
