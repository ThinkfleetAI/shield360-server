"use client";

/**
 * SHIELD: licensing — Settings → Super admin → Customer licences, in the
 * hosted SaaS. A platform administrator signs licences for self-hosted
 * customers, downloads them again and revokes them. Loading, empty, failed,
 * forbidden and "signing key not configured" each have their own state.
 * Presentation only: every route checks the platform administrator itself.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Ban, Copy, Download, KeyRound, ListX, Plus } from "lucide-react";
import { toast } from "sonner";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Empty, Failed, Field, Forbidden, Loading } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import type { IssuedLicenseDetail, IssuedLicenseList, IssuedLicenseView } from "@/lib/licensing/issued-types";
import { MODULE_IDS, type ModuleId } from "@/lib/modules/catalog";
// SHIELD: usage metering — company-wide headcount bands.
import { COMPANY_WIDE_BANDS } from "@/lib/usage/shared";
import { TRIAL_GRACE_DAYS, TRIAL_MAX_DAYS, trialEndDate, trialLatestEndDate } from "@/lib/licensing/trial";
import { getRequestHeaders } from "@/utils/api";

// ------------------------------------------------------------------ data

export class IssuerApiError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

export async function issuerApi<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, {
		...init,
		cache: "no-store",
		headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined),
	});
	const body = (await response.json().catch(() => ({}))) as { data?: T; err?: string };
	if (!response.ok) throw new IssuerApiError(body.err || getMessage().LICENSE_ISSUER_LOAD_FAILED, response.status);
	return body.data as T;
}

type Load =
	| { state: "loading" }
	| { state: "forbidden"; message: string }
	| { state: "error"; message: string }
	| { state: "ready"; data: IssuedLicenseList };

// ------------------------------------------------------------- download

const slug = (text: string) =>
	text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48) || "licence";

/** acme-corp-2026-10-15.lic, acme-corp-addon-… for a module licence, acme-corp-trial-… for a trial. */
export function licenseFileName(license: Pick<IssuedLicenseView, "customerName" | "kind" | "createdAt"> & { trial?: boolean }): string {
	const day = license.createdAt.slice(0, 10);
	const suffix = license.kind === "addon" ? "-addon" : license.trial ? "-trial" : "";
	return `${slug(license.customerName)}${suffix}-${day}.lic`;
}

