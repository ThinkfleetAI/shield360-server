"use client";

// SHIELD: licensing — Settings → Licence. Shows the licence in force and lets
// an organisation owner install or remove the uploaded one. Presentation only:
// /api/license and withAudit enforce who may change what.

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, BadgeCheck, Copy, FileUp, Fingerprint, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import getMessage from "@/constants/messages";
import type { LicenseState, LicenseStatus } from "@/lib/licensing/types";
import { cn } from "@/lib/utils";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
// SHIELD: product modules — the modules in force and the module licences.
import LicenseModules, { LicensedModuleBadges } from "./license-modules";
// SHIELD: licensing — the signed licence revocation list.
import LicenseRevocations from "./license-revocations";
// SHIELD: usage metering — monitored people and production apps against the licence.
import UsageMeters from "@/components/(playground)/settings/usage/usage-meters";
// SHIELD: usage reporting — the daily report to Shield360 and the offline statement.
import UsageReporting from "@/components/(playground)/settings/usage/usage-reporting";

type Payload = (Partial<LicenseStatus> & Pick<LicenseStatus, "required" | "state" | "daysLeft">) & {
	canManage?: boolean;
	seatsExceeded?: boolean;
	/** SHIELD: told to everybody, managers and not. */
	trial?: { expiresAt: string };
};

const TOAST_ID = "license";
const MAX_FILE_BYTES = 16 * 1024;

const STATE_TONE: Record<LicenseState, string> = {
	not_required: "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
	valid: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300",
	expiring: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200",
	grace: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200",
	install_grace: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200",
	read_only: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300",
	invalid: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300",
};

const formatDate = (iso?: string) => {
	if (!iso) return "—";
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString(undefined, { dateStyle: "medium" });
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-1">
			<dt className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="text-sm text-stone-900 dark:text-stone-100">{children}</dd>
		</div>
	);
}

