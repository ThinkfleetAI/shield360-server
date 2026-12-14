"use client";

// SHIELD: cloud metrics — the connection dialog, for adding a connection and
// for editing one (prefilled). Four steps: the cloud (and where it reads),
// the services and how often, access (the copyable least-privilege setup:
// AWS role with this connection's external ID, Azure service principal,
// Google service account), then test, estimate and start pulling.
//
// A connection is created paused as soon as it can be: AWS when the services
// are chosen (the trust policy needs its external ID), Azure and Google Cloud
// when their credentials are entered. Secrets are sent once and never shown;
// the server checks every change (connector.manage), this dialog only asks.

import { useMemo, useRef, useState } from "react";
import { Check, X } from "lucide-react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { TextArea } from "@/components/base/textarea/textarea";
import CodeBlock from "@/components/common/code-block";
import { alertsApi } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { CLOUDS, DEFAULT_SYNC_MINUTES, LIMITS, defaultServices, listOf, type Cloud, type Estimate } from "@/lib/platform/cloud-metrics/catalog";
import type { ConnectionView } from "@/lib/platform/cloud-metrics/crud";
import { logGroupEntries, parseLogGroup, type LogGroupRef } from "@/lib/platform/cloud-metrics/log-groups";
import { awsCliCommands, awsLogsPermissionPolicy, awsPermissionPolicy, awsTrustPolicy, azureCliCommands, gcpCliCommands } from "@/lib/platform/cloud-metrics/setup";
import { fixesOf, servicesOf } from "@/lib/platform/cloud-metrics/status";
import { API, CloudMark, EstimateView, FixCard, HINT, LABEL, RegionPicker, ServicePicker, SyncPicker } from "./parts";

export const STEPS = ["cloud", "services", "access", "finish"] as const;
export type Step = (typeof STEPS)[number];

type Form = {
	cloud: Cloud;
	name: string;
	regions: string[];
	subscriptions: string;
	projects: string;
	services: string[];
	syncMinutes: string;
	roleArn: string;
	accessKeyId: string;
	secretAccessKey: string;
	logGroups: string;
	tenantId: string;
	clientId: string;
	clientSecret: string;
	serviceAccountKey: string;
};

function formOf(c: ConnectionView | null, cloud: Cloud = "aws"): Form {
	const s = c?.settings || {};
	return {
		cloud: c?.cloud || cloud,
		name: c?.name || "",
		regions: c ? listOf(s.regions) : ["us-east-1"],
		subscriptions: listOf(s.subscriptions).join(", "),
		projects: listOf(s.projects).join(", "),
		services: c ? servicesOf(c) : defaultServices(cloud),
		syncMinutes: s.syncMinutes || String(DEFAULT_SYNC_MINUTES),
		roleArn: s.roleArn || "",
		accessKeyId: s.accessKeyId || "",
		secretAccessKey: "",
		logGroups: s.logGroups || "",
		tenantId: s.tenantId || "",
		clientId: s.clientId || "",
		clientSecret: "",
		serviceAccountKey: "",
	};
}

/** The settings a save sends: only what this cloud has, and the role once the connection exists. */
function settingsOf(f: Form, exists: boolean): Record<string, string> {
	const out: Record<string, string> = { services: f.services.join(","), syncMinutes: f.syncMinutes };
	if (f.cloud === "aws") {
		out.regions = f.regions.join(",");
		if (exists) {
			if (f.roleArn.trim()) out.roleArn = f.roleArn.trim();
			if (f.accessKeyId.trim()) out.accessKeyId = f.accessKeyId.trim();
			out.logGroups = logGroupEntries(f.logGroups).join(",");
		}
	}
	if (f.cloud === "azure") Object.assign(out, { tenantId: f.tenantId.trim(), clientId: f.clientId.trim(), subscriptions: listOf(f.subscriptions).join(",") });
	if (f.cloud === "gcp") out.projects = listOf(f.projects).join(",");
	return out;
}

function credentialsOf(f: Form): Record<string, string> {
	if (f.cloud === "aws") return f.secretAccessKey ? { secretAccessKey: f.secretAccessKey } : {};
	if (f.cloud === "azure") return f.clientSecret ? { clientSecret: f.clientSecret } : {};
	return f.serviceAccountKey ? { serviceAccountKey: f.serviceAccountKey } : {};
}

const sameForm = (a: Form, b: Form) => JSON.stringify(a) === JSON.stringify(b);

