"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { Code2, Download, Laptop, Puzzle, TerminalSquare } from "lucide-react";
import CodeBlock from "@/components/common/code-block";
import getMessage from "@/constants/messages";
import { COLLECTION_TABS, collectionTabLink } from "@/lib/platform/collector/collection-links";
import { SETUP_TABS, setupTabLink } from "@/lib/platform/connect/setup-links";
import { cn } from "@/lib/utils";

// SHIELD: the Setup page's "Shield360 tools" tab — everything Shield360 ships
// to install on a machine, in one place: the CLI, the computer collector, the
// browser extension and the editor extension. Each card reads what this
// deployment actually serves, so a button never points at a file it lacks.

type CliTarget = { file: string; label: string; os: string; arch: string; installer?: boolean; url: string; version?: string; size?: number };
type ExtensionInfo = { available: boolean; storeUrl: string | null; version: string | null };
type IdeInfo = { available: boolean; version: string | null; download: string | null; size: number | null };
type Loaded<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "failed" };

function useJson<T>(url: string): Loaded<T> {
	const [value, setValue] = useState<Loaded<T>>({ state: "loading" });
	useEffect(() => {
		let cancelled = false;
		fetch(url)
			.then(async (response) => {
				if (!response.ok) throw new Error(String(response.status));
				const body = await response.json();
				if (!cancelled) setValue({ state: "ready", data: (body?.data ?? body) as T });
			})
			.catch(() => !cancelled && setValue({ state: "failed" }));
		return () => {
			cancelled = true;
		};
	}, [url]);
	return value;
}

/** The visitor's platform, to put its download first. */
export function guessOs(userAgent: string): "darwin" | "windows" | "linux" | null {
	if (/Mac OS X|Macintosh/i.test(userAgent)) return "darwin";
	if (/Windows/i.test(userAgent)) return "windows";
	if (/Linux|X11/i.test(userAgent)) return "linux";
	return null;
}

const mb = (bytes?: number | null) => (bytes ? `${(bytes / 1_048_576).toFixed(1)} MB` : "");

const CARD = "flex flex-col gap-3 rounded-xl border border-stone-200 bg-white p-5 shadow-xs dark:border-stone-800 dark:bg-stone-950";
const BODY = "text-xs leading-relaxed text-stone-600 dark:text-stone-400";
const LINK = "font-medium text-primary hover:underline";
const BUTTON =
	"inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-white shadow-xs hover:bg-primary/90 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50";
const BUTTON_QUIET =
	"inline-flex items-center gap-1.5 rounded-md border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-200 dark:hover:bg-stone-900";

function Status({ tone, children }: { tone: "ready" | "soon" | "checking"; children: ReactNode }) {
	return (
		<span
			className={cn(
				"rounded-full border px-2 py-0.5 text-[11px] font-medium",
				tone === "ready" && "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300",
				tone === "soon" && "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300",
				tone === "checking" && "border-stone-200 bg-stone-50 text-stone-500 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-400"
			)}
		>
			{children}
		</span>
	);
}

function Card({ icon, title, status, testId, children }: { icon: ReactNode; title: string; status: ReactNode; testId: string; children: ReactNode }) {
	return (
		<section className={CARD} data-testid={testId} aria-label={title}>
			<div className="flex items-start justify-between gap-3">
				<div className="flex items-center gap-3">
					<span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">{icon}</span>
					<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h2>
				</div>
				{status}
			</div>
			{children}
		</section>
	);
}

