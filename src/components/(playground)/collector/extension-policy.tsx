"use client";

/**
 * SHIELD: the browser extension panel on the collector setup screen. It shows
 * which extension build this deployment serves (/api/extension/info), offers
 * the downloads, and generates the device-management configuration that
 * force-installs it from this server and hands it the server URL and install
 * key (managed storage, extension/managed-schema.json). The key only fills in
 * while it is shown once after creating or rotating it. When the extension is
 * also listed in the Chrome Web Store (SHIELD360_EXTENSION_STORE_ID), the
 * policy can install that copy instead.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Copy, Download, ExternalLink, Globe, Loader2, RotateCw } from "lucide-react";
import copy from "copy-to-clipboard";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";
import { POLICY_LINKS } from "@/lib/platform/collector/policy-links";
import {
	EXTENSION_ID_PLACEHOLDER,
	LINUX_POLICY_PATH,
	WEB_STORE_UPDATE_URL,
	googleAdminPolicyJson,
	linuxPolicyJson,
	macosPlists,
	safeExtensionId,
	updateManifestUrl,
	windowsRegFile,
	type ExtensionSource,
	type MdmInput,
} from "@/lib/platform/extension/mdm-config";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type ExtensionInfo = {
	/** The Chrome Web Store copy's ID and listing, when it is listed there. */
	storeId?: string | null;
	storeUrl?: string | null;
	available: boolean;
	signed: boolean;
	id: string | null;
	version: string | null;
	baseUrl: string | null;
	updateUrl: string | null;
	downloadCrx?: string;
	downloadZip?: string;
	/** SHIELD: why force-installing from this server would fail, or null. */
	signingProblem?: "not_bundled" | "unsigned_build" | "crx_missing" | "id_unknown" | null;
};

const MUTED = "text-xs text-stone-500 dark:text-stone-400";

export function CopyBlock({ text, label }: { text: string; label?: string }) {
	const m = getMessage();
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const id = window.setTimeout(() => setCopied(false), 1800);
		return () => window.clearTimeout(id);
	}, [copied]);
	return (
		<div className="space-y-1">
			{label && <p className="text-xs font-medium text-stone-700 dark:text-stone-300">{label}</p>}
			<div className="relative rounded-lg bg-stone-50 p-3 dark:bg-stone-900">
				<pre className="max-h-72 overflow-auto whitespace-pre pr-9 font-mono text-xs text-stone-800 dark:text-stone-200">{text}</pre>
				<button
					type="button"
					onClick={() => {
						copy(text);
						setCopied(true);
					}}
					title={m.COPY_SNIPPET}
					aria-label={label ? `${m.COPY_SNIPPET}: ${label}` : m.COPY_SNIPPET}
					className="absolute right-2 top-2 rounded-md p-1.5 text-stone-400 transition-colors hover:bg-stone-200 hover:text-stone-600 dark:hover:bg-stone-800 dark:hover:text-stone-200"
				>
					{copied ? <Check className="size-4 text-emerald-500" /> : <Copy className="size-4" />}
				</button>
			</div>
		</div>
	);
}

export function Notice({ tone, children }: { tone: "amber" | "stone"; children: React.ReactNode }) {
	const classes =
		tone === "amber"
			? "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/20 dark:text-amber-300"
			: "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";
	return <div className={`rounded-lg border p-3 text-xs ${classes}`}>{children}</div>;
}

function Status({ info }: { info: ExtensionInfo }) {
	const m = getMessage();
	const rows: [string, string][] = [
		[m.COLLECTOR_SETUP_EXTENSION_ID_LABEL, info.id || m.COLLECTOR_SETUP_EXTENSION_UNKNOWN],
		[m.COLLECTOR_SETUP_EXTENSION_VERSION_LABEL, info.version || m.COLLECTOR_SETUP_EXTENSION_UNKNOWN],
		[m.COLLECTOR_SETUP_EXTENSION_BUILD_LABEL, info.signed ? m.COLLECTOR_SETUP_EXTENSION_SIGNED : m.COLLECTOR_SETUP_EXTENSION_NOT_SIGNED],
		...(info.storeId ? ([[m.COLLECTOR_SETUP_EXTENSION_STORE_ID_LABEL, info.storeId]] as [string, string][]) : []),
		...(info.updateUrl ? ([[m.COLLECTOR_SETUP_EXTENSION_UPDATE_URL_LABEL, info.updateUrl]] as [string, string][]) : []),
	];
	return (
		<dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
			{rows.map(([label, value]) => (
				<div key={label} className="contents">
					<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
					<dd className="break-all font-mono text-stone-800 dark:text-stone-200">{value}</dd>
				</div>
			))}
		</dl>
	);
}