function Stepper({ step, reached, onPick }: { step: Step; reached: number; onPick: ((s: Step) => void) | null }) {
	const m = getMessage();
	return (
		<ol className="flex flex-wrap items-center gap-x-2 gap-y-1" aria-label={m.CLOUD_METRICS_STEPS}>
			{STEPS.map((s, i) => {
				const current = s === step;
				const done = !current && i <= reached;
				const pickable = !!onPick && i <= reached && !current;
				const dot = (
					<span
						className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
							current ? "bg-brand-solid text-primary_on-brand" : done ? "bg-brand-secondary text-brand-secondary" : "bg-bg-secondary text-tertiary"
						}`}
					>
						{done && !current ? <Check aria-hidden="true" className="size-3.5" /> : i + 1}
					</span>
				);
				return (
					<li key={s} className="flex items-center gap-2" aria-current={current ? "step" : undefined}>
						{pickable ? (
							<button type="button" onClick={() => onPick?.(s)} className="flex items-center gap-2 rounded-md text-sm text-text-secondary outline-focus-ring hover:text-text-primary focus-visible:outline-2">
								{dot}
								{m.CLOUD_METRICS_STEP_LABEL[s]}
							</button>
						) : (
							<span className={`flex items-center gap-2 text-sm ${current ? "font-semibold text-text-primary" : "text-tertiary"}`}>
								{dot}
								{m.CLOUD_METRICS_STEP_LABEL[s]}
							</span>
						)}
						{i < STEPS.length - 1 ? <span aria-hidden="true" className="h-px w-6 bg-border-secondary" /> : null}
					</li>
				);
			})}
		</ol>
	);
}

function Numbered({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
	return (
		<section className="flex gap-3">
			<span aria-hidden="true" className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-bg-secondary text-[11px] font-semibold text-text-secondary">
				{n}
			</span>
			<div className="flex min-w-0 flex-1 flex-col gap-2">
				<h3 className="text-sm font-semibold text-text-primary">{title}</h3>
				{children}
			</div>
		</section>
	);
}

export default function ConnectionDialog({
	connection,
	initialStep,
	initialCloud,
	awsPrincipalArn,
	onSaved,
	onClose,
}: {
	connection: ConnectionView | null;
	initialStep?: Step;
	/** A new connection's cloud, when the person picked one before opening the dialog. */
	initialCloud?: Cloud;
	awsPrincipalArn: string | null;
	/** Every save, so the page shows the connection as it now is. */
	onSaved: (connection: ConnectionView) => void;
	onClose: () => void;
}) {
	const m = getMessage();
	const editing = !!connection;
	const [saved, setSaved] = useState<ConnectionView | null>(connection);
	const [form, setForm] = useState<Form>(() => formOf(connection, initialCloud));
	const persisted = useRef<Form | null>(connection ? formOf(connection) : null);
	const [step, setStep] = useState<Step>(initialStep || "cloud");
	const [reached, setReached] = useState(editing ? STEPS.length - 1 : STEPS.indexOf(initialStep || "cloud"));
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState("");
	const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
	const [estimate, setEstimate] = useState<{ estimate: Estimate; errors: string[] } | null>(null);

	const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
	const pickCloud = (cloud: Cloud) => setForm((f) => ({ ...formOf(null, cloud), name: f.name }));
	const cloud = form.cloud;
	const dirty = !persisted.current || !sameForm(form, persisted.current);
	const groupRefs = useMemo(
		() =>
			logGroupEntries(form.logGroups)
				.map(parseLogGroup)
				.filter((g): g is LogGroupRef => !!g),
		[form.logGroups]
	);

	const run = async <T,>(key: string, work: () => Promise<T>): Promise<T | null> => {
		setBusy(key);
		setError("");
		try {
			return await work();
		} catch (err) {
			setError(err instanceof Error ? err.message : m.CLOUD_METRICS_REQUEST_FAILED);
			return null;
		} finally {
			setBusy(null);
		}
	};

	/** Create the connection (paused) or save what changed; returns it as the server now has it. */
	const persist = async (): Promise<ConnectionView> => {
		if (saved && !dirty) return saved;
		const name = form.name.trim() || m.CLOUD_METRICS_DEFAULT_NAME[cloud];
		const credentials = credentialsOf(form);
		const next = saved
			? await alertsApi<ConnectionView>(`${API}/${encodeURIComponent(saved.id)}`, {
					method: "PATCH",
					body: JSON.stringify({ name, settings: settingsOf(form, true), ...(Object.keys(credentials).length ? { credentials } : {}) }),
				})
			: await alertsApi<ConnectionView>(API, { method: "POST", body: JSON.stringify({ cloud, name, settings: settingsOf(form, false), credentials }) });
		const clean = { ...form, name, secretAccessKey: "", clientSecret: "", serviceAccountKey: "" };
		setForm(clean);
		persisted.current = clean;
		setSaved(next);
		onSaved(next);
		return next;
	};

	const go = (next: Step) => {
		setStep(next);
		setReached((r) => Math.max(r, STEPS.indexOf(next)));
		setError("");
	};

	const nextFrom: Record<Step, () => Promise<void>> = {
		cloud: async () => go("services"),
		services: async () => {
			// AWS: the trust policy on the next step names this connection's external ID, so create it now.
			if (cloud === "aws" || saved) {
				if (await run("next", persist)) go("access");
			} else go("access");
		},
		access: async () => {
			if (await run("next", persist)) go("finish");
		},
		finish: async () => undefined,
	};

	const canNext: Record<Step, boolean> = {
		cloud:
			cloud === "aws"
				? form.regions.length > 0
				: cloud === "azure"
					? listOf(form.subscriptions).length > 0 && listOf(form.subscriptions).length <= LIMITS.subscriptions
					: listOf(form.projects).length > 0 && listOf(form.projects).length <= LIMITS.projects,
		services: form.services.length > 0,
		access:
			cloud === "aws"
				? !!form.roleArn.trim()
				: cloud === "azure"
					? !!form.tenantId.trim() && !!form.clientId.trim() && (!!form.clientSecret || !!saved?.secrets.clientSecret)
					: !!form.serviceAccountKey.trim() || !!saved?.secrets.serviceAccountKey,
		finish: true,
	};

	const runTest = () =>
		run("test", async () => {
			const c = await persist();
			setTest(await alertsApi<{ ok: boolean; message: string }>(`${API}/${encodeURIComponent(c.id)}/test`, { method: "POST", body: "{}" }));
		});
	const runEstimate = () =>
		run("estimate", async () => {
			const c = await persist();
			const r = await alertsApi<{ ok: boolean; estimate?: Estimate; errors: string[]; message?: string }>(`${API}/${encodeURIComponent(c.id)}/estimate`, { method: "POST", body: "{}" });
			if (!r.ok || !r.estimate) throw new Error(r.message || m.CLOUD_METRICS_REQUEST_FAILED);
			setEstimate({ estimate: r.estimate, errors: r.errors });
		});
	const finish = (enable: boolean) =>
		run("finish", async () => {
			const c = await persist();
			if (enable !== c.enabled) onSaved(await alertsApi<ConnectionView>(`${API}/${encodeURIComponent(c.id)}`, { method: "PATCH", body: JSON.stringify({ enabled: enable }) }));
			onClose();
		});
	const saveAndClose = () =>
		run("save", async () => {
			await persist();
			onClose();
		});

	const testFix = test && !test.ok && saved ? fixesOf({ ...saved, lastPull: { ok: false, message: test.message, errors: [] } }, { principalArn: awsPrincipalArn })[0] : null;
	const title = editing ? m.CLOUD_METRICS_EDIT_TITLE(connection!.name) : m.CLOUD_METRICS_ADD;
	const at = STEPS.indexOf(step);

	return (
		<ModalOverlay isOpen isDismissable={false} onOpenChange={(open) => (open ? undefined : onClose())} className="fixed inset-0 z-50 flex min-h-dvh items-start justify-center overflow-y-auto bg-overlay/70 p-4 sm:items-center">
			<Modal className="w-full max-w-3xl rounded-xl bg-bg-primary shadow-xl ring-1 ring-border-secondary">
				<Dialog aria-label={title} className="flex max-h-[calc(100dvh-2rem)] flex-col outline-hidden" data-testid="cloud-connection-dialog">
					<header className="flex flex-col gap-4 border-b border-border-secondary px-6 pt-5 pb-4">
						<div className="flex items-start justify-between gap-3">
							<div className="flex flex-col gap-0.5">
								<Heading slot="title" className="text-lg font-semibold text-text-primary">
									{title}
								</Heading>
								<p className="text-sm text-tertiary">{m.CLOUD_METRICS_DIALOG_SUBTITLE}</p>
							</div>
							<Button size="sm" color="tertiary" iconLeading={X} aria-label={m.CLOUD_METRICS_CLOSE} onPress={onClose} />
						</div>
						<Stepper step={step} reached={reached} onPick={saved ? go : (s) => STEPS.indexOf(s) < at && go(s)} />
					</header>

					<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
						{step === "cloud" ? (
							<>
								<div role="radiogroup" aria-label={m.CLOUD_METRICS_PICK_CLOUD} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
									{CLOUDS.map((c) => {
										const on = cloud === c;
										return (
											<button
												key={c}
												type="button"
												role="radio"
												aria-checked={on}
												disabled={!!saved && !on}
												onClick={() => !saved && pickCloud(c)}
												className={`flex items-start gap-3 rounded-xl p-3 text-left ring-1 outline-focus-ring transition focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 ${
													on ? "bg-brand-primary ring-2 ring-brand" : "ring-border-secondary hover:bg-primary_hover"
												}`}
											>
												<CloudMark cloud={c} />
												<span className="flex min-w-0 flex-col">
													<span className="text-sm font-semibold text-text-primary">{m.CLOUD_METRICS_CLOUD_NAMES[c]}</span>
													<span className="text-xs text-tertiary">{m.CLOUD_METRICS_CLOUD_SOURCES[c]}</span>
												</span>
											</button>
										);
									})}
								</div>
								<Input label={m.CLOUD_METRICS_NAME} placeholder={m.CLOUD_METRICS_DEFAULT_NAME[cloud]} value={form.name} onChange={(v) => set("name", v)} size="sm" hint={m.CLOUD_METRICS_NAME_HINT} />
								{cloud === "aws" ? <RegionPicker value={form.regions} onChange={(v) => set("regions", v)} /> : null}
								{cloud === "azure" ? (
									<Input label={m.CLOUD_METRICS_AZURE_SUBSCRIPTIONS} hint={m.CLOUD_METRICS_COMMA_LIST(LIMITS.subscriptions)} value={form.subscriptions} onChange={(v) => set("subscriptions", v)} size="sm" isRequired />
								) : null}
								{cloud === "gcp" ? <Input label={m.CLOUD_METRICS_GCP_PROJECTS} hint={m.CLOUD_METRICS_COMMA_LIST(LIMITS.projects)} value={form.projects} onChange={(v) => set("projects", v)} size="sm" isRequired /> : null}
							</>
						) : null}

						{step === "services" ? (
							<>
								<ServicePicker cloud={cloud} value={form.services} onChange={(v) => set("services", v)} />
								<SyncPicker value={form.syncMinutes} onChange={(v) => set("syncMinutes", v)} />
								{cloud === "aws" && !saved ? <p className={HINT}>{m.CLOUD_METRICS_AWS_CREATE_NOTE}</p> : null}
							</>
						) : null}

						{step === "access" && cloud === "aws" ? (
							saved ? (
								<>
									<Numbered n={1} title={m.CLOUD_METRICS_AWS_TRUST_TITLE}>
										<p className={HINT}>{m.CLOUD_METRICS_AWS_TRUST_BODY}</p>
										{awsPrincipalArn ? (
											<CodeBlock className="text-xs" language="json" code={awsTrustPolicy(awsPrincipalArn, saved.settings.externalId || "")} />
										) : (
											<p className="text-xs text-warning-primary">{m.CLOUD_METRICS_AWS_PRINCIPAL_MISSING}</p>
										)}
									</Numbered>
									<Numbered n={2} title={m.CLOUD_METRICS_AWS_PERMISSIONS_TITLE}>
										<p className={HINT}>{m.CLOUD_METRICS_AWS_PERMISSIONS_BODY}</p>
										<CodeBlock className="text-xs" language="json" code={awsPermissionPolicy()} />
									</Numbered>
									<Numbered n={3} title={m.CLOUD_METRICS_AWS_CLI_TITLE}>
										<p className={HINT}>{m.CLOUD_METRICS_AWS_CLI_BODY}</p>
										<CodeBlock className="text-xs" language="bash" code={awsCliCommands()} />
									</Numbered>
									<Numbered n={4} title={m.CLOUD_METRICS_AWS_ARN_TITLE}>
										<Input
											label={m.CLOUD_METRICS_AWS_ROLE_ARN}
											placeholder="arn:aws:iam::123456789012:role/Shield360CloudMetrics"
											value={form.roleArn}
											onChange={(v) => set("roleArn", v)}
											size="sm"
											isRequired
										/>
										<details className="rounded-lg p-3 ring-1 ring-border-secondary">
											<summary className={`cursor-pointer ${LABEL}`}>{m.CLOUD_METRICS_AWS_KEY_SUMMARY}</summary>
											<div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
												<Input label={m.CLOUD_METRICS_AWS_KEY_ID} hint={m.CLOUD_METRICS_AWS_KEY_HINT} value={form.accessKeyId} onChange={(v) => set("accessKeyId", v)} size="sm" />
												<Input
													label={m.CLOUD_METRICS_AWS_SECRET_KEY}
													hint={saved.secrets.secretAccessKey ? m.CLOUD_METRICS_SECRET_STORED : m.CLOUD_METRICS_SECRET_HINT}
													type="password"
													value={form.secretAccessKey}
													onChange={(v) => set("secretAccessKey", v)}
													size="sm"
												/>
											</div>
										</details>
										<details className="rounded-lg p-3 ring-1 ring-border-secondary" open={!!form.logGroups}>
											<summary className={`cursor-pointer ${LABEL}`}>{m.CLOUD_METRICS_LOGS_SUMMARY}</summary>
											<div className="mt-3 flex flex-col gap-2">
												<Input label={m.CLOUD_LOG_GROUPS_LABEL} hint={m.CLOUD_LOG_GROUPS_HELP} placeholder="/aws/lambda/checkout, eu-west-1:/ecs/payments" value={form.logGroups} onChange={(v) => set("logGroups", v)} size="sm" />
												{groupRefs.length ? (
													<>
														<p className={HINT}>{m.CLOUD_LOG_GROUPS_POLICY}</p>
														<CodeBlock className="text-xs" language="json" code={awsLogsPermissionPolicy(groupRefs)} />
													</>
												) : null}
											</div>
										</details>
									</Numbered>
								</>
							) : (
								<p className={HINT}>{m.CLOUD_METRICS_AWS_CREATE_NOTE}</p>
							)
						) : null}

						{step === "access" && cloud === "azure" ? (
							<>
								<Numbered n={1} title={m.CLOUD_METRICS_AZURE_STEP_SP}>
									<CodeBlock className="text-xs" language="bash" code={azureCliCommands(listOf(form.subscriptions))} />
									<p className={HINT}>{m.CLOUD_METRICS_AZURE_STEP_SP_OUTPUT}</p>
								</Numbered>
								<Numbered n={2} title={m.CLOUD_METRICS_AZURE_ENTER}>
									<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
										<Input label={m.CLOUD_METRICS_AZURE_TENANT} value={form.tenantId} onChange={(v) => set("tenantId", v)} size="sm" isRequired />
										<Input label={m.CLOUD_METRICS_AZURE_CLIENT} value={form.clientId} onChange={(v) => set("clientId", v)} size="sm" isRequired />
										<Input
											label={m.CLOUD_METRICS_AZURE_SECRET}
											hint={saved?.secrets.clientSecret ? m.CLOUD_METRICS_SECRET_STORED : m.CLOUD_METRICS_SECRET_HINT}
											type="password"
											value={form.clientSecret}
											onChange={(v) => set("clientSecret", v)}
											size="sm"
											isRequired={!saved?.secrets.clientSecret}
										/>
									</div>
								</Numbered>
							</>
						) : null}

						{step === "access" && cloud === "gcp" ? (
							<>
								<Numbered n={1} title={m.CLOUD_METRICS_GCP_STEP_SA}>
									<CodeBlock className="text-xs" language="bash" code={gcpCliCommands(listOf(form.projects))} />
								</Numbered>
								<Numbered n={2} title={m.CLOUD_METRICS_GCP_ENTER}>
									<TextArea
										label={m.CLOUD_METRICS_GCP_KEY}
										hint={saved?.secrets.serviceAccountKey ? m.CLOUD_METRICS_SECRET_STORED : m.CLOUD_METRICS_SECRET_HINT}
										value={form.serviceAccountKey}
										onChange={(v) => set("serviceAccountKey", v)}
										rows={4}
										isRequired={!saved?.secrets.serviceAccountKey}
									/>
								</Numbered>
							</>
						) : null}

						{step === "finish" && saved ? (
							<>
								<dl className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-lg bg-bg-secondary p-4 text-sm sm:grid-cols-2">
									<div>
										<dt className={HINT}>{m.CLOUD_METRICS_NAME}</dt>
										<dd className="text-text-primary">{form.name || m.CLOUD_METRICS_DEFAULT_NAME[cloud]}</dd>
									</div>
									<div>
										<dt className={HINT}>{m.CLOUD_METRICS_PICK_CLOUD}</dt>
										<dd className="text-text-primary">{m.CLOUD_METRICS_CLOUD_NAMES[cloud]}</dd>
									</div>
									<div>
										<dt className={HINT}>{m.CLOUD_METRICS_SERVICES}</dt>
										<dd className="text-text-primary">{m.CLOUD_METRICS_SERVICE_COUNT(form.services.length)}</dd>
									</div>
									<div>
										<dt className={HINT}>{m.CLOUD_METRICS_SYNC}</dt>
										<dd className="text-text-primary">{m.CLOUD_METRICS_SYNC_EVERY(Number(form.syncMinutes))}</dd>
									</div>
								</dl>
								<div className="flex flex-col gap-2">
									<div className="flex flex-wrap items-center gap-2">
										<Button size="sm" color="secondary" isLoading={busy === "test"} isDisabled={!!busy} onPress={runTest}>
											{m.CLOUD_METRICS_TEST}
										</Button>
										<Button size="sm" color="secondary" isLoading={busy === "estimate"} isDisabled={!!busy} onPress={runEstimate}>
											{m.CLOUD_METRICS_ESTIMATE}
										</Button>
									</div>
									<p className={HINT}>{m.CLOUD_METRICS_TEST_HINT}</p>
								</div>
								{test?.ok ? (
									<p role="status" className="flex items-center gap-2 rounded-lg bg-success-primary p-3 text-sm text-success-primary">
										<Check aria-hidden="true" className="size-4" />
										{m.CLOUD_METRICS_TEST_OK(test.message)}
									</p>
								) : null}
								{testFix ? <FixCard fix={testFix} /> : null}
								{estimate ? <EstimateView cloud={cloud} estimate={estimate.estimate} errors={estimate.errors} /> : null}
							</>
						) : null}
					</div>

					<footer className="flex flex-col gap-3 border-t border-border-secondary px-6 py-4">
						{error ? (
							<p role="alert" className="text-sm text-error-primary">
								{error}
							</p>
						) : null}
						<div className="flex flex-wrap items-center justify-between gap-2">
							<div>
								{at > 0 ? (
									<Button size="sm" color="secondary" isDisabled={!!busy} onPress={() => go(STEPS[at - 1])}>
										{m.CLOUD_METRICS_BACK}
									</Button>
								) : (
									<Button size="sm" color="secondary" onPress={onClose}>
										{m.CLOUD_METRICS_CANCEL}
									</Button>
								)}
							</div>
							<div className="flex flex-wrap items-center gap-2">
								{editing && step !== "finish" ? (
									<Button size="sm" color="secondary" isLoading={busy === "save"} isDisabled={!!busy || !dirty} onPress={saveAndClose}>
										{m.CLOUD_METRICS_SAVE_CLOSE}
									</Button>
								) : null}
								{step !== "finish" ? (
									<Button size="sm" color="primary" isLoading={busy === "next"} isDisabled={!!busy || !canNext[step]} onPress={() => void nextFrom[step]()}>
										{(step === "services" && cloud === "aws" && !saved) || (step === "access" && !saved) ? m.CLOUD_METRICS_CREATE_CONTINUE : m.CLOUD_METRICS_NEXT}
									</Button>
								) : saved?.enabled ? (
									<Button size="sm" color="primary" isLoading={busy === "finish"} isDisabled={!!busy} onPress={() => void finish(true)}>
										{m.CLOUD_METRICS_SAVE_CLOSE}
									</Button>
								) : (
									<>
										<Button size="sm" color="secondary" isLoading={busy === "finish"} isDisabled={!!busy} onPress={() => void finish(false)}>
											{m.CLOUD_METRICS_KEEP_PAUSED}
										</Button>
										<Button size="sm" color="primary" isLoading={busy === "finish"} isDisabled={!!busy} onPress={() => void finish(true)}>
											{m.CLOUD_METRICS_START}
										</Button>
									</>
								)}
							</div>
						</div>
					</footer>
				</Dialog>
			</Modal>
		</ModalOverlay>
	);
}
