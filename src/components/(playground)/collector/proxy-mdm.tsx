"use client";

/**
 * SHIELD: "Push with MDM" in the AI proxy panel. Builds the files an admin
 * pushes to every machine — Claude Code managed settings, a Codex
 * config.toml, and machine-wide environment variables for Windows, macOS and
 * Linux — pointed at the hosted proxy, a local proxy, or a container. The
 * text comes from lib/platform/collector/proxy-mdm; nothing is sent anywhere.
 */

import { useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyBlock, Notice } from "@/components/(playground)/collector/extension-policy";
import getMessage from "@/constants/messages";
import {
	CLAUDE_MANAGED_SETTINGS_PATHS,
	LAUNCH_AGENT_PATH,
	LINUX_ENVIRONMENT_PATH,
	MDM_OS_LIST,
	claudeManagedSettings,
	claudeMobileconfig,
	codexBuiltinToml,
	codexProviderToml,
	intunePowerShell,
	linuxEnvironment,
	macLaunchAgent,
	mdmBase,
	mdmEnvVars,
	mdmNeedsToken,
	normaliseProxyUrl,
	windowsReg,
	type MdmMode,
} from "@/lib/platform/collector/proxy-mdm";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const SECTION_TITLE = "text-xs font-semibold text-stone-800 dark:text-stone-200";