/**
 * SHIELD: a self-hosted image without a signed .crx cannot be force-installed
 * by Intune, Group Policy, Jamf or Google Admin: say so plainly, why, and how
 * to fix it, before an administrator rolls out a policy that fails everywhere.
 */
export function SigningWarning({ info }: { info: ExtensionInfo }) {
	const m = getMessage();
	const problem = info.signingProblem && info.signingProblem !== "not_bundled" ? info.signingProblem : "unsigned_build";
	return (
		<div
			role="alert"
			className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
		>
			<p className="flex items-start gap-2 font-semibold">
				<AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
				{m.COLLECTOR_SETUP_EXTENSION_SIGNING_TITLE}
			</p>
			<p className="mt-1">{m.COLLECTOR_SETUP_EXTENSION_SIGNING_REASON(problem)}</p>
			<p className="mt-2 font-medium">{m.COLLECTOR_SETUP_EXTENSION_SIGNING_FIX_TITLE}</p>
			<ol className="mt-1 list-decimal space-y-0.5 pl-5">
				{(info.storeId
					? m.COLLECTOR_SETUP_EXTENSION_SIGNING_FIX_STORE
					: problem === "id_unknown"
						? m.COLLECTOR_SETUP_EXTENSION_SIGNING_FIX_ID
						: m.COLLECTOR_SETUP_EXTENSION_SIGNING_FIX).map((step) => (
					<li key={step}>{step}</li>
				))}
			</ol>
		</div>
	);
}

function Downloads({ info }: { info: ExtensionInfo }) {
	const m = getMessage();
	if (!info.downloadCrx && !info.downloadZip && !info.storeUrl) return null;
	return (
		<div className="space-y-2">
			<div className="flex flex-wrap gap-2">
				{info.storeUrl && (
					<Button asChild size="sm" variant="outline">
						<a href={info.storeUrl} target="_blank" rel="noopener noreferrer">
							<ExternalLink className="mr-1.5 size-3.5" />
							{m.COLLECTOR_SETUP_EXTENSION_STORE_LINK}
						</a>
					</Button>
				)}
				{info.downloadCrx && (
					<Button asChild size="sm" variant="outline">
						<a href={info.downloadCrx} download>
							<Download className="mr-1.5 size-3.5" />
							{m.COLLECTOR_SETUP_EXTENSION_DOWNLOAD_CRX}
						</a>
					</Button>
				)}
				{info.downloadZip && (
					<Button asChild size="sm" variant="outline">
						<a href={info.downloadZip} download>
							<Download className="mr-1.5 size-3.5" />
							{m.COLLECTOR_SETUP_EXTENSION_DOWNLOAD_ZIP}
						</a>
					</Button>
				)}
			</div>
			{/* Opening a self-hosted .crx by hand fails in Chrome; say so before someone tries. */}
			{info.downloadCrx && <p className={MUTED}>{m.COLLECTOR_SETUP_EXTENSION_CRX_HINT}</p>}
		</div>
	);
}

