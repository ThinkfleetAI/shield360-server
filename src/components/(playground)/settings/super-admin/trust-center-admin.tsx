"use client";

/**
 * SHIELD: trust center — Settings → Super admin → Trust center. Shield360's
 * own public trust page: whether it is set up, the compliance statuses, which
 * policies are published and how, and the requests to read request-only
 * policies. Presentation only: every route checks the platform administrator
 * itself (/api/admin/trust/**).
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ArrowUpRight, CheckCircle2, CircleSlash } from "lucide-react";
import { Badge, BadgeWithDot } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { Input } from "@/components/base/input/input";
import { Failed, Forbidden, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { issuerApi, IssuerApiError } from "@/components/(playground)/settings/super-admin/license-issuer";
import getMessage from "@/constants/messages";
import { COMPLIANCE_STATUSES, POLICY_ACCESS, type ComplianceStatus, type PolicyAccess } from "@/lib/trust/catalog";
import type { AccessRequestView, ComplianceView, PolicyAdminView } from "@/lib/trust/store";

type AdminData = {
	compliance: ComplianceView[];
	policies: PolicyAdminView[];
	requests: AccessRequestView[];
	setup: { trustOrganization: boolean; controls: boolean; controlsAsOf: string | null; controlCount: number; botCheck: boolean; host: string | null };
};

type Load = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: AdminData };

const SECTION = "rounded-xl border border-border-secondary bg-bg-primary p-4 shadow-xs";
const H2 = "text-md font-semibold text-text-primary";

const errorOf = (error: unknown) => (error instanceof Error ? error.message : getMessage().TRUST_ADMIN_LOAD_FAILED);

function SetupRow({ label, ok, detail }: { label: string; ok: boolean; detail?: string | null }) {
	const m = getMessage();
	return (
		<li className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between">
			<span className="text-sm text-text-primary">{label}</span>
			<span className="flex items-center gap-2 text-sm">
				{detail && <span className="text-tertiary">{detail}</span>}
				{ok ? (
					<span className="inline-flex items-center gap-1 text-fg-success-primary">
						<CheckCircle2 className="h-4 w-4" aria-hidden />
						{m.TRUST_ADMIN_SETUP_OK}
					</span>
				) : (
					<span className="inline-flex items-center gap-1 text-fg-warning-primary">
						<CircleSlash className="h-4 w-4" aria-hidden />
						{m.TRUST_ADMIN_SETUP_MISSING}
					</span>
				)}
			</span>
		</li>
	);
}

function ComplianceRow({ item, onSaved }: { item: ComplianceView; onSaved: () => void }) {
	const m = getMessage();
	const [status, setStatus] = useState<ComplianceStatus>(item.status);
	const [note, setNote] = useState(item.note);
	const [busy, setBusy] = useState(false);
	const save = async () => {
		setBusy(true);
		try {
			await issuerApi("/api/admin/trust/compliance", { method: "PUT", body: JSON.stringify({ key: item.key, status, note }) });
			toast.success(m.TRUST_ADMIN_SAVED);
			onSaved();
		} catch (error) {
			toast.error(errorOf(error));
		} finally {
			setBusy(false);
		}
	};
	return (
		<li className="grid gap-3 py-3 sm:grid-cols-[12rem_12rem_1fr_auto] sm:items-end">
			<p className="text-sm font-medium text-text-primary sm:pb-2">{m.TRUST_COMPLIANCE_NAMES[item.key]}</p>
			<label className="grid gap-1.5 text-sm">
				<span className="font-medium text-text-secondary">{m.TRUST_ADMIN_STATUS_LABEL}</span>
				<select className={SELECT_CLASSES} value={status} onChange={(e) => setStatus(e.target.value as ComplianceStatus)}>
					{COMPLIANCE_STATUSES.map((s) => (
						<option key={s} value={s}>
							{m.TRUST_COMPLIANCE_STATUS_LABELS[s]}
						</option>
					))}
				</select>
			</label>
			<Input label={m.TRUST_ADMIN_NOTE_LABEL} value={note} onChange={setNote} maxLength={280} size="sm" />
			<Button size="sm" color="secondary" onClick={save} isLoading={busy} isDisabled={status === item.status && note === item.note}>
				{m.TRUST_ADMIN_SAVE}
			</Button>
		</li>
	);
}

function PolicyRow({ policy, onSaved }: { policy: PolicyAdminView; onSaved: () => void }) {
	const m = getMessage();
	const [approved, setApproved] = useState(policy.approved);
	const [access, setAccess] = useState<PolicyAccess>(policy.access);
	const [busy, setBusy] = useState(false);
	const save = async () => {
		setBusy(true);
		try {
			await issuerApi("/api/admin/trust/policies", { method: "PUT", body: JSON.stringify({ slug: policy.slug, approved, access }) });
			toast.success(m.TRUST_ADMIN_SAVED);
			onSaved();
		} catch (error) {
			toast.error(errorOf(error));
		} finally {
			setBusy(false);
		}
	};
	return (
		<li className="grid gap-3 py-3 lg:grid-cols-[1fr_auto_12rem_auto] lg:items-center">
			<div className="min-w-0">
				<p className="text-sm font-medium text-text-primary">{m.TRUST_POLICY_TITLES[policy.slug] ?? policy.slug}</p>
				<div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-tertiary">
					{policy.draft && (
						<Badge type="pill-color" size="sm" color="warning">
							{m.TRUST_ADMIN_POLICY_DRAFT_BADGE}
						</Badge>
					)}
					<span>{m.TRUST_ADMIN_POLICY_SHOWN_AS(m.TRUST_POLICY_VISIBILITY_LABELS[policy.visibility])}</span>
				</div>
			</div>
			<Checkbox label={m.TRUST_ADMIN_POLICY_APPROVED} isSelected={approved} onChange={setApproved} isDisabled={policy.draft && !policy.approved} />
			<label className="grid gap-1 text-sm">
				<span className="sr-only">{m.TRUST_ADMIN_POLICY_ACCESS}</span>
				<select aria-label={m.TRUST_ADMIN_POLICY_ACCESS} className={SELECT_CLASSES} value={access} onChange={(e) => setAccess(e.target.value as PolicyAccess)}>
					{POLICY_ACCESS.map((a) => (
						<option key={a} value={a}>
							{m.TRUST_ADMIN_POLICY_ACCESS_LABELS[a]}
						</option>
					))}
				</select>
			</label>
			<Button size="sm" color="secondary" onClick={save} isLoading={busy} isDisabled={approved === policy.approved && access === policy.access}>
				{m.TRUST_ADMIN_SAVE}
			</Button>
		</li>
	);
}

const REQUEST_COLOR = { pending: "warning", approved: "success", declined: "gray" } as const;

function RequestRow({ request, onSaved }: { request: AccessRequestView; onSaved: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const decide = async (status: "approved" | "declined" | "pending") => {
		setBusy(true);
		try {
			await issuerApi(`/api/admin/trust/access-requests/${encodeURIComponent(request.id)}`, { method: "PATCH", body: JSON.stringify({ status }) });
			toast.success(m.TRUST_ADMIN_SAVED);
			onSaved();
		} catch (error) {
			toast.error(errorOf(error));
		} finally {
			setBusy(false);
		}
	};
	const color = REQUEST_COLOR[request.status as keyof typeof REQUEST_COLOR] ?? "gray";
	return (
		<li className="grid gap-2 py-3 lg:grid-cols-[1fr_1fr_auto] lg:items-start">
			<div className="min-w-0 text-sm">
				<p className="font-medium text-text-primary">
					{request.name} · {request.company}
				</p>
				<p className="break-all text-tertiary">{request.email}</p>
				<p className="text-xs text-tertiary">
					{new Date(request.createdAt).toLocaleString()} · {m.TRUST_ADMIN_REQUEST_NDA(new Date(request.ndaAcceptedAt).toLocaleDateString())}
				</p>
			</div>
			<div className="min-w-0 text-sm">
				<p className="text-text-secondary">{request.policies.map((slug) => m.TRUST_POLICY_TITLES[slug] ?? slug).join(", ")}</p>
				{request.reason && <p className="mt-1 text-tertiary">{request.reason}</p>}
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<BadgeWithDot type="pill-color" size="sm" color={color}>
					{m.TRUST_ADMIN_REQUEST_STATUS_LABELS[request.status] ?? request.status}
				</BadgeWithDot>
				{request.status === "pending" ? (
					<>
						<Button size="sm" color="secondary" onClick={() => decide("approved")} isDisabled={busy}>
							{m.TRUST_ADMIN_REQUEST_APPROVE}
						</Button>
						<Button size="sm" color="tertiary" onClick={() => decide("declined")} isDisabled={busy}>
							{m.TRUST_ADMIN_REQUEST_DECLINE}
						</Button>
					</>
				) : (
					<Button size="sm" color="tertiary" onClick={() => decide("pending")} isDisabled={busy}>
						{m.TRUST_ADMIN_REQUEST_REOPEN}
					</Button>
				)}
			</div>
		</li>
	);
}

export default function TrustCenterAdmin() {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const reload = useCallback(() => {
		issuerApi<AdminData>("/api/admin/trust")
			.then((data) => setLoad({ state: "ready", data }))
			.catch((error: unknown) => {
				const message = errorOf(error);
				setLoad(error instanceof IssuerApiError && error.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, []);
	useEffect(() => {
		reload();
	}, [reload]);

	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const { data } = load;
	const items = m.TRUST_ADMIN_SETUP_ITEMS;

	return (
		<div className="grid gap-4">
			<div className="flex justify-end">
				<Button href="/trust" target="_blank" size="sm" color="link-color" iconTrailing={ArrowUpRight}>
					{m.TRUST_ADMIN_VIEW_PAGE}
				</Button>
			</div>

			<section className={SECTION}>
				<h2 className={H2}>{m.TRUST_ADMIN_SETUP_TITLE}</h2>
				<ul className="mt-2 divide-y divide-border-secondary">
					<SetupRow label={items.trustOrganization} ok={data.setup.trustOrganization} />
					<SetupRow
						label={items.controls}
						ok={data.setup.controls}
						detail={data.setup.controlsAsOf ? m.TRUST_ADMIN_CONTROLS_STATUS(data.setup.controlCount, data.setup.controlsAsOf) : null}
					/>
					<SetupRow label={items.botCheck} ok={data.setup.botCheck} />
					<SetupRow label={items.host} ok={!!data.setup.host} detail={data.setup.host} />
				</ul>
			</section>

			<section className={SECTION}>
				<h2 className={H2}>{m.TRUST_ADMIN_COMPLIANCE_TITLE}</h2>
				<p className="mt-1 text-sm text-tertiary">{m.TRUST_ADMIN_NOTE_HINT}</p>
				<ul className="mt-2 divide-y divide-border-secondary">
					{data.compliance.map((item) => (
						<ComplianceRow key={`${item.key}-${item.status}-${item.note}`} item={item} onSaved={reload} />
					))}
				</ul>
			</section>

			<section className={SECTION}>
				<h2 className={H2}>{m.TRUST_ADMIN_POLICIES_TITLE}</h2>
				<p className="mt-1 text-sm text-tertiary">{m.TRUST_ADMIN_POLICIES_HINT}</p>
				<ul className="mt-2 divide-y divide-border-secondary">
					{data.policies.map((policy) => (
						<PolicyRow key={`${policy.slug}-${policy.approved}-${policy.access}`} policy={policy} onSaved={reload} />
					))}
				</ul>
			</section>

			<section className={SECTION}>
				<h2 className={H2}>{m.TRUST_ADMIN_REQUESTS_TITLE}</h2>
				<p className="mt-1 text-sm text-tertiary">{m.TRUST_ADMIN_REQUESTS_HINT}</p>
				{data.requests.length ? (
					<ul className="mt-2 divide-y divide-border-secondary">
						{data.requests.map((request) => (
							<RequestRow key={`${request.id}-${request.status}`} request={request} onSaved={reload} />
						))}
					</ul>
				) : (
					<p className="mt-3 text-sm text-tertiary">{m.TRUST_ADMIN_REQUESTS_EMPTY}</p>
				)}
			</section>
		</div>
	);
}
