"use client";

/**
 * SHIELD: the AI proxy panel on the collector setup screen, beside the
 * browser extension's. It lists the proxies connected to this environment
 * (GET /api/collector/proxies), summarises the parts of the collection policy
 * they enforce, and gives the commands that set one up on a machine or in a
 * container and point apps at it. The install key only fills in while it is
 * shown once after creating or rotating it; an access token is generated in
 * the browser and never sent anywhere.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, KeyRound, Loader2, Network, RotateCw, Trash2 } from "lucide-react";
import copy from "copy-to-clipboard";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyBlock, Notice } from "@/components/(playground)/collector/extension-policy";
import HostedProxySetup from "@/components/(playground)/collector/hosted-proxy-setup";
import ProxyMdm from "@/components/(playground)/collector/proxy-mdm";
import getMessage from "@/constants/messages";
import { POLICY_LINKS } from "@/lib/platform/collector/policy-links";
import { AI_TOOLS_DEFAULT, type AiGuardAction, type AiGuardKinds, type AiTools } from "@/lib/platform/collector/ai-guard";
import {
	buildCommand,
	COLLECTOR_POLICY_SAVED_EVENT,
	INSTALL_COMMAND,
	kubernetesManifest,
	STATUS_COMMAND,
	appSnippets,
	composeSnippet,
	dockerRunCommand,
	enrolCommand,
	generateAccessToken,
	kubernetesSecretCommand,
	type ProxyListResponse,
	type ProxyMode,
	type ProxyOs,
	type ProxyRow,
} from "@/lib/platform/collector/proxy-setup";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { formatDateTime } from "@/utils/date";

export type ProxyCliTarget = {
	os: "darwin" | "linux" | "windows";
	file: string;
	label: string;
	url: string;
	installer?: boolean;
};

/** SHIELD: the parts of the collection policy the proxy enforces. */
export type ProxyPolicySummary = {
	aiGuard: AiGuardAction;
	aiGuardKinds: AiGuardKinds;
	aiTools: AiTools;
	guardFailClosed: boolean;
	/** SHIELD: central policy — the AI proxy's own actions, when the platform names them. */
	proxyGuard?: AiGuardAction;
	proxyGuardKinds?: AiGuardKinds;
};

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const SECTION_TITLE = "text-xs font-semibold text-stone-800 dark:text-stone-200";
const OS_LIST: ProxyOs[] = ["macos", "linux", "windows"];

const STATUS_VARIANT: Record<ProxyRow["status"], "secondary" | "outline" | "destructive"> = {
	active: "secondary",
	stale: "outline",
	never: "outline",
	revoked: "destructive",
};

function when(value: string | null) {
	const m = getMessage();
	return value ? formatDateTime(value, undefined, m.PROXY_SETUP_NEVER) : m.PROXY_SETUP_NEVER;
}