export default function SetupTools() {
	const m = getMessage();
	const [origin, setOrigin] = useState("https://app.shield360.ai");
	const [os, setOs] = useState<ReturnType<typeof guessOs>>(null);
	useEffect(() => {
		setOrigin(window.location.origin);
		setOs(guessOs(window.navigator.userAgent));
	}, []);
	const cli = useJson<CliTarget[]>("/api/cli/targets");
	const extension = useJson<ExtensionInfo>("/api/extension/info");
	const ide = useJson<IdeInfo>("/api/ide/info");

	const targets = cli.state === "ready" && Array.isArray(cli.data) ? cli.data : [];
	const mine = targets.filter((t) => os && t.os === os);
	const shown = (mine.length ? mine : targets).slice(0, 4);
	const cliVersion = targets[0]?.version;

	const checking = <Status tone="checking">{m.SETUP_TOOLS_CHECKING}</Status>;

	return (
		<div className="flex flex-col gap-4" data-testid="setup-tools">
			<p className={BODY}>{m.SETUP_TOOLS_INTRO}</p>
			<div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
				<Card
					icon={<TerminalSquare className="h-5 w-5" aria-hidden />}
					title={m.SETUP_TOOLS_CLI_TITLE}
					testId="setup-tool-cli"
					status={cli.state === "loading" ? checking : targets.length ? <Status tone="ready">{m.SETUP_TOOLS_AVAILABLE(cliVersion)}</Status> : <Status tone="soon">{m.SETUP_TOOLS_NOT_SERVED}</Status>}
				>
					<p className={BODY}>{m.SETUP_TOOLS_CLI_BODY}</p>
					<p className={BODY}>{m.SETUP_TOOLS_CLI_ONE_LINE}</p>
					<CodeBlock className="text-xs" code={`curl -fsSL ${origin}/api/cli/install-cli.sh | sh`} language="bash" />
					<CodeBlock className="text-xs" code={`irm ${origin}/api/cli/install-cli.ps1 | iex`} language="powershell" />
					{shown.length ? (
						<div className="flex flex-wrap gap-2">
							{shown.map((t, i) => (
								<a key={t.file} href={t.url} className={i === 0 && mine.length ? BUTTON : BUTTON_QUIET} download>
									<Download className="h-3.5 w-3.5" aria-hidden />
									{t.label}
									{t.size ? <span className="opacity-70">· {mb(t.size)}</span> : null}
								</a>
							))}
						</div>
					) : null}
				</Card>

				<Card
					icon={<Laptop className="h-5 w-5" aria-hidden />}
					title={m.SETUP_TOOLS_COLLECTOR_TITLE}
					testId="setup-tool-collector"
					status={cli.state === "loading" ? checking : targets.length ? <Status tone="ready">{m.SETUP_TOOLS_READY}</Status> : <Status tone="soon">{m.SETUP_TOOLS_NOT_SERVED}</Status>}
				>
					<p className={BODY}>{m.SETUP_TOOLS_COLLECTOR_BODY}</p>
					<CodeBlock className="text-xs" code={`curl -fsSL ${origin}/api/cli/install.sh | SHIELD360_INSTALL_KEY=<your install key> sh`} language="bash" />
					<p className={BODY}>
						<Link className={LINK} href={collectionTabLink(COLLECTION_TABS.collectors)}>
							{m.SETUP_TOOLS_COLLECTOR_KEY_LINK}
						</Link>
						{" · "}
						<Link className={LINK} href={setupTabLink(SETUP_TABS.collector)}>
							{m.SETUP_TOOLS_COLLECTOR_GUIDE_LINK}
						</Link>
					</p>
				</Card>

				<Card
					icon={<Puzzle className="h-5 w-5" aria-hidden />}
					title={m.SETUP_TOOLS_EXTENSION_TITLE}
					testId="setup-tool-extension"
					status={
						extension.state === "loading" ? (
							checking
						) : extension.state === "ready" && extension.data.storeUrl ? (
							<Status tone="ready">{m.SETUP_TOOLS_IN_STORE}</Status>
						) : extension.state === "ready" && extension.data.available ? (
							<Status tone="ready">{m.SETUP_TOOLS_MANAGED_ONLY}</Status>
						) : (
							<Status tone="soon">{m.SETUP_TOOLS_STORE_SOON}</Status>
						)
					}
				>
					<p className={BODY}>{m.SETUP_TOOLS_EXTENSION_BODY}</p>
					<div className="flex flex-wrap gap-2">
						{extension.state === "ready" && extension.data.storeUrl ? (
							<a href={extension.data.storeUrl} target="_blank" rel="noreferrer" className={BUTTON}>
								<Puzzle className="h-3.5 w-3.5" aria-hidden />
								{m.SETUP_TOOLS_EXTENSION_STORE}
							</a>
						) : null}
						<Link href={collectionTabLink(COLLECTION_TABS.browser)} className={extension.state === "ready" && extension.data.storeUrl ? BUTTON_QUIET : BUTTON}>
							{m.SETUP_TOOLS_EXTENSION_MANAGE}
						</Link>
					</div>
					<p className={BODY}>{m.SETUP_TOOLS_EXTENSION_CODES}</p>
				</Card>

				<Card
					icon={<Code2 className="h-5 w-5" aria-hidden />}
					title={m.SETUP_TOOLS_IDE_TITLE}
					testId="setup-tool-ide"
					status={
						ide.state === "loading" ? (
							checking
						) : ide.state === "ready" && ide.data.available ? (
							<Status tone="ready">{m.SETUP_TOOLS_AVAILABLE(ide.data.version ?? undefined)}</Status>
						) : (
							<Status tone="soon">{m.SETUP_TOOLS_NOT_SERVED}</Status>
						)
					}
				>
					<p className={BODY}>{m.SETUP_TOOLS_IDE_BODY}</p>
					{ide.state === "ready" && ide.data.available && ide.data.download ? (
						<>
							<div className="flex flex-wrap gap-2">
								<a href={ide.data.download} className={BUTTON} download>
									<Download className="h-3.5 w-3.5" aria-hidden />
									{m.SETUP_TOOLS_IDE_DOWNLOAD}
									{ide.data.size ? <span className="opacity-70">· {mb(ide.data.size)}</span> : null}
								</a>
							</div>
							<p className={BODY}>{m.SETUP_TOOLS_IDE_INSTALL}</p>
							<CodeBlock
								className="text-xs"
								code={`curl -fsSLO ${origin}${ide.data.download}\ncode --install-extension shield360-ide.vsix    # VS Code\ncursor --install-extension shield360-ide.vsix  # Cursor`}
								language="bash"
							/>
						</>
					) : null}
					<p className={BODY}>
						<Link className={LINK} href={collectionTabLink(COLLECTION_TABS.ide)}>
							{m.SETUP_TOOLS_IDE_MANAGE}
						</Link>
					</p>
				</Card>
			</div>
		</div>
	);
}
