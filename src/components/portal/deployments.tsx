"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Archive, Download, KeyRound, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { copyText, downloadText, portalApi, usePortalData } from "@/components/portal/api";
import { PORTAL_SELECT, PortalEmpty, PortalFailed, PortalField, PortalLoading, PortalPanel } from "@/components/portal/states";
import { DEPLOYMENT_ENVIRONMENTS, type PortalDeploymentView, type PortalLicenseView } from "@/lib/portal/types";

// SHIELD: customer portal — Deployments & licences: register an install by
// the deployment id it shows in Settings → Licence, archive one, generate a
// licence bound to it (on the customer's entitlement), and download past
// licences again. Owners and members alike.

const day = (iso: string) => iso.slice(0, 10);

const fileName = (deployment: PortalDeploymentView, license: PortalLicenseView) =>
	`${deployment.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "shield360"}-${day(license.createdAt)}.lic`;

function RegisterForm({ onRegistered }: { onRegistered: () => void }) {
	const m = getMessage();
	const [deploymentId, setDeploymentId] = useState("");
	const [name, setName] = useState("");
	const [environment, setEnvironment] = useState<string>("production");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await portalApi("/api/portal/deployments", { method: "POST", json: { deploymentId: deploymentId.trim(), name, environment } });
			setDeploymentId("");
			setName("");
			toast.success(m.PORTAL_DEPLOYMENT_REGISTERED);
			onRegistered();
		} catch (err) {
			setError(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<form onSubmit={submit} className="grid grid-cols-1 gap-3 md:grid-cols-4" noValidate>
			<PortalField label={m.PORTAL_DEPLOYMENT_ID_LABEL} htmlFor="portal-deployment-id" help={m.PORTAL_DEPLOYMENT_ID_HELP}>
				<Input id="portal-deployment-id" className="font-mono" value={deploymentId} onChange={(e) => setDeploymentId(e.target.value)} />
			</PortalField>
			<PortalField label={m.PORTAL_DEPLOYMENT_NAME_LABEL} htmlFor="portal-deployment-name">
				<Input id="portal-deployment-name" value={name} onChange={(e) => setName(e.target.value)} />
			</PortalField>
			<PortalField label={m.PORTAL_DEPLOYMENT_ENVIRONMENT_LABEL} htmlFor="portal-deployment-env">
				<select id="portal-deployment-env" className={PORTAL_SELECT} value={environment} onChange={(e) => setEnvironment(e.target.value)}>
					{DEPLOYMENT_ENVIRONMENTS.map((env) => (
						<option key={env} value={env}>
							{m.PORTAL_ENVIRONMENT(env)}
						</option>
					))}
				</select>
			</PortalField>
			<div className="flex items-end">
				<Button type="submit" disabled={busy || !deploymentId.trim() || !name.trim()}>
					<Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
					{busy ? m.PORTAL_WORKING : m.PORTAL_DEPLOYMENT_REGISTER}
				</Button>
			</div>
			{error ? (
				<div className="md:col-span-4">
					<PortalFailed message={error} />
				</div>
			) : null}
		</form>
	);
}