function ConnectedProxies({
	list,
	isLoading,
	error,
	reload,
}: {
	list: ProxyListResponse | null;
	isLoading: boolean;
	error: unknown;
	reload: () => void;
}) {
	const m = getMessage();
	const { fireRequest: revoke } = useFetchWrapper();

	const handleRevoke = (row: ProxyRow) => {
		toast.loading(m.SAVING, { id: "proxy-revoke" });
		revoke({
			requestType: "DELETE",
			url: `/api/collector/devices/${row.id}`,
			successCb: () => {
				toast.success(m.PROXY_SETUP_REVOKED, { id: "proxy-revoke" });
				reload();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: "proxy-revoke" }),
		});
	};

	let body: React.ReactNode;
	if (isLoading && !list) {
		body = (
			<p className={`flex items-center gap-2 ${MUTED}`}>
				<Loader2 className="size-3.5 animate-spin" />
				{m.PROXY_SETUP_CONNECTED_LOADING}
			</p>
		);
	} else if (error && !list) {
		body = (
			<Notice tone="amber">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span>{m.PROXY_SETUP_CONNECTED_ERROR}</span>
					<Button type="button" size="xs" variant="outline" onClick={reload}>
						<RotateCw className="mr-1 size-3" />
						{m.PROXY_SETUP_RETRY}
					</Button>
				</div>
			</Notice>
		);
	} else if (!list || list.proxies.length === 0) {
		body = <p className={MUTED}>{m.PROXY_SETUP_CONNECTED_EMPTY}</p>;
	} else {
		body = (
			<div className="overflow-x-auto">
				<table className="w-full text-left text-xs">
					<thead className="text-stone-500 dark:text-stone-400">
						<tr>
							<th className="py-1 pr-3 font-medium">{m.PROXY_SETUP_COL_HOST}</th>
							<th className="py-1 pr-3 font-medium">{m.PROXY_SETUP_COL_MODE}</th>
							<th className="py-1 pr-3 font-medium">{m.PROXY_SETUP_COL_POLICY}</th>
							<th className="py-1 pr-3 font-medium">{m.PROXY_SETUP_COL_LAST_SEEN}</th>
							<th className="py-1 pr-3 font-medium">{m.PROXY_SETUP_COL_ACTIVITY}</th>
							<th className="py-1 pr-3 font-medium">{m.PROXY_SETUP_COL_STATUS}</th>
							<th className="py-1 font-medium" />
						</tr>
					</thead>
					<tbody className="text-stone-800 dark:text-stone-200">
						{list.proxies.map((row) => (
							<tr key={row.id} className="border-t border-stone-100 align-top dark:border-stone-800">
								<td className="py-1.5 pr-3">
									<p className="font-medium">{row.hostname}</p>
									<p className={MUTED}>
										{[row.version, row.enrolledAt ? m.PROXY_SETUP_ENROLLED(when(row.enrolledAt)) : ""].filter(Boolean).join(" · ")}
									</p>
									{row.sharedEnrolment && <p className={MUTED}>{m.PROXY_SETUP_SHARED_ENROLMENT}</p>}
									{row.upstreams.length > 0 && <p className={MUTED}>{m.PROXY_SETUP_UPSTREAMS(row.upstreams.join(", "))}</p>}
								</td>
								<td className="py-1.5 pr-3">{(row.listenMode && m.PROXY_SETUP_MODE_LABELS[row.listenMode]) || m.PROXY_SETUP_NONE}</td>
								<td className="py-1.5 pr-3">
									{row.policyVersion ? (
										<>
											<p className="font-mono">{row.policyVersion.slice(0, 12)}</p>
											{row.policyFetchedAt && <p className={MUTED}>{m.PROXY_SETUP_POLICY_FETCHED(when(row.policyFetchedAt))}</p>}
										</>
									) : (
										m.PROXY_SETUP_NONE
									)}
								</td>
								<td className="py-1.5 pr-3">{when(row.lastSeenAt)}</td>
								<td className="py-1.5 pr-3">{row.status === "never" ? m.PROXY_SETUP_NONE : m.PROXY_SETUP_ACTIVITY(row.inspected, row.blocked)}</td>
								<td className="py-1.5 pr-3">
									<Badge variant={STATUS_VARIANT[row.status]}>{m.PROXY_SETUP_STATUS_LABELS[row.status]}</Badge>
								</td>
								<td className="py-1.5 text-right">
									{!row.revokedAt && !row.sharedEnrolment && (
										<Button size="xs" variant="ghost" onClick={() => handleRevoke(row)} aria-label={`${m.PROXY_SETUP_REVOKE} ${row.hostname}`}>
											<Trash2 className="mr-1 size-3" />
											{m.PROXY_SETUP_REVOKE}
										</Button>
									)}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		);
	}

	return (
		<section className="space-y-2">
			<div className="flex items-center justify-between gap-2">
				<p className={SECTION_TITLE}>{m.PROXY_SETUP_CONNECTED_TITLE}</p>
				{list && (
					<Button type="button" size="xs" variant="ghost" onClick={reload} aria-label={m.PROXY_SETUP_RETRY}>
						<RotateCw className="size-3" />
					</Button>
				)}
			</div>
			{list?.heartbeatsUnavailable && <Notice tone="stone">{m.PROXY_SETUP_HEARTBEATS_UNAVAILABLE}</Notice>}
			{body}
		</section>
	);
}

function actionLabel(action: string) {
	const m = getMessage();
	const labels: Record<string, string> = {
		off: m.COLLECTOR_POLICY_AI_GUARD_OFF,
		warn: m.COLLECTOR_POLICY_AI_GUARD_WARN,
		mask: m.COLLECTOR_POLICY_AI_GUARD_MASK,
		block: m.COLLECTOR_POLICY_AI_GUARD_BLOCK,
		allow: m.COLLECTOR_POLICY_AI_TOOL_ALLOW,
	};
	return labels[action] || action;
}

function SettingsThatApply() {
	const m = getMessage();
	const { data, error, isLoading, fireRequest } = useFetchWrapper<ProxyPolicySummary>();
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/collector/policy" });
	}, [fireRequest]);

	useEffect(() => {
		load();
		window.addEventListener(COLLECTOR_POLICY_SAVED_EVENT, load);
		return () => window.removeEventListener(COLLECTOR_POLICY_SAVED_EVENT, load);
	}, [load]);

	let body: React.ReactNode;
	if (isLoading && !data) {
		body = (
			<p className={`flex items-center gap-2 ${MUTED}`}>
				<Loader2 className="size-3.5 animate-spin" />
				{m.PROXY_SETUP_SETTINGS_LOADING}
			</p>
		);
	} else if (error && !data) {
		body = (
			<Notice tone="amber">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span>{m.PROXY_SETUP_SETTINGS_ERROR}</span>
					<Button type="button" size="xs" variant="outline" onClick={load}>
						<RotateCw className="mr-1 size-3" />
						{m.PROXY_SETUP_RETRY}
					</Button>
				</div>
			</Notice>
		);
	} else if (data) {
		// SHIELD: central policy — the AI proxy channel of the enforcement policy.
		const aiGuard = data.proxyGuard || data.aiGuard || "off";
		const guardKinds = data.proxyGuardKinds || data.aiGuardKinds || {};
		const tools = data.aiTools || {};
		const blocked = Object.entries(tools)
			.filter(([vendor, action]) => vendor !== AI_TOOLS_DEFAULT && action === "block")
			.map(([vendor]) => m.COLLECTOR_POLICY_AI_VENDOR_LABELS[vendor] || vendor);
		// The proxy fails closed only when prompt protection blocks by default.
		const failClosed = Boolean(data.guardFailClosed) && aiGuard === "block";
		const rows: { label: string; value: string; href: string }[] = [
			{
				label: m.PROXY_SETUP_SETTINGS_PROMPT_PROTECTION,
				value: `${actionLabel(aiGuard)} · ${m.PROXY_SETUP_SETTINGS_OVERRIDES(Object.keys(guardKinds).length)}`,
				href: POLICY_LINKS.sensitiveData,
			},
			{
				label: m.PROXY_SETUP_SETTINGS_AI_TOOLS,
				value: `${m.PROXY_SETUP_SETTINGS_TOOLS_DEFAULT(actionLabel(tools[AI_TOOLS_DEFAULT] || "allow"))} · ${
					blocked.length ? m.PROXY_SETUP_SETTINGS_BLOCKED(blocked.join(", ")) : m.PROXY_SETUP_SETTINGS_BLOCKED_NONE
				}`,
				href: POLICY_LINKS.aiTools,
			},
			{
				label: m.PROXY_SETUP_SETTINGS_FAIL_CLOSED,
				value: failClosed ? m.PROXY_SETUP_SETTINGS_FAIL_CLOSED_ON : m.PROXY_SETUP_SETTINGS_FAIL_CLOSED_OFF,
				href: POLICY_LINKS.failClosed,
			},
		];
		body = (
			<dl className="grid grid-cols-[max-content_1fr_max-content] items-baseline gap-x-4 gap-y-1 text-xs">
				{rows.map((row) => (
					<div key={row.label} className="contents">
						<dt className="text-stone-500 dark:text-stone-400">{row.label}</dt>
						<dd className="text-stone-800 dark:text-stone-200">{row.value}</dd>
						<dd>
							<a href={row.href} className="font-medium text-stone-700 hover:underline dark:text-stone-200">
								{m.PROXY_SETUP_SETTINGS_EDIT}
							</a>
						</dd>
					</div>
				))}
			</dl>
		);
	}

	return (
		<section className="space-y-2">
			<p className={SECTION_TITLE}>{m.PROXY_SETUP_SETTINGS_TITLE}</p>
			<p className={MUTED}>{m.PROXY_SETUP_SETTINGS_HINT}</p>
			{body}
			<p className={MUTED}>{m.PROXY_SETUP_SETTINGS_LOCAL_ONLY}</p>
		</section>
	);
}