function Configuration({ input, hasKey }: { input: MdmInput; hasKey: boolean }) {
	const store = input.source === "store";
	const m = getMessage();
	const id = safeExtensionId(input.extensionId);
	const configs = useMemo(
		() => ({
			chromeReg: windowsRegFile("chrome", input),
			edgeReg: windowsRegFile("edge", input),
			chromePlists: macosPlists("chrome", input),
			edgePlists: macosPlists("edge", input),
			google: googleAdminPolicyJson(input),
			linux: linuxPolicyJson(input),
			updateUrl: input.source === "store" ? WEB_STORE_UPDATE_URL : updateManifestUrl(input.baseUrl),
		}),
		[input]
	);

	return (
		<div className="space-y-3">
			<Notice tone="amber">
				<span className="flex items-start gap-2">
					<AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
					{m.COLLECTOR_SETUP_EXTENSION_CREDENTIAL_WARNING}
				</span>
			</Notice>
			{!hasKey && <p className={MUTED}>{m.COLLECTOR_SETUP_EXTENSION_KEY_HINT}</p>}
			{id === EXTENSION_ID_PLACEHOLDER && <Notice tone="amber">{m.COLLECTOR_SETUP_EXTENSION_ID_MISSING}</Notice>}

			<Tabs defaultValue="chrome-windows">
				<TabsList className="h-auto flex-wrap justify-start">
					<TabsTrigger value="chrome-windows">{m.COLLECTOR_SETUP_EXTENSION_TAB_CHROME_WINDOWS}</TabsTrigger>
					<TabsTrigger value="edge-windows">{m.COLLECTOR_SETUP_EXTENSION_TAB_EDGE_WINDOWS}</TabsTrigger>
					<TabsTrigger value="macos">{m.COLLECTOR_SETUP_EXTENSION_TAB_MACOS}</TabsTrigger>
					<TabsTrigger value="google-admin">{m.COLLECTOR_SETUP_EXTENSION_TAB_GOOGLE_ADMIN}</TabsTrigger>
					<TabsTrigger value="linux">{m.COLLECTOR_SETUP_EXTENSION_TAB_LINUX}</TabsTrigger>
				</TabsList>

				<TabsContent value="chrome-windows" className="space-y-2">
					<p className={MUTED}>{m.COLLECTOR_SETUP_EXTENSION_WINDOWS_HINT}</p>
					<CopyBlock text={configs.chromeReg} />
				</TabsContent>

				<TabsContent value="edge-windows" className="space-y-2">
					<p className={MUTED}>{m.COLLECTOR_SETUP_EXTENSION_WINDOWS_HINT}</p>
					<CopyBlock text={configs.edgeReg} />
				</TabsContent>

				<TabsContent value="macos" className="space-y-3">
					<p className={MUTED}>{m.COLLECTOR_SETUP_EXTENSION_MACOS_HINT}</p>
					{(
						[
							[m.COLLECTOR_SETUP_EXTENSION_MACOS_CHROME, configs.chromePlists],
							[m.COLLECTOR_SETUP_EXTENSION_MACOS_EDGE, configs.edgePlists],
						] as const
					).map(([browser, payloads]) => (
						<div key={browser} className="space-y-2">
							<p className="text-xs font-semibold text-stone-800 dark:text-stone-200">{browser}</p>
							{payloads.map((payload) => (
								<CopyBlock
									key={payload.domain}
									label={m.COLLECTOR_SETUP_EXTENSION_MACOS_DOMAIN(payload.domain)}
									text={payload.plist}
								/>
							))}
						</div>
					))}
				</TabsContent>

				<TabsContent value="google-admin" className="space-y-2">
					<ol className="list-decimal space-y-1 pl-5 text-xs text-stone-600 dark:text-stone-300">
						{(store ? m.COLLECTOR_SETUP_EXTENSION_GOOGLE_STEPS_STORE : m.COLLECTOR_SETUP_EXTENSION_GOOGLE_STEPS).map((step) => (
							<li key={step}>{step}</li>
						))}
					</ol>
					<CopyBlock label={store ? m.COLLECTOR_SETUP_EXTENSION_STORE_ID_LABEL : m.COLLECTOR_SETUP_EXTENSION_ID_LABEL} text={id} />
					{!store && <CopyBlock label={m.COLLECTOR_SETUP_EXTENSION_UPDATE_URL_LABEL} text={configs.updateUrl} />}
					<CopyBlock label={m.COLLECTOR_SETUP_EXTENSION_GOOGLE_POLICY_LABEL} text={configs.google} />
				</TabsContent>

				<TabsContent value="linux" className="space-y-2">
					<p className={MUTED}>{m.COLLECTOR_SETUP_EXTENSION_LINUX_HINT(LINUX_POLICY_PATH)}</p>
					<CopyBlock text={configs.linux} />
				</TabsContent>
			</Tabs>

			<p className={MUTED}>{m.COLLECTOR_SETUP_EXTENSION_ENFORCE_HINT}</p>
		</div>
	);
}

