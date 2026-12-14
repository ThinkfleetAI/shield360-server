"use client";
import type { JSX } from "react";

/**
 * SHIELD: Shield360 Edge on Security → WAF → Edge instances, one tab at a
 * time: the instances grouped by deployment (edge-instance-groups.tsx), how
 * to install Edge from this server, the enrollment tokens instances enroll
 * with, the per-key budget they read with the AI policy, and a summary of the
 * firewall and honeypots (managed in Security → Rules) with the network
 * firewall. The routes authorize and validate; this only shows and edits.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Copy, Download, ExternalLink, Flame, KeyRound, Loader2, Shield, Terminal, Trash2, Wallet } from "lucide-react";
import copy from "copy-to-clipboard";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import LinuxSvg from "@/components/svg/linux";
import MacSvg from "@/components/svg/mac";
import WindowsSvg from "@/components/svg/windows";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { formatDateTime } from "@/utils/date";
import type { EdgeBudget, EdgeBudgetPeriod, EdgeInstanceRow, EdgeSettingsView, EdgeTokenSummary } from "@/lib/platform/edge/store";
import type { EdgePageTab } from "@/lib/platform/edge/page-tabs";
import { settingsHref } from "@/lib/security/rules/view";
import { EDGE_IMAGE, EDGE_TAG_PREFIX } from "@/lib/platform/edge/edge-dist-shared";
import {
	EDGE_SETUP_DEFAULTS,
	edgeConfigYaml,
	edgeDockerCommand,
	edgeEnrollCommand,
	edgeSetupProblems,
	type EdgeOs as SetupOs,
	type EdgeProtectionMode,
} from "@/lib/platform/edge/setup";
// SHIELD: Edge network firewall — security-group style packet rules (not in Security → Rules yet).
import EdgeNetworkFirewallSettings from "./edge-network-firewall-settings";
// SHIELD: Edge instances page — the instances grouped by deployment.
import EdgeInstanceGroups from "./edge-instance-groups";
// SHIELD: trusted device keys — the environment's trusted devices.
import EdgeTrustedDevices from "./edge-trusted-devices";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const PERIODS: EdgeBudgetPeriod[] = ["hour", "day", "month"];

function LoadFailed({ text, retry }: { text: string; retry: () => void }) {
	const m = getMessage();
	return (
		<div className="flex items-center justify-between gap-4">
			<p className="text-sm text-red-600 dark:text-red-400">{text}</p>
			<Button size="sm" variant="outline" onClick={retry}>
				{m.EDGE_RETRY}
			</Button>
		</div>
	);
}

type EdgeOs = SetupOs;

type EdgeDownload = {
	os: EdgeOs;
	arch: string;
	file: string;
	label: string;
	size?: number;
	url: string;
	version?: string;
	sha256?: string;
};

const EDGE_DOCS_URL = "https://docs.shield360.ai/latest/shield360/edge";

const EDGE_OS_OPTIONS: { id: EdgeOs; label: string; icon: (props: { className?: string }) => JSX.Element }[] = [
	{ id: "linux", label: "Linux", icon: LinuxSvg },
	{ id: "darwin", label: "macOS", icon: MacSvg },
	{ id: "windows", label: "Windows", icon: WindowsSvg },
];

function detectEdgeOs(): EdgeOs {
	if (typeof navigator === "undefined") return "linux";
	const p = (navigator.platform || navigator.userAgent || "").toLowerCase();
	if (p.includes("win")) return "windows";
	if (p.includes("mac")) return "darwin";
	return "linux";
}

function edgeInstallCommand(os: EdgeOs, server: string) {
	return os === "windows"
		? `iwr -useb ${server}/api/edge/install-edge.ps1 | iex`
		: `curl -fsSL ${server}/api/edge/install-edge.sh | sh`;
}

function formatSize(bytes?: number) {
	return bytes ? `${Math.round(bytes / 1024 / 1024)} MB` : "";
}

function CommandBlock({ text, label }: { text: string; label: string }) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const id = window.setTimeout(() => setCopied(false), 1800);
		return () => window.clearTimeout(id);
	}, [copied]);
	return (
		<div className="relative rounded-lg bg-stone-50 p-3 dark:bg-stone-900">
			<pre className="overflow-x-auto whitespace-pre-wrap break-all pr-9 font-mono text-xs text-stone-800 dark:text-stone-200">{text}</pre>
			<button
				type="button"
				onClick={() => {
					copy(text);
					setCopied(true);
				}}
				title={label}
				aria-label={label}
				className="absolute right-2 top-2 rounded-md p-1.5 text-stone-400 transition-colors hover:bg-stone-200 hover:text-stone-600 dark:hover:bg-stone-800 dark:hover:text-stone-200"
			>
				{copied ? <Check className="size-4 text-emerald-500" /> : <Copy className="size-4" />}
			</button>
		</div>
	);
}

function Install() {
	const m = getMessage();
	const [os, setOs] = useState<EdgeOs>("linux");
	const [server, setServer] = useState("");
	const { data, error, isLoading, fireRequest } = useFetchWrapper<EdgeDownload[]>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: "/api/edge/targets" }), [fireRequest]);

	useEffect(() => {
		setOs(detectEdgeOs());
		if (typeof window !== "undefined") setServer(window.location.origin);
		load();
	}, [load]);

	// SHIELD: Edge setup — the environment's config public key, best effort:
	// without permission to read runtime protection it stays a placeholder.
	const keyFetch = useFetchWrapper<{ publicKey?: Record<string, string> | null }>();
	const loadKey = keyFetch.fireRequest;
	useEffect(() => {
		loadKey({ requestType: "GET", url: `/api/app-security/rasp?app=${encodeURIComponent(EDGE_SETUP_DEFAULTS.app)}` });
	}, [loadKey]);
	const publicKey = keyFetch.data?.publicKey ?? null;

	const [app, setApp] = useState(EDGE_SETUP_DEFAULTS.app);
	const [upstream, setUpstream] = useState(EDGE_SETUP_DEFAULTS.upstream);
	const [portText, setPortText] = useState(String(EDGE_SETUP_DEFAULTS.port));
	const [mode, setMode] = useState<EdgeProtectionMode>(EDGE_SETUP_DEFAULTS.mode);
	const port = Number(portText);
	const problems = edgeSetupProblems({ app: app.trim(), upstream: upstream.trim(), port, mode });

	const origin = server || "https://your-shield360-server";
	const downloads = useMemo(() => (data || []).filter((d) => d.os === os), [data, os]);
	const version = (data || []).find((d) => d.version)?.version;
	const yaml = problems.length ? null : edgeConfigYaml({ server: origin, app: app.trim(), upstream: upstream.trim(), port, mode });
	const listenPort = problems.includes("port") ? EDGE_SETUP_DEFAULTS.port : port;

	return (
		<Card className="w-full max-w-4xl">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Terminal className="size-4" />
					{m.EDGE_INSTALL_TITLE}
				</CardTitle>
				<p className="text-sm font-normal text-stone-500 dark:text-stone-400">
					{m.EDGE_INSTALL_DESCRIPTION}{" "}
					<a href={EDGE_DOCS_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
						{m.EDGE_INSTALL_DOCS}
						<ExternalLink className="size-3" />
					</a>
				</p>
			</CardHeader>
			<CardContent className="space-y-4">
				<div className="grid grid-cols-3 gap-2">
					{EDGE_OS_OPTIONS.map((option) => {
						const Icon = option.icon;
						const active = os === option.id;
						return (
							<button
								key={option.id}
								type="button"
								onClick={() => setOs(option.id)}
								aria-pressed={active}
								className={`flex flex-col items-center justify-center gap-1.5 rounded-lg border px-3 py-2.5 transition-colors ${
									active
										? "border-stone-900 bg-stone-100 text-stone-900 dark:border-stone-100 dark:bg-stone-800 dark:text-stone-100"
										: "border-stone-200 text-stone-500 hover:border-stone-300 hover:text-stone-700 dark:border-stone-700 dark:text-stone-400 dark:hover:border-stone-600 dark:hover:text-stone-300"
								}`}
							>
								<Icon className="size-5" />
								<span className="text-xs font-medium">{option.label}</span>
							</button>
						);
					})}
				</div>

				<div className="space-y-1.5">
					<p className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_INSTALL_STEP_INSTALL}</p>
					<CommandBlock text={edgeInstallCommand(os, origin)} label={m.EDGE_INSTALL_COPY_COMMAND} />
				</div>

				<div className="space-y-3">
					<p className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_SETUP_STEP_CONFIGURE}</p>
					<div className="grid gap-3 sm:grid-cols-2">
						<div className="space-y-1">
							<Label htmlFor="edge-setup-app">{m.EDGE_SETUP_APP}</Label>
							<Input id="edge-setup-app" value={app} onChange={(e) => setApp(e.target.value)} aria-invalid={problems.includes("app")} />
							<p className={problems.includes("app") ? "text-xs text-red-600 dark:text-red-400" : MUTED}>
								{problems.includes("app") ? m.EDGE_SETUP_APP_INVALID : m.EDGE_SETUP_APP_HINT}
							</p>
						</div>
						<div className="space-y-1">
							<Label htmlFor="edge-setup-upstream">{m.EDGE_SETUP_UPSTREAM}</Label>
							<Input id="edge-setup-upstream" value={upstream} onChange={(e) => setUpstream(e.target.value)} aria-invalid={problems.includes("upstream")} />
							<p className={problems.includes("upstream") ? "text-xs text-red-600 dark:text-red-400" : MUTED}>
								{problems.includes("upstream") ? m.EDGE_SETUP_UPSTREAM_INVALID : m.EDGE_SETUP_UPSTREAM_HINT}
							</p>
						</div>
						<div className="space-y-1">
							<Label htmlFor="edge-setup-port">{m.EDGE_SETUP_PORT}</Label>
							<Input
								id="edge-setup-port"
								inputMode="numeric"
								value={portText}
								onChange={(e) => setPortText(e.target.value.replace(/[^0-9]/g, "").slice(0, 5))}
								aria-invalid={problems.includes("port")}
							/>
							{problems.includes("port") && <p className="text-xs text-red-600 dark:text-red-400">{m.EDGE_SETUP_PORT_INVALID}</p>}
						</div>
						<div className="space-y-1">
							<Label htmlFor="edge-setup-block">{m.EDGE_SETUP_MODE}</Label>
							<div className="flex items-center gap-2 pt-1.5">
								<Switch id="edge-setup-block" checked={mode === "block"} onCheckedChange={(on) => setMode(on ? "block" : "monitor")} />
								<span className="text-sm text-stone-700 dark:text-stone-200">{mode === "block" ? m.EDGE_SETUP_MODE_BLOCK : m.EDGE_SETUP_MODE_MONITOR}</span>
							</div>
							<p className={MUTED}>{m.EDGE_SETUP_MODE_HINT}</p>
						</div>
					</div>
					{yaml ? (
						<>
							<p className={MUTED}>{m.EDGE_SETUP_SAVE_AS}</p>
							<CommandBlock text={yaml} label={m.EDGE_SETUP_COPY_CONFIG} />
						</>
					) : (
						<p className="text-xs text-red-600 dark:text-red-400">{m.EDGE_SETUP_FIX_FIELDS}</p>
					)}
				</div>

				<div className="space-y-1.5">
					<p className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_INSTALL_STEP_ENROLL}</p>
					<CommandBlock text={edgeEnrollCommand(os, publicKey)} label={m.EDGE_INSTALL_COPY_COMMAND} />
					<p className={MUTED}>{publicKey ? m.EDGE_INSTALL_STEP_ENROLL_HINT : m.EDGE_SETUP_KEY_MISSING}</p>
					<p className={MUTED}>{m.EDGE_SETUP_LISTENING(listenPort)}</p>
				</div>

				<div className="space-y-1.5">
					<p className="flex items-center gap-2 text-sm font-medium text-stone-700 dark:text-stone-200">
						<Download className="size-3.5" />
						{m.EDGE_INSTALL_DOWNLOADS}
						{version && <span className="font-normal text-stone-500 dark:text-stone-400">{m.EDGE_INSTALL_VERSION(version)}</span>}
					</p>
					{isLoading && !data ? (
						<div className="h-10 animate-pulse bg-stone-100 dark:bg-stone-900" />
					) : error && !data ? (
						<LoadFailed text={m.EDGE_INSTALL_DOWNLOADS_LOAD_FAILED} retry={load} />
					) : downloads.length === 0 ? (
						<p className={MUTED}>{m.EDGE_INSTALL_DOWNLOADS_NONE}</p>
					) : (
						<ul className="space-y-2">
							{downloads.map((d) => (
								<li key={d.file} className="flex flex-wrap items-center gap-2">
									<a
										href={d.url}
										className="inline-flex items-center gap-2 rounded-md border border-stone-200 px-3 py-2 text-xs font-medium text-stone-700 transition-colors hover:bg-stone-50 dark:border-stone-700 dark:text-stone-200 dark:hover:bg-stone-800"
									>
										<Download className="size-3.5" />
										{d.label}
										{d.size ? <span className="text-stone-400 dark:text-stone-500">{formatSize(d.size)}</span> : null}
									</a>
									{d.sha256 && (
										<code className="min-w-0 break-all font-mono text-[11px] text-stone-500 dark:text-stone-400">
											{m.EDGE_INSTALL_SHA256} {d.sha256}
										</code>
									)}
								</li>
							))}
						</ul>
					)}
				</div>

				<div className="space-y-1.5">
					<p className="text-sm font-medium text-stone-700 dark:text-stone-200">{m.EDGE_INSTALL_DOCKER}</p>
					<CommandBlock text={edgeDockerCommand({ server: origin, port: listenPort, image: EDGE_IMAGE, tagPrefix: EDGE_TAG_PREFIX, version, publicKey })} label={m.EDGE_INSTALL_COPY_COMMAND} />
					<p className={MUTED}>{m.EDGE_INSTALL_DOCKER_HINT}</p>
				</div>
			</CardContent>
		</Card>
	);
}

function Tokens({ reloadKey, disabled }: { reloadKey: string; disabled: boolean }) {
	const m = getMessage();
	const [name, setName] = useState("");
	const [created, setCreated] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);
	const { data, error, isLoading, fireRequest } = useFetchWrapper<{ tokens: EdgeTokenSummary[] }>();
	const { fireRequest: create, isLoading: creating } = useFetchWrapper<{ enrollmentToken: string }>();
	const { fireRequest: revoke, isLoading: revoking } = useFetchWrapper<{ revoked: boolean }>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: "/api/edge/enrollment-tokens" }), [fireRequest]);

	useEffect(() => {
		if (!disabled) load();
		setCreated(null);
	}, [load, reloadKey, disabled]);

	useEffect(() => {
		if (!copied) return;
		const id = window.setTimeout(() => setCopied(false), 1800);
		return () => window.clearTimeout(id);
	}, [copied]);

	const onCreate = () =>
		create({
			requestType: "POST",
			url: "/api/edge/enrollment-tokens",
			body: JSON.stringify({ name: name.trim() }),
			successCb: (res?: { enrollmentToken: string }) => {
				setCreated(res?.enrollmentToken || null);
				setName("");
				load();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED),
		});

	const onRevoke = (id: string) =>
		revoke({
			requestType: "DELETE",
			url: `/api/edge/enrollment-tokens/${encodeURIComponent(id)}`,
			successCb: () => {
				toast.success(m.EDGE_TOKEN_REVOKED);
				load();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED),
		});

	const tokens = data?.tokens || [];
	return (
		<Card className="w-full max-w-4xl">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<KeyRound className="size-4" />
					{m.EDGE_TOKENS_TITLE}
				</CardTitle>
				<p className="text-sm font-normal text-stone-500 dark:text-stone-400">{m.EDGE_TOKENS_DESCRIPTION}</p>
			</CardHeader>
			<CardContent className="space-y-4">
				<div className="flex flex-wrap items-end gap-2">
					<div className="min-w-56 flex-1 space-y-1.5">
						<Label htmlFor="edge-token-name">{m.EDGE_TOKEN_NAME_LABEL}</Label>
						<Input
							id="edge-token-name"
							value={name}
							maxLength={128}
							placeholder={m.EDGE_TOKEN_NAME_PLACEHOLDER}
							onChange={(e) => setName(e.target.value)}
							disabled={disabled || creating}
						/>
					</div>
					<Button size="sm" onClick={onCreate} disabled={disabled || creating || !name.trim()}>
						{creating && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
						{m.EDGE_TOKEN_CREATE}
					</Button>
				</div>
				{created && (
					<div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950/40">
						<p className="text-xs text-amber-800 dark:text-amber-300">{m.EDGE_TOKEN_SHOWN_ONCE}</p>
						<div className="flex items-center gap-2">
							<code className="min-w-0 flex-1 break-all font-mono text-xs text-stone-800 dark:text-stone-200">{created}</code>
							<Button
								size="sm"
								variant="outline"
								onClick={() => {
									copy(created);
									setCopied(true);
								}}
							>
								{copied ? <Check className="mr-1.5 size-3.5" /> : <Copy className="mr-1.5 size-3.5" />}
								{copied ? m.EDGE_COPIED : m.EDGE_COPY}
							</Button>
						</div>
						<p className={MUTED}>{m.EDGE_TOKEN_COMMAND_HINT}</p>
					</div>
				)}
				{disabled ? (
					<p className={MUTED}>{m.EDGE_DISABLED_NOTICE}</p>
				) : isLoading && !data ? (
					<div className="h-16 animate-pulse bg-stone-100 dark:bg-stone-900" />
				) : error && !data ? (
					<LoadFailed text={m.EDGE_TOKENS_LOAD_FAILED} retry={load} />
				) : tokens.length === 0 ? (
					<p className={MUTED}>{m.EDGE_TOKENS_EMPTY}</p>
				) : (
					<ul className="divide-y divide-stone-200 dark:divide-stone-800">
						{tokens.map((t) => (
							<li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
								<div className="min-w-0">
									<p className="text-sm text-stone-800 dark:text-stone-200">
										{t.name} <span className="font-mono text-xs text-stone-500 dark:text-stone-400">{t.label}</span>
									</p>
									<p className={MUTED}>
										{t.revokedAt
											? m.EDGE_TOKEN_REVOKED_ON(formatDateTime(String(t.revokedAt)))
											: m.EDGE_TOKEN_USAGE(t.enrollCount, t.lastUsedAt ? formatDateTime(String(t.lastUsedAt)) : "")}
									</p>
								</div>
								{!t.revokedAt && (
									<Button size="sm" variant="outline" disabled={disabled || revoking} onClick={() => onRevoke(t.id)}>
										<Trash2 className="mr-1.5 size-3.5" />
										{m.EDGE_REVOKE}
									</Button>
								)}
							</li>
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}

function BudgetSettings({ reloadKey, disabled, onChanged }: { reloadKey: string; disabled: boolean; onChanged?: () => void }) {
	const m = getMessage();
	const [enabled, setEnabled] = useState(false);
	const [limit, setLimit] = useState("");
	const [period, setPeriod] = useState<EdgeBudgetPeriod>("day");
	const [key, setKey] = useState("header:authorization");
	const { data, error, isLoading, fireRequest } = useFetchWrapper<EdgeSettingsView>();
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<EdgeSettingsView>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: "/api/edge/settings" }), [fireRequest]);

	const apply = (budget: EdgeBudget | null) => {
		setEnabled(!!budget);
		setLimit(budget ? String(budget.limitUsd) : "");
		setPeriod(budget?.period || "day");
		setKey(budget?.key || "header:authorization");
	};

	useEffect(() => {
		if (!disabled) load();
	}, [load, reloadKey, disabled]);

	useEffect(() => {
		if (data) apply(data.budget);
	}, [data]);

	const onSave = () => {
		const limitUsd = Number(limit);
		const budget = enabled ? { limitUsd, period, key: key.trim() } : null;
		save({
			requestType: "PUT",
			url: "/api/edge/settings",
			body: JSON.stringify({ budget }),
			successCb: (res?: EdgeSettingsView) => {
				apply(res?.budget ?? null);
				toast.success(m.EDGE_BUDGET_SAVED);
				onChanged?.();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED),
		});
	};

	return (
		<Card className="w-full max-w-4xl">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Wallet className="size-4" />
					{m.EDGE_BUDGET_TITLE}
				</CardTitle>
				<p className="text-sm font-normal text-stone-500 dark:text-stone-400">{m.EDGE_BUDGET_DESCRIPTION}</p>
			</CardHeader>
			<CardContent className="space-y-3">
				{disabled ? (
					<p className={MUTED}>{m.EDGE_DISABLED_NOTICE}</p>
				) : isLoading && !data ? (
					<div className="h-16 animate-pulse bg-stone-100 dark:bg-stone-900" />
				) : error && !data ? (
					<LoadFailed text={m.EDGE_BUDGET_LOAD_FAILED} retry={load} />
				) : (
					<>
						<div className="flex items-center gap-2">
							<Switch id="edge-budget-enabled" checked={enabled} onCheckedChange={setEnabled} disabled={saving} />
							<Label htmlFor="edge-budget-enabled">{m.EDGE_BUDGET_ENABLED}</Label>
						</div>
						<div className="grid gap-3 sm:grid-cols-3">
							<div className="space-y-1.5">
								<Label htmlFor="edge-budget-limit">{m.EDGE_BUDGET_LIMIT}</Label>
								<Input
									id="edge-budget-limit"
									type="number"
									min={0}
									step="0.01"
									value={limit}
									onChange={(e) => setLimit(e.target.value)}
									disabled={!enabled || saving}
								/>
							</div>
							<div className="space-y-1.5">
								<Label htmlFor="edge-budget-period">{m.EDGE_BUDGET_PERIOD}</Label>
								<select
									id="edge-budget-period"
									className="flex h-9 w-full rounded-md border border-stone-200 bg-transparent px-3 text-sm dark:border-stone-800"
									value={period}
									onChange={(e) => setPeriod(e.target.value as EdgeBudgetPeriod)}
									disabled={!enabled || saving}
								>
									{PERIODS.map((p) => (
										<option key={p} value={p}>
											{m.EDGE_BUDGET_PERIODS[p]}
										</option>
									))}
								</select>
							</div>
							<div className="space-y-1.5">
								<Label htmlFor="edge-budget-key">{m.EDGE_BUDGET_KEY}</Label>
								<Input
									id="edge-budget-key"
									value={key}
									spellCheck={false}
									className="font-mono text-xs"
									onChange={(e) => setKey(e.target.value)}
									disabled={!enabled || saving}
								/>
							</div>
						</div>
						<p className={MUTED}>{m.EDGE_BUDGET_HINT}</p>
						<div className="flex justify-end">
							<Button size="sm" onClick={onSave} disabled={saving || (enabled && !(Number(limit) > 0))}>
								{saving && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
								{m.EDGE_BUDGET_SAVE}
							</Button>
						</div>
					</>
				)}
			</CardContent>
		</Card>
	);
}

function FirewallSummary({ reloadKey, disabled }: { reloadKey: string; disabled: boolean }) {
	const m = getMessage();
	const { data, error, isLoading, fireRequest } = useFetchWrapper<{ instances: EdgeInstanceRow[] }>();
	const load = useCallback(() => fireRequest({ requestType: "GET", url: "/api/edge/instances" }), [fireRequest]);
	useEffect(() => {
		if (!disabled) load();
	}, [load, reloadKey, disabled]);
	const running = (data?.instances || []).filter((i) => i.status === "active");
	const withListeners = running.filter((i) => (i.firewall?.listeners.length ?? 0) > 0);
	const listeners = withListeners.reduce((n, i) => n + (i.firewall?.listeners.length ?? 0), 0);
	const honeypotsOn = running.filter((i) => i.honeypots?.enabled).length;
	const items = [
		{ key: "fw", icon: Shield, title: m.EDGE_FW_LISTENERS, text: m.EDGE_FW_LISTENERS_SUMMARY(withListeners.length, listeners), href: settingsHref("edge_firewall"), link: m.EDGE_FW_MANAGE_FIREWALL },
		{ key: "hp", icon: Flame, title: m.EDGE_FW_HONEYPOTS, text: m.EDGE_FW_HONEYPOTS_SUMMARY(honeypotsOn, running.length), href: settingsHref("honeypots"), link: m.EDGE_FW_MANAGE_HONEYPOTS },
	];
	return (
		<Card className="w-full max-w-4xl">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Shield className="size-4" />
					{m.EDGE_FW_TAB_TITLE}
				</CardTitle>
				<p className="text-sm font-normal text-stone-500 dark:text-stone-400">{m.EDGE_FW_TAB_DESCRIPTION}</p>
			</CardHeader>
			<CardContent>
				<ul className="grid gap-3 sm:grid-cols-2">
					{items.map((item) => {
						const Icon = item.icon;
						return (
							<li key={item.key} className="flex flex-col gap-2 rounded-lg border border-stone-200 p-3 dark:border-stone-800">
								<p className="flex items-center gap-2 text-sm font-medium text-stone-800 dark:text-stone-200">
									<Icon className="size-4" />
									{item.title}
								</p>
								{disabled ? (
									<p className={MUTED}>{m.EDGE_DISABLED_NOTICE}</p>
								) : isLoading && !data ? (
									<div className="h-4 animate-pulse bg-stone-100 dark:bg-stone-900" />
								) : error && !data ? (
									<LoadFailed text={m.EDGE_INSTANCES_LOAD_FAILED} retry={load} />
								) : (
									<p className={MUTED}>{item.text}</p>
								)}
								<Link href={item.href} className="inline-flex items-center gap-1 text-xs font-medium text-stone-700 underline-offset-2 hover:underline dark:text-stone-200">
									{item.link}
									<ArrowRight className="size-3" />
								</Link>
							</li>
						);
					})}
				</ul>
			</CardContent>
		</Card>
	);
}

/**
 * The selected tab of the Edge instances page. `onChanged`: an instance was
 * revoked or the budget saved, for the summary shown above the tabs.
 * `onSelectTab`: opens another tab (the Instances empty state leads to Install).
 * `disabled`: the environment has no working database connection, so nothing loads or changes.
 */