function OnAMachine({ baseUrl, installKey, targets }: { baseUrl: string; installKey: string | null; targets: ProxyCliTarget[] }) {
	const m = getMessage();
	return (
		<Tabs defaultValue="macos">
			<TabsList className="h-auto flex-wrap justify-start">
				{OS_LIST.map((os) => (
					<TabsTrigger key={os} value={os}>
						{m.PROXY_SETUP_OS_LABELS[os]}
					</TabsTrigger>
				))}
			</TabsList>
			{OS_LIST.map((os) => {
				const want = os === "macos" ? "darwin" : os;
				const downloads = targets.filter((t) => t.os === want);
				return (
					<TabsContent key={os} value={os} className="space-y-3">
						<div className="space-y-1">
							<p className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.PROXY_SETUP_STEP_DOWNLOAD}</p>
							{downloads.length === 0 ? (
								<p className={MUTED}>{m.PROXY_SETUP_DOWNLOAD_NONE}</p>
							) : (
								<div className="flex flex-wrap gap-2">
									{downloads.map((target) => (
										<Button key={target.file} asChild size="sm" variant="outline">
											<a href={target.url}>
												<Download className="mr-1.5 size-3.5" />
												{target.label}
											</a>
										</Button>
									))}
								</div>
							)}
						</div>
						<div className="space-y-1">
							<CopyBlock label={m.PROXY_SETUP_STEP_ENROL} text={enrolCommand(os, baseUrl, installKey)} />
							<p className={MUTED}>{m.PROXY_SETUP_ENROL_HINT}</p>
						</div>
						<div className="space-y-1">
							<CopyBlock label={m.PROXY_SETUP_STEP_INSTALL} text={INSTALL_COMMAND} />
							<p className={MUTED}>{m.PROXY_SETUP_INSTALL_HINTS[os]}</p>
						</div>
						<div className="space-y-1">
							<CopyBlock label={m.PROXY_SETUP_STEP_STATUS} text={STATUS_COMMAND} />
							<p className={MUTED}>{m.PROXY_SETUP_STATUS_HINT}</p>
						</div>
						<p className={MUTED}>{m.PROXY_SETUP_LOCAL_NOTE}</p>
					</TabsContent>
				);
			})}
		</Tabs>
	);
}