export default function LicenseSettings() {
	const m = getMessage();
	const router = useRouter();
	const fileInput = useRef<HTMLInputElement>(null);
	const [token, setToken] = useState("");
	const [confirmRemove, setConfirmRemove] = useState(false);

	const { data, error, fireRequest: load, isLoading } = useFetchWrapper<Payload>();
	const { fireRequest: save, isLoading: isSaving } = useFetchWrapper<Payload>();
	const { fireRequest: remove, isLoading: isRemoving } = useFetchWrapper<Payload>();
	const { fireRequest: removeAddOn, isLoading: isRemovingAddOn } = useFetchWrapper<Payload>();
	const [removingAddOn, setRemovingAddOn] = useState<string | null>(null);

	const reload = useCallback(() => {
		load({ requestType: "GET", url: "/api/license", responseDataKey: "data" });
	}, [load]);

	useEffect(() => {
		reload();
	}, [reload]);

	const afterChange = (message: string) => {
		toast.success(message, { id: TOAST_ID });
		reload();
		// The banner and the sidebar are worked out by the layout on the server.
		router.refresh();
	};

	const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		if (file.size > MAX_FILE_BYTES) {
			toast.error(m.LICENSE_FILE_TOO_LARGE, { id: TOAST_ID });
			return;
		}
		try {
			setToken((await file.text()).trim());
		} catch {
			toast.error(m.LICENSE_FILE_READ_FAILED, { id: TOAST_ID });
		}
	};

	const handleUpload = () => {
		const value = token.trim();
		if (!value) {
			toast.error(m.LICENSE_UPLOAD_EMPTY, { id: TOAST_ID });
			return;
		}
		toast.loading(m.SAVING, { id: TOAST_ID });
		save({
			requestType: "PUT",
			url: "/api/license",
			body: JSON.stringify({ license: value }),
			successCb: () => {
				setToken("");
				afterChange(m.LICENSE_UPLOADED);
			},
			failureCb: (err?: string) => toast.error(err || m.LICENSE_SAVE_FAILED, { id: TOAST_ID }),
		});
	};

	const handleRemove = () => {
		setConfirmRemove(false);
		toast.loading(m.SAVING, { id: TOAST_ID });
		remove({
			requestType: "DELETE",
			url: "/api/license",
			successCb: () => afterChange(m.LICENSE_REMOVED),
			failureCb: (err?: string) => toast.error(err || m.LICENSE_SAVE_FAILED, { id: TOAST_ID }),
		});
	};

	const handleRemoveAddOn = (licenseId: string) => {
		setRemovingAddOn(licenseId);
		toast.loading(m.SAVING, { id: TOAST_ID });
		removeAddOn({
			requestType: "DELETE",
			url: `/api/license?licenseId=${encodeURIComponent(licenseId)}`,
			successCb: () => {
				setRemovingAddOn(null);
				afterChange(m.LICENSE_ADDON_REMOVED);
			},
			failureCb: (err?: string) => {
				setRemovingAddOn(null);
				toast.error(err || m.LICENSE_SAVE_FAILED, { id: TOAST_ID });
			},
		});
	};

	if (isLoading && !data) {
		return (
			<div className="flex w-full max-w-3xl animate-pulse flex-col gap-4" aria-busy="true">
				<div className="h-40 rounded-lg bg-stone-100 dark:bg-stone-900" />
				<div className="h-56 rounded-lg bg-stone-100 dark:bg-stone-900" />
			</div>
		);
	}

	if (error && !data) {
		return (
			<Card className="w-full max-w-3xl">
				<CardContent className="flex items-center justify-between gap-4 pt-6">
					<p className="text-sm text-red-600 dark:text-red-400">{m.LICENSE_LOAD_FAILED}</p>
					<Button type="button" variant="outline" onClick={reload}>
						{m.LICENSE_RETRY}
					</Button>
				</CardContent>
			</Card>
		);
	}

	if (!data || !data.required) {
		return (
			<Card className="w-full max-w-3xl">
				<CardContent className="flex items-center gap-2 pt-6 text-sm text-stone-600 dark:text-stone-300">
					<BadgeCheck className="h-4 w-4 shrink-0" />
					{m.LICENSE_NOT_REQUIRED}
				</CardContent>
			</Card>
		);
	}

	const license = data.license || null;
	const seats = data.seats;
	const managed = Boolean(data.managedByDeployment);
	const trialEnds = license?.trial ? license.expiresAt : data.trial?.expiresAt ?? null;
	const busy = isSaving || isRemoving || isRemovingAddOn;

	return (
		<div className="flex w-full max-w-3xl flex-col gap-4">
			<Card>
				<CardHeader className="pb-4">
					<CardTitle className="flex flex-wrap items-center gap-2 text-base">
						<BadgeCheck className="h-4 w-4" />
						{m.LICENSE_STATUS_TITLE}
						<Badge variant="outline" className={cn("ml-1 font-medium", STATE_TONE[data.state])}>
							{m.LICENSE_STATE_LABEL(data.state)}
						</Badge>
						{/* SHIELD: a trial licence says so, and when it ends. */}
						{trialEnds ? (
							<Badge
								variant="outline"
								className="font-medium border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-300"
							>
								{m.LICENSE_TRIAL_ENDS(formatDate(trialEnds))}
							</Badge>
						) : null}
					</CardTitle>
					<p className="text-sm text-stone-500 dark:text-stone-400">
						{m.LICENSE_STATE_DESCRIPTION(data.state, data.daysLeft)}
					</p>
					{data.reason ? (
						<p className="flex items-start gap-2 text-sm text-red-600 dark:text-red-400">
							<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
							{m.LICENSE_INVALID_REASON(data.reason)}
						</p>
					) : null}
					{data.collectors?.exceeded ? (
						<p className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-300">
							<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
							{data.collectors.enrolmentBlocked ? m.LICENSE_COLLECTORS_BLOCKED : m.LICENSE_COLLECTORS_EXCEEDED}
						</p>
					) : null}
					{(seats?.exceeded || data.seatsExceeded) ? (
						<p className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-300">
							<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
							{m.LICENSE_SEATS_EXCEEDED}
						</p>
					) : null}
				</CardHeader>
				<CardContent>
					{!data.canManage ? (
						<p className="text-sm text-stone-500 dark:text-stone-400">{m.LICENSE_ADMIN_ONLY}</p>
					) : (
						<dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
							<Field label={m.LICENSE_FIELD_CUSTOMER}>{license?.customer.name || m.LICENSE_NONE_INSTALLED}</Field>
							<Field label={m.LICENSE_FIELD_SOURCE}>{m.LICENSE_SOURCE_LABEL(data.source || "none")}</Field>
							{license ? (
								<>
									<Field label={m.LICENSE_FIELD_LICENSE_ID}>
										<span className="font-mono text-xs">{license.licenseId}</span>
									</Field>
									<Field label={m.LICENSE_FIELD_SEATS}>
										{m.LICENSE_SEATS_VALUE(seats?.used ?? null, seats?.licensed ?? null)}
										{/* SHIELD: licensing — seats are dashboard accounts, not monitored people. */}
										<span className="mt-0.5 block text-xs text-stone-500 dark:text-stone-400">{m.LICENSE_SEATS_HINT}</span>
									</Field>
									{/* SHIELD: licensing — the machine collector limit. */}
									<Field label={m.LICENSE_FIELD_COLLECTORS}>
										{data.collectors ? m.LICENSE_COLLECTORS_VALUE(data.collectors.active, data.collectors.licensed) : m.LICENSE_COLLECTORS_UNLIMITED}
									</Field>
									<Field label={m.LICENSE_FIELD_EXPIRES}>{formatDate(license.expiresAt)}</Field>
									<Field label={m.LICENSE_FIELD_GRACE}>{m.LICENSE_GRACE_VALUE(license.graceDays)}</Field>
									<Field label={m.LICENSE_FIELD_FEATURES}>
										{license.features.length ? (
											<span className="flex flex-wrap gap-1">
												{license.features.map((feature) => (
													<Badge key={feature} variant="secondary" className="font-mono text-[11px]">
														{feature}
													</Badge>
												))}
											</span>
										) : (
											m.LICENSE_FEATURES_NONE
										)}
									</Field>
									{license.deploymentId ? (
										<Field label={m.LICENSE_FIELD_DEPLOYMENT}>
											<span className="font-mono text-xs">{license.deploymentId}</span>
										</Field>
									) : null}
								</>
							) : null}
							{data.uploadedAt ? <Field label={m.LICENSE_FIELD_UPLOADED}>{formatDate(data.uploadedAt)}</Field> : null}
							{data.modules ? (
								<Field label={m.LICENSE_GRANTED_MODULES}>
									<LicensedModuleBadges modules={data.modules} />
								</Field>
							) : null}
						</dl>
					)}
				</CardContent>
			</Card>

			{/* SHIELD: usage metering — what this install uses against the licence (billing.read: owners and admins). */}
			<UsageMeters hideOnError />
			{/* SHIELD: usage reporting — on/off, last sent; the statement download for licence admins. */}
			<UsageReporting canManage={!!data.canManage} />

			{/* SHIELD: licensing — registering this install with Shield360. */}
			{data.canManage && data.deploymentId ? (
				<RegisterDeployment deploymentId={data.deploymentId} seatsUsed={data.seats?.used ?? null} currentLicenseId={data.license?.licenseId ?? null} />
			) : null}

			{data.canManage ? (
				<LicenseModules
					addOns={data.addOns || []}
					canManage={Boolean(data.canManage)}
					busy={busy}
					removing={removingAddOn}
					onRemove={handleRemoveAddOn}
				/>
			) : null}

			{data.canManage ? (
				<Card>
					<CardHeader className="pb-4">
						<CardTitle className="flex items-center gap-2 text-base">
							<FileUp className="h-4 w-4" />
							{m.LICENSE_UPLOAD_TITLE}
						</CardTitle>
						<p className="text-sm text-stone-500 dark:text-stone-400">
							{managed ? m.LICENSE_MANAGED_BY_DEPLOYMENT : m.LICENSE_UPLOAD_HELP}
						</p>
					</CardHeader>
					<CardContent className="flex flex-col gap-4">
						<div className="flex flex-col gap-2">
							<Label htmlFor="license-token" className="sr-only">
								{m.LICENSE_UPLOAD_TITLE}
							</Label>
							<Textarea
								id="license-token"
								value={token}
								onChange={(event) => setToken(event.target.value)}
								placeholder={m.LICENSE_UPLOAD_PLACEHOLDER}
								rows={5}
								spellCheck={false}
								autoComplete="off"
								disabled={managed || busy}
								className="font-mono text-xs"
							/>
							<input
								ref={fileInput}
								type="file"
								accept=".lic,text/plain"
								className="hidden"
								onChange={handleFile}
								disabled={managed || busy}
							/>
						</div>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<Button
								type="button"
								variant="outline"
								onClick={() => fileInput.current?.click()}
								disabled={managed || busy}
							>
								<FileUp className="mr-2 h-4 w-4" />
								{m.LICENSE_UPLOAD_FILE}
							</Button>
							<div className="flex flex-wrap items-center gap-2">
								{data.source === "upload" ? (
									<Button
										type="button"
										variant="outline"
										onClick={() => setConfirmRemove(true)}
										disabled={managed || busy}
										className="text-red-700 dark:text-red-300"
									>
										{isRemoving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
										{m.LICENSE_REMOVE}
									</Button>
								) : null}
								<Button type="button" onClick={handleUpload} disabled={managed || busy || !token.trim()}>
									{isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
									{m.LICENSE_UPLOAD_SUBMIT}
								</Button>
							</div>
						</div>
					</CardContent>
				</Card>
			) : null}

			{data.canManage ? (
				<LicenseRevocations
					status={data.revocations}
					busy={busy}
					onChanged={() => {
						reload();
						router.refresh();
					}}
				/>
			) : null}

			<AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{m.LICENSE_REMOVE_CONFIRM_TITLE}</AlertDialogTitle>
						<AlertDialogDescription>{m.LICENSE_REMOVE_CONFIRM}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.LICENSE_REMOVE_CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={handleRemove}>{m.LICENSE_REMOVE}</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

/**
 * SHIELD: licensing — this install's deployment id and the request to send
 * Shield360, so the licence issued comes back bound to this install. Nothing
 * is sent from here: the platform never calls home.
 */
function RegisterDeployment({ deploymentId: id, seatsUsed, currentLicenseId }: { deploymentId: string; seatsUsed: number | null; currentLicenseId: string | null }) {
	const m = getMessage();
	const request = m.LICENSE_REGISTER_REQUEST({ deploymentId: id, seatsUsed, currentLicenseId });
	const copy = async (text: string, done: string) => {
		try {
			await navigator.clipboard.writeText(text);
			toast.success(done);
		} catch {
			toast.error(m.LICENSE_REGISTER_COPY_FAILED);
		}
	};
	return (
		<Card>
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-base">
					<Fingerprint className="h-4 w-4" />
					{m.LICENSE_REGISTER_TITLE}
				</CardTitle>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.LICENSE_REGISTER_DESCRIPTION}</p>
			</CardHeader>
			<CardContent className="flex flex-col gap-3">
				<div className="flex flex-wrap items-center gap-2">
					<span className="text-sm text-stone-600 dark:text-stone-300">{m.LICENSE_REGISTER_ID_LABEL}</span>
					<code className="rounded-sm bg-stone-100 px-2 py-1 font-mono text-xs text-stone-900 dark:bg-stone-800 dark:text-stone-100">{id}</code>
					<Button size="sm" variant="outline" onClick={() => copy(id, m.LICENSE_REGISTER_ID_COPIED)} aria-label={m.LICENSE_REGISTER_COPY_ID}>
						<Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden />
						{m.LICENSE_REGISTER_COPY_ID}
					</Button>
				</div>
				<Textarea readOnly value={request} rows={6} className="font-mono text-xs" aria-label={m.LICENSE_REGISTER_REQUEST_LABEL} />
				<div>
					<Button size="sm" variant="outline" onClick={() => copy(request, m.LICENSE_REGISTER_REQUEST_COPIED)}>
						<Copy className="mr-1.5 h-3.5 w-3.5" aria-hidden />
						{m.LICENSE_REGISTER_COPY_REQUEST}
					</Button>
				</div>
			</CardContent>
		</Card>
	);
}