function download(token: string, fileName: string) {
	const url = URL.createObjectURL(new Blob([`${token}\n`], { type: "text/plain" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	document.body.appendChild(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
}

async function copy(token: string) {
	const m = getMessage();
	try {
		await navigator.clipboard.writeText(token);
		toast.success(m.LICENSE_ISSUER_COPIED);
	} catch {
		toast.error(m.LICENSE_ISSUER_COPY_FAILED);
	}
}

// --------------------------------------------------------------- display

const STATUS_TONE: Record<string, string> = {
	active: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	scheduled: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	expired: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
	revoked: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
};

const day = (iso: string) => iso.slice(0, 10);

function modulesText(license: IssuedLicenseView): string {
	const m = getMessage();
	if (!license.modules) return m.LICENSE_ISSUER_MODULES_ALL;
	return license.modules
		.map((entry) => {
			const terms = [entry.seats ? m.MODULES_SEATS(entry.seats) : null, entry.expiresAt ? m.MODULES_UNTIL(day(entry.expiresAt)) : null].filter(Boolean);
			return terms.length ? `${m.MODULE_NAME(entry.id)} (${terms.join(", ")})` : m.MODULE_NAME(entry.id);
		})
		.join(", ");
}

function TokenBox({ token, fileName }: { token: string; fileName: string }) {
	const m = getMessage();
	return (
		<div className="space-y-2">
			<Textarea readOnly value={token} rows={5} className="font-mono text-xs" aria-label={m.LICENSE_ISSUER_TOKEN_LABEL} onFocus={(e) => e.currentTarget.select()} />
			<div className="flex flex-wrap gap-2">
				<Button size="sm" variant="outline" onClick={() => copy(token)}>
					<Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.LICENSE_ISSUER_COPY}
				</Button>
				<Button size="sm" variant="outline" onClick={() => download(token, fileName)}>
					<Download className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{m.LICENSE_ISSUER_DOWNLOAD}
				</Button>
			</div>
		</div>
	);
}

// ------------------------------------------------------------------ form

type ModuleChoice = { checked: boolean; seats: string; endsAt: string };

const emptyModules = (): Record<ModuleId, ModuleChoice> =>
	Object.fromEntries(MODULE_IDS.map((id) => [id, { checked: false, seats: "", endsAt: "" }])) as Record<ModuleId, ModuleChoice>;

/** SHIELD: what the form offers; a trial is a preset that issues a base licence. */
export type IssueFormKind = "base" | "addon" | "trial";

/** The form's fields to the issue request's body. Blank fields are left out. */
export function issueBody(form: {
	kind: IssueFormKind;
	customerName: string;
	customerId: string;
	seats: string;
	collectors?: string;
	/** SHIELD: usage metering — monitored people, production apps, company-wide headcount or band. */
	users?: string;
	apps?: string;
	companyHeadcount?: string;
	companyBand?: string;
	modules: Record<ModuleId, ModuleChoice>;
	features: string;
	expiresAt: string;
	notBefore: string;
	graceDays: string;
	deploymentId: string;
	note: string;
}): Record<string, unknown> {
	const number = (text: string) => (text.trim() === "" ? undefined : Number(text));
	const trial = form.kind === "trial";
	// A trial grants every module, so it names none.
	const modules = MODULE_IDS.filter((id) => !trial && form.modules[id].checked).map((id) => ({
		id,
		...(form.modules[id].seats.trim() ? { seats: Number(form.modules[id].seats) } : {}),
		...(form.modules[id].endsAt ? { expiresAt: form.modules[id].endsAt } : {}),
	}));
	return {
		kind: form.kind === "addon" ? "addon" : "base",
		...(trial ? { trial: true } : {}),
		customerName: form.customerName,
		...(form.customerId.trim() ? { customerId: form.customerId.trim() } : {}),
		...(number(form.seats) !== undefined ? { seats: number(form.seats) } : {}),
		...(form.kind !== "addon" && number(form.collectors ?? "") !== undefined ? { collectors: number(form.collectors ?? "") } : {}),
		...(form.kind !== "addon" && number(form.users ?? "") !== undefined ? { users: number(form.users ?? "") } : {}),
		...(form.kind !== "addon" && number(form.apps ?? "") !== undefined ? { apps: number(form.apps ?? "") } : {}),
		...(form.kind !== "addon" && number(form.companyHeadcount ?? "") !== undefined
			? { companyWide: { headcount: number(form.companyHeadcount ?? "") } }
			: form.kind !== "addon" && form.companyBand
				? { companyWide: { band: form.companyBand } }
				: {}),
		...(modules.length ? { modules } : {}),
		features: form.features
			.split(",")
			.map((f) => f.trim())
			.filter(Boolean),
		expiresAt: form.expiresAt,
		...(form.notBefore ? { notBefore: form.notBefore } : {}),
		...(number(form.graceDays) !== undefined ? { graceDays: number(form.graceDays) } : {}),
		...(form.deploymentId.trim() ? { deploymentId: form.deploymentId.trim() } : {}),
		...(form.note.trim() ? { note: form.note.trim() } : {}),
	};
}

function IssueDialog({ onClose, onIssued }: { onClose: () => void; onIssued: (license: IssuedLicenseView) => void }) {
	const m = getMessage();
	const [kind, setKindState] = useState<IssueFormKind>("base");
	const [customerName, setCustomerName] = useState("");
	const [customerId, setCustomerId] = useState("");
	const [seats, setSeats] = useState("");
	const [collectors, setCollectors] = useState("");
	const [users, setUsers] = useState("");
	const [apps, setApps] = useState("");
	const [companyHeadcount, setCompanyHeadcount] = useState("");
	const [companyBand, setCompanyBand] = useState("");
	const [modules, setModules] = useState(emptyModules);
	const [features, setFeatures] = useState("");
	const [expiresAt, setExpiresAt] = useState("");
	const [notBefore, setNotBefore] = useState("");
	const [graceDays, setGraceDays] = useState("");
	const [deploymentId, setDeploymentId] = useState("");
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [issued, setIssued] = useState<{ license: IssuedLicenseView; token: string } | null>(null);

	// SHIELD: choosing Trial fills its end date (30 days) and its grace (7 days)
	// when they are empty; both can still be changed within a trial's limits.
	const setKind = (value: IssueFormKind) => {
		setKindState(value);
		if (value === "trial") {
			setExpiresAt((current) => current || trialEndDate(notBefore ? new Date(`${notBefore}T00:00:00Z`) : new Date()));
			setGraceDays((current) => current || String(TRIAL_GRACE_DAYS));
		}
	};
	const trialLatest = trialLatestEndDate(notBefore ? new Date(`${notBefore}T00:00:00Z`) : new Date());

	const setModule = (id: ModuleId, change: Partial<ModuleChoice>) => setModules((current) => ({ ...current, [id]: { ...current[id], ...change } }));

	const submit = async (event: React.FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			const body = issueBody({ kind, customerName, customerId, seats, collectors, users, apps, companyHeadcount, companyBand, modules, features, expiresAt, notBefore, graceDays, deploymentId, note });
			const result = await issuerApi<{ license: IssuedLicenseView; token: string }>("/api/admin/licenses", {
				method: "POST",
				body: JSON.stringify(body),
			});
			setIssued(result);
			onIssued(result.license);
		} catch (err) {
			setError(err instanceof Error ? err.message : m.LICENSE_ISSUER_SIGN_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{issued ? m.LICENSE_ISSUER_ISSUED_TITLE : m.LICENSE_ISSUER_FORM_TITLE}</DialogTitle>
					{issued ? <DialogDescription>{m.LICENSE_ISSUER_ISSUED_HELP(issued.license.licenseId)}</DialogDescription> : null}
				</DialogHeader>
				{issued ? (
					<>
						<TokenBox token={issued.token} fileName={licenseFileName(issued.license)} />
						<DialogFooter>
							<Button onClick={onClose}>{m.LICENSE_ISSUER_CLOSE}</Button>
						</DialogFooter>
					</>
				) : (
					<form onSubmit={submit} className="space-y-4">
						<fieldset className="space-y-1 text-sm">
							<legend className="font-medium text-stone-800 dark:text-stone-200">{m.LICENSE_ISSUER_FORM_KIND}</legend>
							{(["base", "addon", "trial"] as const).map((value) => (
								<label key={value} className="flex items-center gap-2 text-stone-700 dark:text-stone-300">
									<input type="radio" name="kind" value={value} checked={kind === value} onChange={() => setKind(value)} />
									{value === "addon"
										? m.LICENSE_ISSUER_FORM_KIND_ADDON
										: value === "trial"
											? m.LICENSE_ISSUER_FORM_KIND_TRIAL
											: m.LICENSE_ISSUER_FORM_KIND_BASE}
								</label>
							))}
							{kind === "trial" ? (
								<p className="text-xs text-stone-500 dark:text-stone-400">{m.LICENSE_ISSUER_FORM_TRIAL_HELP(TRIAL_MAX_DAYS)}</p>
							) : null}
						</fieldset>
						<div className="grid gap-4 sm:grid-cols-2">
							<Field label={m.LICENSE_ISSUER_FORM_CUSTOMER}>
								<Input value={customerName} onChange={(e) => setCustomerName(e.target.value)} maxLength={200} required />
							</Field>
							<Field label={m.LICENSE_ISSUER_FORM_CUSTOMER_ID} help={m.LICENSE_ISSUER_FORM_CUSTOMER_ID_HELP}>
								<Input value={customerId} onChange={(e) => setCustomerId(e.target.value)} maxLength={128} required={kind === "addon"} />
							</Field>
							<Field label={m.LICENSE_ISSUER_FORM_SEATS} help={m.LICENSE_ISSUER_FORM_SEATS_HELP}>
								<Input type="number" min={1} step={1} value={seats} onChange={(e) => setSeats(e.target.value)} required={kind !== "addon"} />
							</Field>
							{kind !== "addon" ? (
								<Field label={m.LICENSE_ISSUER_FORM_COLLECTORS} help={m.LICENSE_ISSUER_FORM_COLLECTORS_HELP}>
									<Input type="number" min={1} step={1} value={collectors} onChange={(e) => setCollectors(e.target.value)} />
								</Field>
							) : null}
							{kind !== "addon" ? (
								<>
									<Field label={m.LICENSE_ISSUER_FORM_USERS} help={m.LICENSE_ISSUER_FORM_USERS_HELP}>
										<Input type="number" min={1} step={1} value={users} onChange={(e) => setUsers(e.target.value)} />
									</Field>
									<Field label={m.LICENSE_ISSUER_FORM_APPS} help={m.LICENSE_ISSUER_FORM_APPS_HELP}>
										<Input type="number" min={1} step={1} value={apps} onChange={(e) => setApps(e.target.value)} />
									</Field>
									<Field label={m.LICENSE_ISSUER_FORM_COMPANY_HEADCOUNT} help={m.LICENSE_ISSUER_FORM_COMPANY_HELP}>
										<Input
											type="number"
											min={1}
											step={1}
											value={companyHeadcount}
											disabled={Boolean(companyBand)}
											onChange={(e) => setCompanyHeadcount(e.target.value)}
										/>
									</Field>
									<Field label={m.LICENSE_ISSUER_FORM_COMPANY_BAND}>
										<select
											value={companyBand}
											disabled={Boolean(companyHeadcount.trim())}
											onChange={(e) => setCompanyBand(e.target.value)}
											className="h-9 w-full rounded-md border border-stone-200 bg-transparent px-3 text-sm text-stone-900 disabled:opacity-50 dark:border-stone-800 dark:text-stone-100"
										>
											<option value="">{m.LICENSE_ISSUER_FORM_COMPANY_BAND_NONE}</option>
											{Object.keys(COMPANY_WIDE_BANDS).map((band) => (
												<option key={band} value={band}>
													{m.USAGE_COMPANY_BAND_LABEL(band)}
												</option>
											))}
										</select>
									</Field>
								</>
							) : null}
							<Field label={m.LICENSE_ISSUER_FORM_GRACE} help={m.LICENSE_ISSUER_FORM_GRACE_HELP}>
								<Input type="number" min={0} max={365} step={1} value={graceDays} onChange={(e) => setGraceDays(e.target.value)} />
							</Field>
							<Field label={m.LICENSE_ISSUER_FORM_NOT_BEFORE} help={m.LICENSE_ISSUER_FORM_NOT_BEFORE_HELP}>
								<Input type="date" value={notBefore} onChange={(e) => setNotBefore(e.target.value)} />
							</Field>
							<Field label={m.LICENSE_ISSUER_FORM_EXPIRES} help={m.LICENSE_ISSUER_FORM_EXPIRES_HELP}>
								<Input
									type="date"
									value={expiresAt}
									onChange={(e) => setExpiresAt(e.target.value)}
									max={kind === "trial" ? trialLatest : undefined}
									required
								/>
							</Field>
						</div>
						{kind === "trial" ? (
							<p className="text-sm text-stone-600 dark:text-stone-300">{m.LICENSE_ISSUER_FORM_TRIAL_MODULES}</p>
						) : (
						<fieldset className="space-y-2 text-sm">
							<legend className="font-medium text-stone-800 dark:text-stone-200">{m.LICENSE_ISSUER_FORM_MODULES}</legend>
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.LICENSE_ISSUER_FORM_MODULES_HELP}</p>
							{MODULE_IDS.map((id) => (
								<div key={id} className="grid grid-cols-[minmax(0,1fr)_6rem_9rem] items-center gap-2">
									<label className="flex items-center gap-2 text-stone-700 dark:text-stone-300">
										<input type="checkbox" checked={modules[id].checked} onChange={(e) => setModule(id, { checked: e.target.checked })} />
										{m.MODULE_NAME(id)}
									</label>
									<Input
										type="number"
										min={1}
										step={1}
										placeholder={m.LICENSE_ISSUER_FORM_MODULE_SEATS}
										aria-label={`${m.MODULE_NAME(id)} ${m.LICENSE_ISSUER_FORM_MODULE_SEATS}`}
										value={modules[id].seats}
										disabled={!modules[id].checked}
										onChange={(e) => setModule(id, { seats: e.target.value })}
									/>
									<Input
										type="date"
										aria-label={`${m.MODULE_NAME(id)} ${m.LICENSE_ISSUER_FORM_MODULE_ENDS}`}
										value={modules[id].endsAt}
										disabled={!modules[id].checked}
										onChange={(e) => setModule(id, { endsAt: e.target.value })}
									/>
								</div>
							))}
						</fieldset>
						)}
						<Field label={m.LICENSE_ISSUER_FORM_FEATURES} help={m.LICENSE_ISSUER_FORM_FEATURES_HELP}>
							<Input value={features} onChange={(e) => setFeatures(e.target.value)} />
						</Field>
						<div className="grid gap-4 sm:grid-cols-2">
							<Field label={m.LICENSE_ISSUER_FORM_DEPLOYMENT} help={m.LICENSE_ISSUER_FORM_DEPLOYMENT_HELP}>
								<Input value={deploymentId} onChange={(e) => setDeploymentId(e.target.value)} maxLength={128} />
							</Field>
							<Field label={m.LICENSE_ISSUER_FORM_NOTE} help={m.LICENSE_ISSUER_FORM_NOTE_HELP}>
								<Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
							</Field>
						</div>
						{error ? (
							<p role="alert" className="text-sm text-red-700 dark:text-red-300">
								{error}
							</p>
						) : null}
						<DialogFooter>
							<Button type="button" variant="outline" onClick={onClose} disabled={busy}>
								{m.LICENSE_ISSUER_CANCEL}
							</Button>
							<Button type="submit" disabled={busy}>
								{busy ? m.LICENSE_ISSUER_FORM_SUBMITTING : m.LICENSE_ISSUER_FORM_SUBMIT}
							</Button>
						</DialogFooter>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}

// ------------------------------------------------------------- dialogs

type RevokedData = {
	licenseIds: string[];
	signedList: { token: string; sequence: number; issuedAt: string; count: number } | null;
	publicPath: string;
};

/** licence-revocations-<sequence>.s360r */
export const revocationFileName = (sequence: number) => `licence-revocations-${sequence}.s360r`;

// SHIELD: licensing — the signed revocation list deployments use, and the plain ids.
function RevokedIdsDialog({ onClose }: { onClose: () => void }) {
	const m = getMessage();
	const [data, setData] = useState<RevokedData | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		issuerApi<RevokedData>("/api/admin/licenses/revoked")
			.then(setData)
			.catch((err: unknown) => setError(err instanceof Error ? err.message : m.LICENSE_ISSUER_LOAD_FAILED));
	}, [m.LICENSE_ISSUER_LOAD_FAILED]);
	const ids = data?.licenseIds ?? [];
	const text = ids.map((id) => `\t"${id}",`).join("\n");
	const signed = data?.signedList ?? null;
	const publicUrl = data && typeof window !== "undefined" ? `${window.location.origin}${data.publicPath}` : data?.publicPath ?? "";
	const copyList = async (token: string) => {
		try {
			await navigator.clipboard.writeText(token);
			toast.success(m.LICENSE_ISSUER_SIGNED_LIST_COPIED);
		} catch {
			toast.error(m.LICENSE_ISSUER_COPY_FAILED);
		}
	};
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-w-xl">
				<DialogHeader>
					<DialogTitle>{m.LICENSE_ISSUER_REVOKED_TITLE}</DialogTitle>
					<DialogDescription>{m.LICENSE_ISSUER_REVOKED_HELP}</DialogDescription>
				</DialogHeader>
				{error ? (
					<p role="alert" className="text-sm text-red-700 dark:text-red-300">
						{error}
					</p>
				) : data === null ? (
					<Loading />
				) : (
					<div className="grid gap-4">
						<div className="grid gap-2">
							<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.LICENSE_ISSUER_SIGNED_LIST_LABEL}</p>
							{signed ? (
								<>
									<p className="text-xs text-stone-500 dark:text-stone-400">
										{m.LICENSE_ISSUER_SIGNED_LIST_META(signed.sequence, signed.issuedAt, signed.count)}
									</p>
									<Textarea
										readOnly
										value={signed.token}
										rows={3}
										className="break-all font-mono text-xs"
										aria-label={m.LICENSE_ISSUER_SIGNED_LIST_LABEL}
									/>
									<div className="flex flex-wrap gap-2">
										<Button size="sm" variant="outline" onClick={() => download(signed.token, revocationFileName(signed.sequence))}>
											<Download className="mr-1 h-3.5 w-3.5" />
											{m.LICENSE_ISSUER_SIGNED_LIST_DOWNLOAD}
										</Button>
										<Button size="sm" variant="outline" onClick={() => copyList(signed.token)}>
											<Copy className="mr-1 h-3.5 w-3.5" />
											{m.LICENSE_ISSUER_SIGNED_LIST_COPY}
										</Button>
									</div>
									<p className="text-xs text-stone-500 dark:text-stone-400">{m.LICENSE_ISSUER_SIGNED_LIST_URL(publicUrl)}</p>
								</>
							) : (
								<p role="status" className="text-sm text-amber-700 dark:text-amber-300">
									{m.LICENSE_ISSUER_SIGNED_LIST_MISSING}
								</p>
							)}
						</div>
						<div className="grid gap-2">
							<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.LICENSE_ISSUER_REVOKED_IDS_LABEL}</p>
							{ids.length ? (
								<Textarea readOnly value={text} rows={Math.min(10, ids.length + 1)} className="font-mono text-xs" aria-label={m.LICENSE_ISSUER_REVOKED_IDS_LABEL} />
							) : (
								<p className="text-sm text-stone-500 dark:text-stone-400">{m.LICENSE_ISSUER_REVOKED_NONE}</p>
							)}
						</div>
					</div>
				)}
				<DialogFooter>
					<Button onClick={onClose}>{m.LICENSE_ISSUER_CLOSE}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function RevokeDialog({ license, onClose, onRevoked }: { license: IssuedLicenseView; onClose: () => void; onRevoked: (license: IssuedLicenseView) => void }) {
	const m = getMessage();
	const [reason, setReason] = useState("");
	const [busy, setBusy] = useState(false);
	const revoke = async (event: React.MouseEvent) => {
		event.preventDefault();
		setBusy(true);
		try {
			const updated = await issuerApi<IssuedLicenseView>(`/api/admin/licenses/${encodeURIComponent(license.id)}/revoke`, {
				method: "POST",
				body: JSON.stringify({ reason }),
			});
			toast.success(m.LICENSE_ISSUER_REVOKED);
			onRevoked(updated);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.LICENSE_ISSUER_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<AlertDialog open onOpenChange={(open) => !open && onClose()}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{m.LICENSE_ISSUER_REVOKE_TITLE(license.customerName)}</AlertDialogTitle>
					<AlertDialogDescription>{m.LICENSE_ISSUER_REVOKE_HELP}</AlertDialogDescription>
				</AlertDialogHeader>
				<Field label={m.LICENSE_ISSUER_REVOKE_REASON}>
					<Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={3} placeholder={m.LICENSE_ISSUER_REVOKE_REASON_PLACEHOLDER} />
				</Field>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={busy}>{m.LICENSE_ISSUER_CANCEL}</AlertDialogCancel>
					<AlertDialogAction onClick={revoke} disabled={busy || !reason.trim()}>
						{m.LICENSE_ISSUER_REVOKE_CONFIRM}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

// ------------------------------------------------------------------ page

function LicenseRow({ license, onRevoke }: { license: IssuedLicenseView; onRevoke: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const downloadAgain = async () => {
		setBusy(true);
		try {
			const detail = await issuerApi<IssuedLicenseDetail>(`/api/admin/licenses/${encodeURIComponent(license.id)}`);
			download(detail.token, licenseFileName(detail));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.LICENSE_ISSUER_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<tr className="align-top">
			<td className="px-3 py-2">
				<div className="font-medium text-stone-900 dark:text-stone-100">{license.customerName}</div>
				<div className="font-mono text-xs text-stone-500 dark:text-stone-400">{license.customerId || license.licenseId}</div>
			</td>
			<td className="px-3 py-2">{license.trial ? m.LICENSE_ISSUER_KIND_TRIAL : m.LICENSE_ISSUER_KIND_LABEL(license.kind)}</td>
			<td className="px-3 py-2">{modulesText(license)}</td>
			<td className="px-3 py-2">
				{license.seats || m.LICENSE_ISSUER_SEATS_NONE}
				{license.collectors ? <div className="text-xs text-stone-500 dark:text-stone-400">{m.LICENSE_ISSUER_COLLECTORS_VALUE(license.collectors)}</div> : null}
				{/* SHIELD: usage metering. */}
				{license.users || license.apps || license.companyWide ? (
					<div className="text-xs text-stone-500 dark:text-stone-400">{m.LICENSE_ISSUER_USAGE_VALUE(license.users ?? null, license.apps ?? null, license.companyWide ?? null)}</div>
				) : null}
			</td>
			<td className="px-3 py-2 whitespace-nowrap">{day(license.expiresAt)}</td>
			<td className="px-3 py-2">
				<span
					className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STATUS_TONE[license.status] || STATUS_TONE.expired}`}
					title={license.revokeReason || undefined}
				>
					{m.LICENSE_ISSUER_STATUS_LABEL(license.status)}
				</span>
			</td>
			<td className="px-3 py-2">{license.issuedBy || m.LICENSE_ISSUER_UNKNOWN_ISSUER}</td>
			<td className="px-3 py-2">
				<div className="flex gap-1">
					<Button size="sm" variant="ghost" onClick={downloadAgain} disabled={busy} aria-label={`${m.LICENSE_ISSUER_DOWNLOAD} ${license.customerName}`}>
						<Download className="h-3.5 w-3.5" aria-hidden />
					</Button>
					{license.status !== "revoked" ? (
						<Button size="sm" variant="ghost" onClick={onRevoke} aria-label={`${m.LICENSE_ISSUER_REVOKE} ${license.customerName}`}>
							<Ban className="h-3.5 w-3.5" aria-hidden />
						</Button>
					) : null}
				</div>
			</td>
		</tr>
	);
}

export default function LicenseIssuer() {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [issuing, setIssuing] = useState(false);
	const [revoking, setRevoking] = useState<IssuedLicenseView | null>(null);
	const [showRevoked, setShowRevoked] = useState(false);
	const latest = useRef(0);

	const reload = useCallback(() => {
		const id = ++latest.current;
		setLoad({ state: "loading" });
		issuerApi<IssuedLicenseList>("/api/admin/licenses")
			.then((data) => id === latest.current && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (id !== latest.current) return;
				const message = err instanceof Error ? err.message : getMessage().LICENSE_ISSUER_LOAD_FAILED;
				// 401, 403 and 404 all mean: not for this person, here.
				const refused = err instanceof IssuerApiError && [401, 403, 404].includes(err.status);
				setLoad(refused ? { state: "forbidden", message } : { state: "error", message });
			});
	}, []);

	useEffect(() => {
		reload();
	}, [reload]);

	const replace = (license: IssuedLicenseView) =>
		setLoad((current) =>
			current.state === "ready"
				? {
						state: "ready",
						data: {
							...current.data,
							licenses: current.data.licenses.some((l) => l.id === license.id)
								? current.data.licenses.map((l) => (l.id === license.id ? license : l))
								: [license, ...current.data.licenses],
						},
					}
				: current
		);

	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message || m.LICENSE_ISSUER_FORBIDDEN} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;

	const { licenses, signing } = load.data;
	const issueButton = (
		<Button size="sm" onClick={() => setIssuing(true)} disabled={!signing.configured}>
			<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
			{m.LICENSE_ISSUER_NEW}
		</Button>
	);

	return (
		<div className="flex flex-col gap-4">
			{signing.configured ? (
				<p className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
					<KeyRound className="h-3.5 w-3.5" aria-hidden />
					{m.LICENSE_ISSUER_KEY_READY(signing.kid)}
				</p>
			) : (
				<div
					role="status"
					className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
				>
					<p className="font-medium">{m.LICENSE_ISSUER_KEY_TITLE}</p>
					<p>{m.LICENSE_ISSUER_KEY_PROBLEM(signing.problem || "not_configured")}</p>
				</div>
			)}

			<div className="flex flex-wrap items-start justify-between gap-3">
				<p className="max-w-3xl text-xs text-stone-600 dark:text-stone-400">{m.LICENSE_ISSUER_REVOCATION_NOTE}</p>
				<div className="flex items-center gap-2">
					<Button size="sm" variant="outline" onClick={() => setShowRevoked(true)}>
						<ListX className="mr-1.5 h-3.5 w-3.5" aria-hidden />
						{m.LICENSE_ISSUER_REVOKED_IDS}
					</Button>
					{licenses.length ? issueButton : null}
				</div>
			</div>

			{!licenses.length ? (
				<Empty action={issueButton}>{m.LICENSE_ISSUER_EMPTY}</Empty>
			) : (
				<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
					<table className="w-full text-left text-sm text-stone-700 dark:text-stone-300">
						<thead className="border-b border-stone-200 text-xs uppercase tracking-wide text-stone-500 dark:border-stone-800 dark:text-stone-400">
							<tr>
								<th className="px-3 py-2 font-medium">{m.LICENSE_ISSUER_COL_CUSTOMER}</th>
								<th className="px-3 py-2 font-medium">{m.LICENSE_ISSUER_COL_KIND}</th>
								<th className="px-3 py-2 font-medium">{m.LICENSE_ISSUER_COL_MODULES}</th>
								<th className="px-3 py-2 font-medium">{m.LICENSE_ISSUER_COL_SEATS}</th>
								<th className="px-3 py-2 font-medium">{m.LICENSE_ISSUER_COL_EXPIRES}</th>
								<th className="px-3 py-2 font-medium">{m.LICENSE_ISSUER_COL_STATUS}</th>
								<th className="px-3 py-2 font-medium">{m.LICENSE_ISSUER_COL_ISSUER}</th>
								<th className="px-3 py-2 font-medium">
									<span className="sr-only">{m.LICENSE_ISSUER_COL_ACTIONS}</span>
								</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-200 dark:divide-stone-800">
							{licenses.map((license) => (
								<LicenseRow key={license.id} license={license} onRevoke={() => setRevoking(license)} />
							))}
						</tbody>
					</table>
				</div>
			)}

			{issuing ? <IssueDialog onClose={() => setIssuing(false)} onIssued={replace} /> : null}
			{revoking ? (
				<RevokeDialog
					license={revoking}
					onClose={() => setRevoking(null)}
					onRevoked={(license) => {
						replace(license);
						setRevoking(null);
					}}
				/>
			) : null}
			{showRevoked ? <RevokedIdsDialog onClose={() => setShowRevoked(false)} /> : null}
		</div>
	);
}