export default function EdgeSettings({ tab = "instances", disabled = false, onChanged, onSelectTab }: { tab?: EdgePageTab; disabled?: boolean; onChanged?: () => void; onSelectTab?: (tab: EdgePageTab) => void }) {
	// Reload when the environment changes (the switcher pings the new one).
	const pingStatus = useRootStore(getPingStatus);
	const reloadKey = String(pingStatus);
	switch (tab) {
		case "install":
			return <Install />;
		case "tokens":
			return <Tokens reloadKey={reloadKey} disabled={disabled} />;
		case "budget":
			return <BudgetSettings reloadKey={reloadKey} disabled={disabled} onChanged={onChanged} />;
		case "devices":
			return <EdgeTrustedDevices reloadKey={reloadKey} disabled={disabled} />;
		case "firewall":
			return (
				<>
					<FirewallSummary reloadKey={reloadKey} disabled={disabled} />
					{/* SHIELD: Edge network firewall — not in Security → Rules yet, so it stays here. */}
					{!disabled && <EdgeNetworkFirewallSettings reloadKey={reloadKey} />}
				</>
			);
		default:
			return <EdgeInstanceGroups reloadKey={reloadKey} disabled={disabled} onChanged={onChanged} onInstall={onSelectTab ? () => onSelectTab("install") : undefined} />;
	}
}