function InAContainer({ baseUrl, installKey }: { baseUrl: string; installKey: string | null }) {
	const m = getMessage();
	// Held in memory only: generated here, shown once, never sent.
	const [token, setToken] = useState<string | null>(null);
	return (
		<div className="space-y-3">
			<div className="space-y-2 rounded-lg border border-stone-200 p-3 dark:border-stone-800">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<p className="flex items-center gap-2 text-xs font-medium text-stone-700 dark:text-stone-300">
						<KeyRound className="size-3.5" />
						{m.PROXY_SETUP_TOKEN_TITLE}
					</p>
					<Button type="button" size="xs" variant={token ? "ghost" : "default"} onClick={() => setToken(generateAccessToken())}>
						{token ? m.PROXY_SETUP_TOKEN_REGENERATE : m.PROXY_SETUP_TOKEN_GENERATE}
					</Button>
				</div>
				<p className={MUTED}>{m.PROXY_SETUP_TOKEN_HINT}</p>
				{token && (
					<div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-800 dark:bg-emerald-950/30">
						<p className="mb-2 text-xs text-emerald-700 dark:text-emerald-300">{m.PROXY_SETUP_TOKEN_ONCE}</p>
						<div className="flex items-center gap-2">
							<code data-testid="proxy-access-token" className="flex-1 overflow-x-auto whitespace-nowrap rounded-sm bg-white px-2 py-1.5 font-mono text-xs text-stone-800 dark:bg-stone-900 dark:text-stone-200">
								{token}
							</code>
							<Button
								type="button"
								size="xs"
								variant="ghost"
								onClick={() => {
									copy(token);
									toast.success(m.COPIED_TO_CLIPBOARD);
								}}
							>
								{m.PROXY_SETUP_TOKEN_COPY}
							</Button>
						</div>
					</div>
				)}
			</div>
			<div className="space-y-1">
				<CopyBlock label={m.PROXY_SETUP_CONTAINER_BUILD} text={buildCommand(baseUrl)} />
				<p className={MUTED}>{m.PROXY_SETUP_CONTAINER_BUILD_HINT}</p>
			</div>
			<Tabs defaultValue="docker">
				<TabsList className="h-auto flex-wrap justify-start">
					<TabsTrigger value="docker">{m.PROXY_SETUP_CONTAINER_DOCKER}</TabsTrigger>
					<TabsTrigger value="compose">{m.PROXY_SETUP_CONTAINER_COMPOSE}</TabsTrigger>
					<TabsTrigger value="kubernetes">{m.PROXY_SETUP_CONTAINER_KUBERNETES}</TabsTrigger>
				</TabsList>
				<TabsContent value="docker" className="space-y-2">
					<CopyBlock text={dockerRunCommand(baseUrl, installKey, token)} />
				</TabsContent>
				<TabsContent value="compose" className="space-y-2">
					<CopyBlock text={composeSnippet(baseUrl, installKey, token)} />
				</TabsContent>
				<TabsContent value="kubernetes" className="space-y-2">
					<p className={MUTED}>{m.PROXY_SETUP_CONTAINER_KUBERNETES_HINT}</p>
					<CopyBlock text={kubernetesSecretCommand(baseUrl, installKey, token)} />
					<CopyBlock text={kubernetesManifest()} />
				</TabsContent>
			</Tabs>
			<p className={MUTED}>{m.PROXY_SETUP_CONTAINER_STATE_NOTE}</p>
		</div>
	);
}

