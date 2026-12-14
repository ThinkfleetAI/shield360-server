"use client";

/**
 * SHIELD: one-line server install — Linux or Windows, host metrics, log files
 * and a syslog listener, turned into the one command for the server
 * (lib/platform/connect/server-install.ts). No key is shown: the person sets
 * SHIELD360_API_KEY on the server.
 */

import { useMemo, useState } from "react";
import CodeBlock from "@/components/common/code-block";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { DEFAULT_SERVER_INSTALL, serverInstallSnippets, serverLogPath, syslogAddress, type ServerInstall, type ServerOs } from "@/lib/platform/connect/server-install";
import { cn } from "@/lib/utils";

const HINT = "text-xs text-stone-500 dark:text-stone-400";

export default function ServerBuilder({ url }: { url: string }) {
	const m = getMessage();
	const [s, setS] = useState<ServerInstall>(DEFAULT_SERVER_INSTALL);
	const [filesText, setFilesText] = useState("");
	const files = filesText.split("\n").map((f) => f.trim()).filter(Boolean);
	const badFiles = files.filter((f) => !serverLogPath(s.os, f));
	const badListen = s.syslogListen.trim() !== "" && !syslogAddress(s.syslogListen);
	const snippets = useMemo(() => serverInstallSnippets(url, { ...s, files }), [url, s, filesText]); // eslint-disable-line react-hooks/exhaustive-deps

	return (
		<div className="flex flex-col gap-4" data-testid="server-builder">
			<div className="flex gap-2" role="group" aria-label={m.SERVER_BUILDER_OS}>
				{(["linux", "windows"] as ServerOs[]).map((os) => (
					<button
						key={os}
						type="button"
						aria-pressed={s.os === os}
						onClick={() => setS({ ...s, os })}
						className={cn(
							"rounded-md border px-3 py-1.5 text-xs font-medium",
							s.os === os ? "border-primary bg-primary/10 text-primary" : "border-stone-200 text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
						)}
					>
						{m.SERVER_BUILDER_OS_LABELS[os]}
					</button>
				))}
			</div>
			<p className={HINT}>{s.os === "linux" ? m.SERVER_BUILDER_LINUX_DEFAULT : m.SERVER_BUILDER_WINDOWS_DEFAULT}</p>

			<div className="flex items-start justify-between gap-3 rounded-md border border-stone-200 p-2.5 dark:border-stone-800 sm:max-w-md">
				<div>
					<label htmlFor="server-host-metrics" className="text-sm font-medium text-stone-900 dark:text-stone-100">
						{m.SERVER_BUILDER_HOST_METRICS}
					</label>
					<p className={HINT}>{m.SERVER_BUILDER_HOST_METRICS_HINT}</p>
				</div>
				<Switch id="server-host-metrics" checked={s.hostMetrics} onCheckedChange={(v) => setS({ ...s, hostMetrics: v })} aria-label={m.SERVER_BUILDER_HOST_METRICS} />
			</div>

			<label className="flex max-w-xl flex-col gap-1 text-xs font-medium text-stone-700 dark:text-stone-300">
				{m.SERVER_BUILDER_FILES}
				<Textarea rows={2} className="font-mono text-xs" spellCheck={false} placeholder={s.os === "linux" ? "/var/log/nginx/*.log" : "C:\\inetpub\\logs\\LogFiles\\*\\*.log"} value={filesText} onChange={(e) => setFilesText(e.target.value)} />
				<span className={badFiles.length ? "text-xs text-red-600 dark:text-red-400" : HINT}>{badFiles.length ? m.SERVER_BUILDER_FILES_INVALID(badFiles[0]) : m.SERVER_BUILDER_FILES_HINT}</span>
			</label>

			<label className="flex max-w-xs flex-col gap-1 text-xs font-medium text-stone-700 dark:text-stone-300">
				{m.SERVER_BUILDER_SYSLOG}
				<Input className="h-8 font-mono text-xs" placeholder="127.0.0.1:5514" value={s.syslogListen} onChange={(e) => setS({ ...s, syslogListen: e.target.value })} aria-invalid={badListen} />
				<span className={badListen ? "text-xs text-red-600 dark:text-red-400" : HINT}>{badListen ? m.SERVER_BUILDER_SYSLOG_INVALID : m.SERVER_BUILDER_SYSLOG_HINT}</span>
			</label>

			<div className="flex flex-col gap-3">
				{snippets.map((snippet) => (
					<div key={snippet.id} className="flex flex-col gap-1">
						<p className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.SETUP_GUIDES_SNIPPETS[snippet.id]}</p>
						<CodeBlock className="text-xs" code={snippet.code} language={snippet.language} />
					</div>
				))}
			</div>
			<p className={HINT}>{m.SERVER_BUILDER_UPDATE_HINT}</p>
		</div>
	);
}
