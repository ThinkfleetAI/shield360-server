"use client";
import type { JSX } from "react";

/**
 * Collector setup: the organisation's install key, the one-line command that
 * uses it, and direct binary downloads.
 *
 * One install key covers the whole fleet — IT deploys it once. Each machine
 * exchanges it for its own credential during enrollment, which is what makes a
 * single lost laptop revocable without rotating the fleet's key.
 *
 * SHIELD: Settings → Collection & deployment shows these cards across tabs.
 * The state lives in CollectorSetupProvider so a key created on one tab still
 * fills in the commands and configurations on the others.
 */

import KeyDestination from "@/components/(playground)/common/key-destination";
import ExtensionPolicy from "@/components/(playground)/collector/extension-policy";
import ConnectBrowser from "@/components/(playground)/collector/connect-browser";
import ProxySetup from "@/components/(playground)/collector/proxy-setup";
import IdeSetup from "@/components/(playground)/collector/ide-setup";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, Copy, Download, KeyRound, Loader2, Plus, Radar, Trash2 } from "lucide-react";
import copy from "copy-to-clipboard";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import LinuxSvg from "@/components/svg/linux";
import MacSvg from "@/components/svg/mac";
import WindowsSvg from "@/components/svg/windows";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type OsId = "macos" | "linux" | "windows";

type InstallKey = {
	id: string;
	name: string;
	keyPrefix: string;
	createdAt: string;
	revokedAt: string | null;
	enrollCount: number;
};

type CliTarget = {
	os: "darwin" | "linux" | "windows";
	arch: string;
	file: string;
	label: string;
	size?: number;
	url: string;
	installer?: boolean;
	signed?: boolean;
};

const TOAST_ID = "collector-setup";
const KEY_PLACEHOLDER = "<install-key>";

const OS_OPTIONS: { id: OsId; label: string; icon: (props: { className?: string }) => JSX.Element }[] = [
	{ id: "macos", label: "macOS", icon: MacSvg },
	{ id: "linux", label: "Linux", icon: LinuxSvg },
	{ id: "windows", label: "Windows", icon: WindowsSvg },
];