export default function ProxyMdm({ hostedUrl, proxyKey }: { hostedUrl: string | null; proxyKey: string | null }) {
	const m = getMessage();
	const [mode, setMode] = useState<MdmMode>(hostedUrl ? "hosted" : "local");
	const [containerUrl, setContainerUrl] = useState("");
	// The hosted proxy can go away (deployment change); fall back to local.
	const active: MdmMode = mode === "hosted" && !hostedUrl ? "local" : mode;
	const withToken = mdmNeedsToken(active);
	const base = mdmBase({ mode: active, hostedUrl, proxyKey, containerUrl });
	const containerInvalid = active === "container" && containerUrl.trim() !== "" && !normaliseProxyUrl(containerUrl);

	const files = useMemo(() => {
		const vars = mdmEnvVars(base, withToken);
		return {
			claudeSettings: claudeManagedSettings(base, withToken),
			claudeProfile: claudeMobileconfig(base, withToken),
			codexBuiltin: codexBuiltinToml(base),
			codexProvider: codexProviderToml(base, withToken),
			reg: windowsReg(vars),
			intune: intunePowerShell(vars),
			launchAgent: macLaunchAgent(vars),
			linux: linuxEnvironment(vars),
		};
	}, [base, withToken]);

	const modes: { value: MdmMode; label: string }[] = [
		...(hostedUrl ? [{ value: "hosted" as const, label: m.PROXY_MDM_MODE_HOSTED }] : []),
		{ value: "local", label: m.PROXY_MDM_MODE_LOCAL },
		{ value: "container", label: m.PROXY_MDM_MODE_CONTAINER },
	];

	let modeHint: React.ReactNode;
	if (active === "hosted") {
		modeHint = <p className={MUTED}>{proxyKey ? m.PROXY_MDM_HOSTED_KEY_FILLED : m.PROXY_MDM_HOSTED_KEY_MISSING}</p>;
	} else if (active === "local") {
		modeHint = <p className={MUTED}>{m.PROXY_MDM_LOCAL_HINT}</p>;
	} else {
		modeHint = (
			<div className="space-y-2">
				<label className="flex max-w-md flex-col gap-1">
					<span className={MUTED}>{m.PROXY_MDM_CONTAINER_URL_LABEL}</span>
					<Input
						value={containerUrl}
						maxLength={512}
						onChange={(e) => setContainerUrl(e.target.value)}
						placeholder={m.PROXY_MDM_CONTAINER_URL_PLACEHOLDER}
						aria-invalid={containerInvalid}
						className="h-8 text-xs"
					/>
				</label>
				{containerInvalid && <p className="text-xs text-red-600 dark:text-red-400">{m.PROXY_MDM_CONTAINER_URL_INVALID}</p>}
				<p className={MUTED}>{m.PROXY_MDM_CONTAINER_HINT}</p>
			</div>
		);
	}

	return (
		<section className="space-y-3" data-testid="proxy-mdm">
			<div className="space-y-1">
				<p className={SECTION_TITLE}>{m.PROXY_MDM_TITLE}</p>
				<p className={MUTED}>{m.PROXY_MDM_HINT}</p>
			</div>
			<div className="flex flex-wrap gap-1" role="group" aria-label={m.PROXY_MDM_MODE_LABEL}>
				{modes.map((option) => (
					<button
						key={option.value}
						type="button"
						aria-pressed={active === option.value}
						onClick={() => setMode(option.value)}
						className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
							active === option.value
								? "border-stone-900 bg-stone-100 text-stone-900 dark:border-stone-100 dark:bg-stone-800 dark:text-stone-100"
								: "border-stone-200 text-stone-500 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-400 dark:hover:bg-stone-800"
						}`}
					>
						{option.label}
					</button>
				))}
			</div>
			{modeHint}
			{(active === "hosted" || withToken) && <Notice tone="amber">{m.PROXY_MDM_SECRET_WARNING}</Notice>}

			<Tabs defaultValue="claude">
				<TabsList className="h-auto flex-wrap justify-start">
					<TabsTrigger value="claude">{m.PROXY_MDM_TOOL_CLAUDE}</TabsTrigger>
					<TabsTrigger value="codex">{m.PROXY_MDM_TOOL_CODEX}</TabsTrigger>
					<TabsTrigger value="env">{m.PROXY_MDM_TOOL_ENV}</TabsTrigger>
				</TabsList>
				<TabsContent value="claude" className="space-y-3">
					<CopyBlock label={m.PROXY_MDM_CLAUDE_SETTINGS} text={files.claudeSettings} />
					<div className="space-y-1">
						<p className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.PROXY_MDM_CLAUDE_PATHS}</p>
						<dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
							{MDM_OS_LIST.map((os) => (
								<div key={os} className="contents">
									<dt className="text-stone-500 dark:text-stone-400">{m.PROXY_SETUP_OS_LABELS[os]}</dt>
									<dd className="break-all font-mono text-stone-800 dark:text-stone-200">{CLAUDE_MANAGED_SETTINGS_PATHS[os]}</dd>
								</div>
							))}
						</dl>
						<p className={MUTED}>{m.PROXY_MDM_CLAUDE_HINT}</p>
						{withToken && <p className={MUTED}>{m.PROXY_MDM_CLAUDE_HEADERS_HINT}</p>}
					</div>
					<div className="space-y-1">
						<CopyBlock label={m.PROXY_MDM_CLAUDE_MOBILECONFIG} text={files.claudeProfile} />
						<p className={MUTED}>{m.PROXY_MDM_CLAUDE_MOBILECONFIG_HINT}</p>
					</div>
				</TabsContent>
				<TabsContent value="codex" className="space-y-3">
					{!withToken && (
						<div className="space-y-1">
							<CopyBlock label={m.PROXY_MDM_CODEX_BUILTIN} text={files.codexBuiltin} />
							<p className={MUTED}>{m.PROXY_MDM_CODEX_BUILTIN_HINT}</p>
						</div>
					)}
					<div className="space-y-1">
						<CopyBlock label={m.PROXY_MDM_CODEX_PROVIDER} text={files.codexProvider} />
						<p className={MUTED}>{m.PROXY_MDM_CODEX_PROVIDER_HINT}</p>
					</div>
					<p className={MUTED}>{m.PROXY_MDM_CODEX_ENV_HINT}</p>
				</TabsContent>
				<TabsContent value="env" className="space-y-3">
					<p className={MUTED}>{m.PROXY_MDM_ENV_HINT}</p>
					<Tabs defaultValue="windows">
						<TabsList className="h-auto flex-wrap justify-start">
							<TabsTrigger value="windows">{m.PROXY_SETUP_OS_LABELS.windows}</TabsTrigger>
							<TabsTrigger value="macos">{m.PROXY_SETUP_OS_LABELS.macos}</TabsTrigger>
							<TabsTrigger value="linux">{m.PROXY_SETUP_OS_LABELS.linux}</TabsTrigger>
						</TabsList>
						<TabsContent value="windows" className="space-y-3">
							<CopyBlock label={m.PROXY_MDM_ENV_REG("HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment")} text={files.reg} />
							<CopyBlock label={m.PROXY_MDM_ENV_INTUNE} text={files.intune} />
						</TabsContent>
						<TabsContent value="macos" className="space-y-1">
							<CopyBlock label={m.PROXY_MDM_ENV_LAUNCH_AGENT(LAUNCH_AGENT_PATH)} text={files.launchAgent} />
							<p className={MUTED}>{m.PROXY_MDM_ENV_LAUNCH_AGENT_HINT}</p>
						</TabsContent>
						<TabsContent value="linux" className="space-y-1">
							<CopyBlock label={m.PROXY_MDM_ENV_LINUX(LINUX_ENVIRONMENT_PATH)} text={files.linux} />
						</TabsContent>
					</Tabs>
				</TabsContent>
			</Tabs>

			<Notice tone="stone">
				<p className="font-medium">{m.PROXY_MDM_COVERS_TITLE}</p>
				<p>{m.PROXY_MDM_COVERS}</p>
			</Notice>
		</section>
	);
}