function Licenses({ deployment }: { deployment: PortalDeploymentView }) {
	const m = getMessage();
	const [load, reload] = usePortalData<PortalLicenseView[]>(`/api/portal/deployments/${encodeURIComponent(deployment.id)}/licenses`);
	const [busy, setBusy] = useState(false);
	const [issued, setIssued] = useState<{ license: PortalLicenseView; token: string } | null>(null);
	const [error, setError] = useState<string | null>(null);

	const generate = async () => {
		setBusy(true);
		setError(null);
		try {
			const result = await portalApi<{ license: PortalLicenseView; token: string }>(`/api/portal/deployments/${encodeURIComponent(deployment.id)}/licenses`, { method: "POST", json: {} });
			setIssued(result);
			reload();
		} catch (err) {
			setError(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const downloadAgain = async (license: PortalLicenseView) => {
		try {
			const found = await portalApi<{ token: string }>(`/api/portal/licenses/${encodeURIComponent(license.id)}`);
			downloadText(found.token, fileName(deployment, license));
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
		}
	};

	return (
		<div className="mt-3 flex flex-col gap-3 border-t border-stone-200 pt-3 dark:border-stone-800">
			{deployment.archivedAt ? null : (
				<div>
					<Button size="sm" onClick={generate} disabled={busy}>
						<KeyRound className="mr-1.5 h-3.5 w-3.5" aria-hidden />
						{busy ? m.PORTAL_WORKING : m.PORTAL_LICENSE_GENERATE}
					</Button>
				</div>
			)}
			{error ? <PortalFailed message={error} /> : null}
			{issued ? (
				<div className="flex flex-col gap-2 rounded-md border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/30">
					<p className="text-sm text-emerald-900 dark:text-emerald-200">{m.PORTAL_LICENSE_ISSUED(issued.license.licenseId, day(issued.license.expiresAt))}</p>
					<Textarea readOnly rows={4} className="font-mono text-xs" value={issued.token} aria-label={m.PORTAL_LICENSE_TOKEN_LABEL} onFocus={(e) => e.currentTarget.select()} />
					<div className="flex gap-2">
						<Button
							size="sm"
							variant="outline"
							onClick={async () => {
								if (await copyText(issued.token)) toast.success(m.PORTAL_COPIED);
								else toast.error(m.PORTAL_COPY_FAILED);
							}}
						>
							{m.PORTAL_COPY}
						</Button>
						<Button size="sm" variant="outline" onClick={() => downloadText(issued.token, fileName(deployment, issued.license))}>
							<Download className="mr-1.5 h-3.5 w-3.5" aria-hidden />
							{m.PORTAL_LICENSE_DOWNLOAD}
						</Button>
					</div>
				</div>
			) : null}
			{load.state === "loading" ? (
				<PortalLoading label={m.PORTAL_LICENSES_LOADING} />
			) : load.state === "error" ? (
				<PortalFailed message={load.message} onRetry={reload} />
			) : !load.data.length ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.PORTAL_LICENSES_EMPTY}</p>
			) : (
				<table className="w-full text-left text-sm">
					<thead className="text-xs text-stone-500 dark:text-stone-400">
						<tr>
							<th className="py-1 pr-3 font-medium">{m.PORTAL_LICENSE_ID}</th>
							<th className="py-1 pr-3 font-medium">{m.PORTAL_LICENSE_ISSUED_ON}</th>
							<th className="py-1 pr-3 font-medium">{m.PORTAL_LICENSE_EXPIRES}</th>
							<th className="py-1 pr-3 font-medium">{m.PORTAL_LICENSE_STATUS}</th>
							<th className="py-1 font-medium">
								<span className="sr-only">{m.PORTAL_LICENSE_DOWNLOAD}</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{load.data.map((license) => (
							<tr key={license.id} className="border-t border-stone-100 dark:border-stone-800">
								<td className="py-1.5 pr-3 font-mono text-xs">{license.licenseId}</td>
								<td className="py-1.5 pr-3">{day(license.createdAt)}</td>
								<td className="py-1.5 pr-3">{day(license.expiresAt)}</td>
								<td className="py-1.5 pr-3">
									{m.PORTAL_LICENSE_STATE(license.status)}
									{license.trial ? ` · ${m.LICENSE_TRIAL_ENDS(day(license.expiresAt))}` : ""}
								</td>
								<td className="py-1.5 text-right">
									<Button size="sm" variant="ghost" onClick={() => downloadAgain(license)}>
										<Download className="h-3.5 w-3.5" aria-hidden />
										<span className="sr-only">{m.PORTAL_LICENSE_DOWNLOAD}</span>
									</Button>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
		</div>
	);
}

export default function PortalDeployments() {
	const m = getMessage();
	const [load, reload] = usePortalData<PortalDeploymentView[]>("/api/portal/deployments");
	const [open, setOpen] = useState<string | null>(null);

	const archive = async (deployment: PortalDeploymentView) => {
		if (!window.confirm(m.PORTAL_DEPLOYMENT_ARCHIVE_CONFIRM(deployment.name))) return;
		try {
			await portalApi(`/api/portal/deployments/${encodeURIComponent(deployment.id)}/archive`, { method: "POST" });
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
		}
	};

	return (
		<>
			<div>
				<h1 className="text-2xl font-semibold text-stone-900 dark:text-stone-100">{m.PORTAL_NAV_DEPLOYMENTS}</h1>
				<p className="mt-1 text-sm text-stone-600 dark:text-stone-400">{m.PORTAL_DEPLOYMENTS_DESCRIPTION}</p>
			</div>
			<PortalPanel title={m.PORTAL_DEPLOYMENT_REGISTER_TITLE} description={m.PORTAL_DEPLOYMENT_REGISTER_DESCRIPTION}>
				<RegisterForm onRegistered={reload} />
			</PortalPanel>
			<PortalPanel title={m.PORTAL_DEPLOYMENTS_LIST_TITLE}>
				{load.state === "loading" ? (
					<PortalLoading />
				) : load.state === "error" ? (
					<PortalFailed message={load.message} onRetry={reload} />
				) : !load.data.length ? (
					<PortalEmpty>{m.PORTAL_DEPLOYMENTS_EMPTY}</PortalEmpty>
				) : (
					<ul className="flex flex-col gap-3">
						{load.data.map((deployment) => (
							<li key={deployment.id} className="rounded-md border border-stone-200 p-4 dark:border-stone-800">
								<div className="flex flex-wrap items-start justify-between gap-3">
									<div>
										<div className="text-sm font-semibold text-stone-900 dark:text-stone-100">
											{deployment.name}
											{deployment.archivedAt ? <span className="ml-2 text-xs font-normal text-stone-500">{m.PORTAL_DEPLOYMENT_ARCHIVED_BADGE}</span> : null}
										</div>
										<div className="mt-0.5 font-mono text-xs text-stone-500 dark:text-stone-400">{deployment.deploymentId}</div>
										<div className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">
											{m.PORTAL_ENVIRONMENT(deployment.environment)} · {m.PORTAL_DEPLOYMENT_LICENSES(deployment.licenseCount)}
											{deployment.latestLicense ? ` · ${m.PORTAL_LICENSE_EXPIRES} ${day(deployment.latestLicense.expiresAt)}` : ""}
										</div>
									</div>
									<div className="flex gap-2">
										<Button size="sm" variant="outline" onClick={() => setOpen(open === deployment.id ? null : deployment.id)} aria-expanded={open === deployment.id}>
											{open === deployment.id ? m.PORTAL_HIDE_LICENSES : m.PORTAL_SHOW_LICENSES}
										</Button>
										{deployment.archivedAt ? null : (
											<Button size="sm" variant="outline" onClick={() => archive(deployment)}>
												<Archive className="mr-1.5 h-3.5 w-3.5" aria-hidden />
												{m.PORTAL_DEPLOYMENT_ARCHIVE}
											</Button>
										)}
									</div>
								</div>
								{open === deployment.id ? <Licenses deployment={deployment} /> : null}
							</li>
						))}
					</ul>
				)}
			</PortalPanel>
		</>
	);
}