function PointYourApps() {
	const m = getMessage();
	const [mode, setMode] = useState<ProxyMode>("local");
	const snippets = useMemo(() => appSnippets(mode), [mode]);
	const modes: { value: ProxyMode; label: string }[] = [
		{ value: "local", label: m.PROXY_SETUP_APPS_MODE_LOCAL },
		{ value: "container", label: m.PROXY_SETUP_APPS_MODE_CONTAINER },
	];
	return (
		<div className="space-y-3">
			<div className="flex flex-wrap gap-1" role="group" aria-label={m.PROXY_SETUP_TAB_APPS}>
				{modes.map((option) => (
					<button
						key={option.value}
						type="button"
						aria-pressed={mode === option.value}
						onClick={() => setMode(option.value)}
						className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
							mode === option.value
								? "border-stone-900 bg-stone-100 text-stone-900 dark:border-stone-100 dark:bg-stone-800 dark:text-stone-100"
								: "border-stone-200 text-stone-500 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-400 dark:hover:bg-stone-800"
						}`}
					>
						{option.label}
					</button>
				))}
			</div>
			<p className={MUTED}>{mode === "local" ? m.PROXY_SETUP_APPS_HINT_LOCAL : m.PROXY_SETUP_APPS_HINT_CONTAINER}</p>
			<Tabs defaultValue="openai">
				<TabsList className="h-auto flex-wrap justify-start">
					{snippets.map((s) => (
						<TabsTrigger key={s.id} value={s.id}>
							{m.PROXY_SETUP_APP_LABELS[s.id]}
						</TabsTrigger>
					))}
				</TabsList>
				{snippets.map((s) => (
					<TabsContent key={s.id} value={s.id} className="space-y-2">
						{s.id === "litellm" ? (
							<CopyBlock label={m.PROXY_SETUP_APPS_CONFIG} text={s.code} />
						) : (
							<>
								<CopyBlock label={m.PROXY_SETUP_APPS_BASE_URL} text={s.baseUrl} />
								<CopyBlock label={m.PROXY_SETUP_APPS_ENV} text={s.env} />
								<CopyBlock label={m.PROXY_SETUP_APPS_CODE} text={s.code} />
							</>
						)}
					</TabsContent>
				))}
			</Tabs>
		</div>
	);
}

export default function ProxySetup({
	server,
	installKey,
	targets,
}: {
	server: string;
	installKey: string | null;
	targets: ProxyCliTarget[] | null;
}) {
	const m = getMessage();
	const { data: list, error, isLoading, fireRequest } = useFetchWrapper<ProxyListResponse>();
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/collector/proxies" });
	}, [fireRequest]);

	useEffect(() => {
		load();
	}, [load]);

	// The configured public address wins over the address this page was
	// opened at, as for the browser extension.
	const baseUrl = list?.baseUrl || server;
	const hosted = list?.hostedProxy || null;

	const selfRun = (
		<>
			{!installKey && <p className={MUTED}>{m.PROXY_SETUP_KEY_HINT}</p>}
			<Tabs defaultValue="machine">
				<TabsList className="h-auto flex-wrap justify-start">
					<TabsTrigger value="machine">{m.PROXY_SETUP_TAB_MACHINE}</TabsTrigger>
					<TabsTrigger value="container">{m.PROXY_SETUP_TAB_CONTAINER}</TabsTrigger>
					<TabsTrigger value="apps">{m.PROXY_SETUP_TAB_APPS}</TabsTrigger>
					{/* SHIELD: proxy MDM */}
					<TabsTrigger value="mdm">{m.PROXY_MDM_TAB}</TabsTrigger>
				</TabsList>
				<TabsContent value="machine">
					<OnAMachine baseUrl={baseUrl} installKey={installKey} targets={targets || []} />
				</TabsContent>
				<TabsContent value="container">
					<InAContainer baseUrl={baseUrl} installKey={installKey} />
				</TabsContent>
				<TabsContent value="apps">
					<PointYourApps />
				</TabsContent>
				<TabsContent value="mdm">
					<ProxyMdm hostedUrl={hosted?.url || null} proxyKey={null} />
				</TabsContent>
			</Tabs>
		</>
	);

	return (
		<Card id="ai-proxy">
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-sm font-medium">
					<Network className="size-4" />
					{m.PROXY_SETUP_TITLE}
				</CardTitle>
				<p className={MUTED}>{m.PROXY_SETUP_HINT}</p>
			</CardHeader>
			<CardContent className="space-y-5">
				<ConnectedProxies list={list} isLoading={isLoading} error={error} reload={load} />
				<SettingsThatApply />
				<section className="space-y-2">
					{hosted ? (
						// SHIELD: hosted proxy — offered first where this deployment runs one.
						<Tabs defaultValue="hosted">
							<TabsList className="h-auto flex-wrap justify-start">
								<TabsTrigger value="hosted">{m.HOSTED_PROXY_TAB}</TabsTrigger>
								<TabsTrigger value="self">{m.HOSTED_PROXY_SELF_TAB}</TabsTrigger>
							</TabsList>
							<TabsContent value="hosted">
								<HostedProxySetup url={hosted.url} region={hosted.region} />
							</TabsContent>
							<TabsContent value="self" className="space-y-2">
								{selfRun}
							</TabsContent>
						</Tabs>
					) : (
						selfRun
					)}
				</section>
			</CardContent>
		</Card>
	);
}