export default function ExtensionPolicy({ server, installKey }: { server: string; installKey: string | null }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	// SHIELD: with a store listing, the store copy is the default: it needs no
	// signed build on this server and updates itself.
	const [source, setSource] = useState<ExtensionSource | null>(null);
	const { data: info, error, isLoading, fireRequest } = useFetchWrapper<ExtensionInfo>();

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/extension/info" });
	}, [fireRequest]);

	useEffect(() => {
		load();
	}, [load]);

	// The configured public address wins over the address this page was
	// opened at, the same one the update manifest uses.
	const baseUrl = info?.baseUrl || server;
	const effectiveSource: ExtensionSource = info?.storeId ? (source ?? "store") : "self";
	const input = useMemo<MdmInput>(
		() => ({
			extensionId: effectiveSource === "store" ? (info?.storeId ?? null) : (info?.id ?? null),
			baseUrl,
			installKey,
			source: effectiveSource,
		}),
		[effectiveSource, info?.storeId, info?.id, baseUrl, installKey]
	);

	let body: React.ReactNode;
	if (isLoading && !info) {
		body = (
			<p className={`flex items-center gap-2 ${MUTED}`}>
				<Loader2 className="size-3.5 animate-spin" />
				{m.COLLECTOR_SETUP_EXTENSION_LOADING}
			</p>
		);
	} else if (error && !info) {
		body = (
			<Notice tone="amber">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<span>{m.COLLECTOR_SETUP_EXTENSION_ERROR}</span>
					<Button type="button" size="xs" variant="outline" onClick={load}>
						<RotateCw className="mr-1 size-3" />
						{m.COLLECTOR_SETUP_EXTENSION_RETRY}
					</Button>
				</div>
			</Notice>
		);
	} else if (!info) {
		body = null;
	} else if (!info.available && !info.storeId) {
		body = <Notice tone="stone">{m.COLLECTOR_SETUP_EXTENSION_UNAVAILABLE}</Notice>;
	} else {
		body = (
			<>
				<Status info={info} />
				{info.available && !info.signed && <SigningWarning info={info} />}
				<Downloads info={info} />
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((value) => !value)}
					className="inline-flex items-center gap-1 text-xs font-medium text-stone-700 hover:underline dark:text-stone-200"
				>
					{open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
					{open ? m.COLLECTOR_SETUP_EXTENSION_HIDE : m.COLLECTOR_SETUP_EXTENSION_SHOW}
				</button>
				{open && info.storeId && info.available && (
					<div className="flex flex-wrap items-center gap-2 text-xs">
						<span className="text-stone-500 dark:text-stone-400">{m.COLLECTOR_SETUP_EXTENSION_SOURCE_LABEL}</span>
						{(
							[
								["store", m.COLLECTOR_SETUP_EXTENSION_SOURCE_STORE],
								["self", m.COLLECTOR_SETUP_EXTENSION_SOURCE_SELF],
							] as const
						).map(([value, label]) => (
							<Button
								key={value}
								type="button"
								size="xs"
								variant={effectiveSource === value ? "default" : "outline"}
								aria-pressed={effectiveSource === value}
								onClick={() => setSource(value)}
							>
								{label}
							</Button>
						))}
					</div>
				)}
				{open && <Configuration input={input} hasKey={Boolean(installKey)} />}
			</>
		);
	}

	return (
		<Card>
			<CardHeader className="pb-3">
				<CardTitle className="flex items-center gap-2 text-sm font-medium">
					<Globe className="size-4" />
					{m.COLLECTOR_SETUP_EXTENSION_TITLE}
				</CardTitle>
				<p className={MUTED}>{m.COLLECTOR_SETUP_EXTENSION_HINT}</p>
				{/* SHIELD: central policy — where what browsers enforce is set. */}
				<p className={MUTED}>
					{m.CENTRAL_POLICY_EXTENSION_SETTINGS}{" "}
					<a href={POLICY_LINKS.sensitiveData} className="font-medium text-stone-700 hover:underline dark:text-stone-200">
						{m.CENTRAL_POLICY_LINK_SENSITIVE}
					</a>
					{" · "}
					<a href={POLICY_LINKS.aiTools} className="font-medium text-stone-700 hover:underline dark:text-stone-200">
						{m.CENTRAL_POLICY_LINK_AI_TOOLS}
					</a>
				</p>
			</CardHeader>
			<CardContent className="space-y-3">{body}</CardContent>
		</Card>
	);
}