function detectOs(): OsId {
	if (typeof navigator === "undefined") return "macos";
	const platform =
		(navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
		navigator.platform ||
		navigator.userAgent ||
		"";
	const p = platform.toLowerCase();
	if (p.includes("win")) return "windows";
	if (p.includes("linux") || p.includes("x11")) return "linux";
	return "macos";
}

function installCommand(os: OsId, server: string, key: string) {
	if (os === "windows") {
		return [
			`$env:SHIELD360_INSTALL_KEY = "${key}"`,
			`iwr -useb ${server}/api/cli/install.ps1 | iex`,
		].join("\n");
	}
	return `curl -fsSL ${server}/api/cli/install.sh | SHIELD360_INSTALL_KEY=${key} sh`;
}

function formatSize(bytes?: number) {
	if (!bytes) return "";
	return `${Math.round(bytes / 1024 / 1024)} MB`;
}

function useSetupState() {
	const m = getMessage();
	const [activeOs, setActiveOs] = useState<OsId>("macos");
	const [server, setServer] = useState("");
	const [copied, setCopied] = useState(false);
	// The key itself exists only in the create response.
	const [freshKey, setFreshKey] = useState<string | null>(null);

	const { data: keys, fireRequest: fetchKeys } = useFetchWrapper<InstallKey[]>();
	const { data: targets, fireRequest: fetchTargets } = useFetchWrapper<CliTarget[]>();
	const { fireRequest: createKey, isLoading: isCreating } = useFetchWrapper<{ installKey: string }>();
	const { fireRequest: revokeKey } = useFetchWrapper();

	const refreshKeys = useCallback(() => {
		fetchKeys({ requestType: "GET", url: "/api/collector/install-keys" });
	}, [fetchKeys]);

	useEffect(() => {
		setActiveOs(detectOs());
		if (typeof window !== "undefined") setServer(window.location.origin);
		refreshKeys();
		fetchTargets({ requestType: "GET", url: "/api/cli/targets" });
	}, [refreshKeys, fetchTargets]);

	useEffect(() => {
		if (!copied) return;
		const id = window.setTimeout(() => setCopied(false), 1800);
		return () => window.clearTimeout(id);
	}, [copied]);

	const activeKey = useMemo(
		() => (keys || []).find((key) => !key.revokedAt),
		[keys]
	);

	const command = useMemo(
		() => installCommand(activeOs, server || "https://your-shield360-server", freshKey || KEY_PLACEHOLDER),
		[activeOs, server, freshKey]
	);

	const osTargets = useMemo(() => {
		const want = activeOs === "macos" ? "darwin" : activeOs;
		return (targets || []).filter((t) => t.os === want);
	}, [targets, activeOs]);

	// Signed builds install without the operating system objecting, so the
	// warning only belongs on unsigned ones.
	const unsignedDownloads = useMemo(
		() => osTargets.some((t) => !t.signed),
		[osTargets]
	);

	const handleCreateKey = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		createKey({
			requestType: "POST",
			url: "/api/collector/install-keys",
			body: JSON.stringify({ name: `Fleet key ${new Date().toISOString().slice(0, 10)}` }),
			successCb: (data?: { installKey?: string }) => {
				if (data?.installKey) setFreshKey(data.installKey);
				toast.success(m.COLLECTOR_SETUP_KEY_CREATED, { id: TOAST_ID });
				refreshKeys();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	const handleRevokeKey = (id: string) => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		revokeKey({
			requestType: "DELETE",
			url: `/api/collector/install-keys/${id}`,
			successCb: () => {
				setFreshKey(null);
				toast.success(m.COLLECTOR_SETUP_KEY_REVOKED, { id: TOAST_ID });
				refreshKeys();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	return {
		activeOs,
		setActiveOs,
		server: server || "https://your-shield360-server",
		copied,
		setCopied,
		freshKey,
		keys,
		targets,
		isCreating,
		activeKey,
		command,
		osTargets,
		unsignedDownloads,
		handleCreateKey,
		handleRevokeKey,
	};
}

type SetupState = ReturnType<typeof useSetupState>;

const SetupContext = createContext<SetupState | null>(null);

export function CollectorSetupProvider({ children }: { children: ReactNode }) {
	const state = useSetupState();
	return <SetupContext.Provider value={state}>{children}</SetupContext.Provider>;
}

function useSetup(): SetupState {
	const state = useContext(SetupContext);
	if (!state) throw new Error("CollectorSetup cards need a CollectorSetupProvider");
	return state;
}

function InstallKeyCard() {
	const m = getMessage();
	const { freshKey, keys, isCreating, activeKey, handleCreateKey, handleRevokeKey } = useSetup();
	return (
		<Card>
			<CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
				<CardTitle className="flex items-center gap-2 text-sm font-medium">
					<KeyRound className="size-4" />
					{m.COLLECTOR_SETUP_KEY_TITLE}
				</CardTitle>
				<Button size="sm" variant={activeKey ? "ghost" : "default"} onClick={handleCreateKey} disabled={isCreating}>
					{isCreating ? <Loader2 className="mr-1.5 size-3.5 animate-spin" /> : <Plus className="mr-1.5 size-3.5" />}
					{activeKey ? m.COLLECTOR_SETUP_KEY_ROTATE : m.COLLECTOR_SETUP_KEY_CREATE}
				</Button>
			</CardHeader>
			<CardContent className="space-y-3">
				<KeyDestination />
				{freshKey && (
					<div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-800 dark:bg-emerald-950/30">
						<p className="mb-2 text-xs text-emerald-700 dark:text-emerald-300">
							{m.COLLECTOR_SETUP_KEY_ONCE}
						</p>
						<div className="flex items-center gap-2">
							<code className="flex-1 overflow-x-auto whitespace-nowrap rounded-sm bg-white px-2 py-1.5 font-mono text-xs text-stone-800 dark:bg-stone-900 dark:text-stone-200">
								{freshKey}
							</code>
							<Button
								size="sm"
								variant="ghost"
								onClick={() => {
									copy(freshKey);
									toast.success(m.COPIED_TO_CLIPBOARD, { id: TOAST_ID });
								}}
							>
								<Copy className="size-3.5" />
							</Button>
						</div>
					</div>
				)}

				{(keys || []).filter((key) => !key.revokedAt).length === 0 && !freshKey ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.COLLECTOR_SETUP_KEY_NONE}</p>
				) : (
					<ul className="divide-y divide-stone-200 dark:divide-stone-800">
						{(keys || [])
							.filter((key) => !key.revokedAt)
							.map((key) => (
								<li key={key.id} className="flex items-center justify-between py-2 text-sm">
									<div className="min-w-0">
										<p className="truncate font-medium text-stone-700 dark:text-stone-200">{key.name}</p>
										<p className="font-mono text-xs text-stone-500 dark:text-stone-400">
											{key.keyPrefix} · {key.enrollCount} {m.COLLECTOR_SETUP_KEY_ENROLLED}
										</p>
									</div>
									<Button size="sm" variant="ghost" onClick={() => handleRevokeKey(key.id)}>
										<Trash2 className="mr-1.5 size-3.5" />
										{m.COLLECTOR_SETUP_KEY_REVOKE}
									</Button>
								</li>
							))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}

function InstallCommandCard() {
	const m = getMessage();
	const { activeOs, setActiveOs, copied, setCopied, freshKey, command } = useSetup();
	return (
		<Card>
			<CardHeader className="pb-3">
				<CardTitle className="text-sm font-medium">{m.COLLECTOR_SETUP_COMMAND_TITLE}</CardTitle>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.COLLECTOR_SETUP_COMMAND_HINT}</p>
			</CardHeader>
			<CardContent className="space-y-3">
				<div className="grid grid-cols-3 gap-2">
					{OS_OPTIONS.map((os) => {
						const Icon = os.icon;
						const isActive = activeOs === os.id;
						return (
							<button
								key={os.id}
								type="button"
								onClick={() => setActiveOs(os.id)}
								aria-pressed={isActive}
								className={`flex flex-col items-center justify-center gap-1.5 rounded-lg border px-3 py-2.5 transition-colors ${
									isActive
										? "border-stone-900 bg-stone-100 text-stone-900 dark:border-stone-100 dark:bg-stone-800 dark:text-stone-100"
										: "border-stone-200 text-stone-500 hover:border-stone-300 hover:text-stone-700 dark:border-stone-700 dark:text-stone-400 dark:hover:border-stone-600 dark:hover:text-stone-300"
								}`}
							>
								<Icon className="size-5" />
								<span className="text-xs font-medium">{os.label}</span>
							</button>
						);
					})}
				</div>

				<div className="relative rounded-lg bg-stone-50 p-3 dark:bg-stone-900">
					<pre className="overflow-x-auto whitespace-pre-wrap pr-9 font-mono text-xs text-stone-800 dark:text-stone-200">
						{command}
					</pre>
					<button
						type="button"
						onClick={() => {
							copy(command);
							setCopied(true);
						}}
						title={m.COPY_SNIPPET}
						className="absolute right-2 top-2 rounded-md p-1.5 text-stone-400 transition-colors hover:bg-stone-200 hover:text-stone-600 dark:hover:bg-stone-800 dark:hover:text-stone-200"
					>
						{copied ? <Check className="size-4 text-emerald-500" /> : <Copy className="size-4" />}
					</button>
				</div>
				{!freshKey && (
					<p className="text-xs text-stone-500 dark:text-stone-400">
						{m.COLLECTOR_SETUP_KEY_PLACEHOLDER_HINT}
					</p>
				)}
			</CardContent>
		</Card>
	);
}

function DownloadsCard() {
	const m = getMessage();
	const { activeOs, osTargets, unsignedDownloads } = useSetup();
	return (
		<Card>
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-sm font-medium">
					<Download className="size-4" />
					{m.COLLECTOR_SETUP_DOWNLOADS_TITLE}
				</CardTitle>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.COLLECTOR_SETUP_DOWNLOADS_HINT}</p>
			</CardHeader>
			<CardContent className="space-y-3">
				{osTargets.length === 0 ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.COLLECTOR_SETUP_DOWNLOADS_NONE}</p>
				) : (
					<div className="flex flex-wrap gap-2">
						{osTargets.map((target) => (
							<a
								key={target.file}
								href={target.url}
								className={`inline-flex items-center gap-2 rounded-md border px-3 py-2 text-xs font-medium transition-colors ${
									target.installer
										? "border-stone-900 text-stone-900 hover:bg-stone-100 dark:border-stone-100 dark:text-stone-100 dark:hover:bg-stone-800"
										: "border-stone-200 text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-200 dark:hover:bg-stone-800"
								}`}
							>
								<Download className="size-3.5" />
								{target.label}
								{target.size ? (
									<span className="text-stone-400 dark:text-stone-500">{formatSize(target.size)}</span>
								) : null}
							</a>
						))}
					</div>
				)}

				{osTargets.length > 0 && unsignedDownloads && (
					<div className="rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/20">
						<p className="text-xs text-amber-800 dark:text-amber-300">
							{activeOs === "macos"
								? m.COLLECTOR_SETUP_DOWNLOAD_MACOS_NOTE
								: activeOs === "windows"
									? m.COLLECTOR_SETUP_DOWNLOAD_WINDOWS_NOTE
									: m.COLLECTOR_SETUP_DOWNLOAD_LINUX_NOTE}
						</p>
						{activeOs === "macos" && (
							<code className="mt-2 block overflow-x-auto whitespace-nowrap rounded-sm bg-white px-2 py-1.5 font-mono text-[11px] text-stone-800 dark:bg-stone-900 dark:text-stone-200">
								{m.COLLECTOR_SETUP_DOWNLOAD_MACOS_COMMAND}
							</code>
						)}
						<p className="mt-2 text-xs text-stone-600 dark:text-stone-400">
							{m.COLLECTOR_SETUP_DOWNLOADS_PREFER_COMMAND}
						</p>
					</div>
				)}
			</CardContent>
		</Card>
	);
}

function AutodetectNote() {
	const m = getMessage();
	return (
		<Card className="border-blue-200 bg-blue-50/50 dark:border-blue-900/50 dark:bg-blue-950/20">
			<CardContent className="flex items-start gap-3 py-3">
				<Radar className="mt-0.5 size-4 shrink-0 text-blue-600 dark:text-blue-500" />
				<div>
					<p className="text-sm font-medium text-stone-700 dark:text-stone-200">
						{m.COLLECTOR_SETUP_AUTODETECT_TITLE}
					</p>
					<p className="mt-1 text-xs leading-relaxed text-stone-600 dark:text-stone-400">
						{m.COLLECTOR_SETUP_AUTODETECT_BODY}
					</p>
				</div>
			</CardContent>
		</Card>
	);
}

function BrowserCards() {
	const { server, freshKey } = useSetup();
	return (
		<>
			{/* SHIELD: the managed-browser policy for the Shield360 browser extension. */}
			<ExtensionPolicy server={server} installKey={freshKey} />
			{/* SHIELD: connection codes for the extension installed without device management. */}
			<ConnectBrowser server={server} />
		</>
	);
}

function ProxyCard() {
	const { server, freshKey, targets } = useSetup();
	// SHIELD: the AI proxy: connected proxies, the settings they enforce, and setup.
	return <ProxySetup server={server} installKey={freshKey} targets={targets} />;
}

function IdeCards() {
	const { server, freshKey } = useSetup();
	// SHIELD: the Shield360 VS Code extension and VS Code's extensions policy.
	return <IdeSetup server={server} installKey={freshKey} />;
}

function SetupHeading() {
	const m = getMessage();
	return (
		<div>
			<h2 className="text-lg font-semibold text-stone-800 dark:text-stone-100">{m.COLLECTOR_SETUP_TITLE}</h2>
			<p className="mt-1 text-sm text-stone-500 dark:text-stone-400">{m.COLLECTOR_SETUP_DESCRIPTION}</p>
		</div>
	);
}

export type SetupSection = "collectors" | "browser" | "proxy" | "ide";

/** One tab's cards; the install key heads each, as the copy points to it "above". */
export function CollectorSetupSection({ section }: { section: SetupSection }) {
	return (
		<div className="flex w-full max-w-3xl flex-col gap-4">
			{section === "collectors" && <SetupHeading />}
			<InstallKeyCard />
			{section === "collectors" && (
				<>
					<InstallCommandCard />
					<DownloadsCard />
					<AutodetectNote />
				</>
			)}
			{section === "browser" && <BrowserCards />}
			{section === "proxy" && <ProxyCard />}
			{section === "ide" && <IdeCards />}
		</div>
	);
}

function AllCards({ compact }: { compact: boolean }) {
	return (
		<div className={`flex w-full flex-col gap-4 ${compact ? "" : "max-w-3xl"}`}>
			{!compact && <SetupHeading />}
			<InstallKeyCard />
			<InstallCommandCard />
			<BrowserCards />
			<ProxyCard />
			<DownloadsCard />
			<AutodetectNote />
		</div>
	);
}

export default function CollectorSetup({ compact = false }: { compact?: boolean }) {
	return (
		<CollectorSetupProvider>
			<AllCards compact={compact} />
		</CollectorSetupProvider>
	);
}
