"use client";

// SHIELD: application logs — the Logs tab with nothing to show: either the
// filters and range match nothing, or the application has not sent logs yet,
// so both are said, with how to send them.

import Link from "next/link";
import { SETUP_TABS, setupTabLink } from "@/lib/platform/connect/setup-links";
import { FileText } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";
import { LOGS_SNIPPET_OTLP, LOGS_SNIPPET_PYTHON, LOGS_SNIPPET_TYPESCRIPT } from "./logs-snippets";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

// Plain blocks, not the syntax-highlighted code block: this renders inside
// the Telemetry list, which should not load a highlighter for three short
// snippets.
function Snippet({ code }: { code: string }) {
	return (
		<pre className="overflow-x-auto rounded-md border border-stone-200 bg-stone-50 p-3 font-mono text-xs text-stone-800 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-200">
			<code>{code}</code>
		</pre>
	);
}

export default function LogsEmptyState() {
	// SHIELD: workspace isolation — Setup is Engineering's page; Security's logs show the snippets alone.
	const inWorkspace = useWorkspaceHref();
	const gettingStarted = inWorkspace(setupTabLink(SETUP_TABS.logs));
	const m = getMessage();
	return (
		<div
			data-testid="logs-empty-state"
			className="rounded-md border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-300"
		>
			<div className="flex items-center gap-2 font-medium text-stone-900 dark:text-stone-100">
				<FileText className="h-4 w-4" aria-hidden />
				{m.LOGS_EMPTY_TITLE}
			</div>
			<p className="mt-1 text-stone-500 dark:text-stone-400">{m.LOGS_EMPTY_BODY}</p>
			<Tabs defaultValue="python" className="mt-4">
				<TabsList>
					<TabsTrigger value="python">{m.LOGS_EMPTY_TAB_PYTHON}</TabsTrigger>
					<TabsTrigger value="typescript">{m.LOGS_EMPTY_TAB_TYPESCRIPT}</TabsTrigger>
					<TabsTrigger value="otlp">{m.LOGS_EMPTY_TAB_OTLP}</TabsTrigger>
				</TabsList>
				<TabsContent value="python">
					<Snippet code={LOGS_SNIPPET_PYTHON} />
				</TabsContent>
				<TabsContent value="typescript">
					<Snippet code={LOGS_SNIPPET_TYPESCRIPT} />
				</TabsContent>
				<TabsContent value="otlp">
					<Snippet code={LOGS_SNIPPET_OTLP} />
				</TabsContent>
			</Tabs>
			<p className="mt-3 text-xs text-stone-500 dark:text-stone-400">
				{m.LOGS_EMPTY_PRIVACY}
				{gettingStarted ? (
					<>
						{" "}
						<Link className="text-primary underline-offset-2 hover:underline" href={gettingStarted}>
							{m.LOGS_EMPTY_GETTING_STARTED}
						</Link>
					</>
				) : null}
			</p>
		</div>
	);
}
