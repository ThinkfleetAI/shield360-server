"use client";

/**
 * SHIELD: the Shield360 VS Code extension (ide/vscode) on the collector setup
 * screen: the managed settings that enrol it with the install key, connection
 * codes for editors without device management, and VS Code's own
 * AllowedExtensions policy generated from the AI tools policy
 * (/api/collector/ide-policy), which is what actually blocks AI extensions.
 */

import { useCallback, useEffect, useMemo } from "react";
import Link from "next/link";
import { Code2, Loader2, ShieldBan } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import ConnectBrowser from "@/components/(playground)/collector/connect-browser";
import { CopyBlock, Notice } from "@/components/(playground)/collector/extension-policy";
import getMessage from "@/constants/messages";
import { ideManagedSettingsJson, type IdeExtensionDecision } from "@/lib/platform/collector/ide-policy";
import { POLICY_LINKS } from "@/lib/platform/collector/policy-links";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const MUTED = "text-xs text-stone-500 dark:text-stone-400";

type IdePolicy = {
	allowed: Record<string, boolean>;
	decisions: IdeExtensionDecision[];
	settingsJson: string;
	windowsReg: string;
	macosPlist: string;
};

const names = (list: IdeExtensionDecision[]) => list.map((d) => d.name).filter((n, i, all) => all.indexOf(n) === i).join(", ");

function ManagedSettings({ server, installKey }: { server: string; installKey: string | null }) {
	const m = getMessage();
	const text = useMemo(() => ideManagedSettingsJson(server, installKey), [server, installKey]);
	return (
		<Card>
			<CardHeader className="space-y-1 pb-3">
				<CardTitle className="flex items-center gap-2 text-sm font-medium">
					<Code2 className="size-4" />
					{m.COLLECTOR_SETUP_IDE_TITLE}
				</CardTitle>
				<p className={MUTED}>{m.COLLECTOR_SETUP_IDE_HINT}</p>
			</CardHeader>
			<CardContent className="space-y-2">
				<CopyBlock text={text} label={m.COLLECTOR_SETUP_IDE_SETTINGS_LABEL} />
				<p className={MUTED}>{m.COLLECTOR_SETUP_IDE_SETTINGS_HINT}</p>
			</CardContent>
		</Card>
	);
}

function ExtensionsPolicy() {
	const m = getMessage();
	const { data, fireRequest, isLoading, isFetched, error } = useFetchWrapper<IdePolicy>();
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/collector/ide-policy" });
	}, [fireRequest]);
	useEffect(() => load(), [load]);

	const blocked = data?.decisions.filter((d) => d.action === "block") ?? [];
	const warned = data?.decisions.filter((d) => d.action === "warn") ?? [];

	return (
		<Card>
			<CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-3">
				<div className="space-y-1">
					<CardTitle className="flex items-center gap-2 text-sm font-medium">
						<ShieldBan className="size-4" />
						{m.COLLECTOR_SETUP_IDE_POLICY_TITLE}
					</CardTitle>
					<p className={MUTED}>{m.COLLECTOR_SETUP_IDE_POLICY_HINT}</p>
				</div>
				<Button asChild size="sm" variant="ghost">
					<Link href={POLICY_LINKS.aiTools}>{m.COLLECTOR_SETUP_IDE_POLICY_EDIT}</Link>
				</Button>
			</CardHeader>
			<CardContent className="space-y-3">
				{isLoading || !isFetched ? (
					<p className={`flex items-center gap-2 ${MUTED}`}>
						<Loader2 className="size-3.5 animate-spin" />
						{m.COLLECTOR_SETUP_IDE_POLICY_LOADING}
					</p>
				) : error || !data ? (
					<Notice tone="amber">
						<span className="flex items-center justify-between gap-3">
							{m.COLLECTOR_SETUP_IDE_POLICY_ERROR}
							<Button size="sm" variant="outline" onClick={load}>
								{m.COLLECTOR_SETUP_EXTENSION_RETRY}
							</Button>
						</span>
					</Notice>
				) : (
					<>
						{blocked.length ? (
							<p className="text-xs text-stone-700 dark:text-stone-300">{m.COLLECTOR_SETUP_IDE_POLICY_BLOCKED(names(blocked))}</p>
						) : (
							<Notice tone="stone">{m.COLLECTOR_SETUP_IDE_POLICY_NONE_BLOCKED}</Notice>
						)}
						{warned.length ? <p className={MUTED}>{m.COLLECTOR_SETUP_IDE_POLICY_WARNED(names(warned))}</p> : null}
						<Tabs defaultValue="windows">
							<TabsList className="h-auto flex-wrap justify-start">
								<TabsTrigger value="windows">{m.COLLECTOR_SETUP_IDE_TAB_WINDOWS}</TabsTrigger>
								<TabsTrigger value="macos">{m.COLLECTOR_SETUP_IDE_TAB_MACOS}</TabsTrigger>
								<TabsTrigger value="settings">{m.COLLECTOR_SETUP_IDE_TAB_SETTINGS}</TabsTrigger>
							</TabsList>
							<TabsContent value="windows" className="space-y-2">
								<CopyBlock text={data.windowsReg} />
								<p className={MUTED}>{m.COLLECTOR_SETUP_IDE_WINDOWS_HINT}</p>
							</TabsContent>
							<TabsContent value="macos" className="space-y-2">
								<CopyBlock text={data.macosPlist} />
								<p className={MUTED}>{m.COLLECTOR_SETUP_IDE_MACOS_HINT}</p>
							</TabsContent>
							<TabsContent value="settings" className="space-y-2">
								<CopyBlock text={data.settingsJson} />
								<p className={MUTED}>{m.COLLECTOR_SETUP_IDE_SETTINGS_FILE_HINT}</p>
							</TabsContent>
						</Tabs>
						<p className={MUTED}>{m.COLLECTOR_SETUP_IDE_FORKS_NOTE}</p>
					</>
				)}
			</CardContent>
		</Card>
	);
}

export default function IdeSetup({ server, installKey }: { server: string; installKey: string | null }) {
	const m = getMessage();
	return (
		<>
			<ManagedSettings server={server} installKey={installKey} />
			<ConnectBrowser
				server={server}
				copy={{
					title: m.COLLECTOR_SETUP_IDE_CONNECT_TITLE,
					hint: m.COLLECTOR_SETUP_IDE_CONNECT_HINT,
					expires: m.COLLECTOR_SETUP_IDE_CONNECT_EXPIRES,
					note: m.COLLECTOR_SETUP_IDE_CONNECT_NOTE,
				}}
			/>
			<ExtensionsPolicy />
		</>
	);
}
