"use client";

import Link from "next/link";
import CodeBlock from "@/components/common/code-block";
import {
	HOST_COLLECTOR_CONFIG,
	HOST_COLLECTOR_ENV,
	SYSTEM_METRICS_SNIPPET_PYTHON,
	SYSTEM_METRICS_SNIPPET_TYPESCRIPT,
} from "@/components/(playground)/infrastructure/collector-snippets";
import { LOGS_SNIPPET_PYTHON, LOGS_SNIPPET_TYPESCRIPT } from "@/components/(playground)/observability/logs-snippets";
import getMessage from "@/constants/messages";

// SHIELD: an app's logs and its servers' metrics, from what was Getting
// started. The same snippets the Logs tab's empty state shows.

const HEADING = "mb-2 text-sm font-semibold text-stone-900 dark:text-stone-100";
const BODY = "mb-2 text-xs text-stone-600 dark:text-stone-400";
const LINK = "font-medium text-primary hover:underline";

export default function SetupLogs() {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-4" data-testid="setup-logs">
			<section className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
				<h2 className={HEADING}>{m.SETUP_LOGS_TITLE}</h2>
				<p className={BODY}>{m.GETTING_STARTED_BUILDERS_LOGS_BODY}</p>
				<CodeBlock className="text-xs" code={LOGS_SNIPPET_PYTHON} language="python" />
				<CodeBlock className="mt-2 text-xs" code={LOGS_SNIPPET_TYPESCRIPT} language="typescript" />
				<p className={`${BODY} mt-3`}>{m.GETTING_STARTED_BUILDERS_LOGS_NOTE}</p>
			</section>
			<section className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
				<h2 className={HEADING}>{m.GETTING_STARTED_BUILDERS_INFRA_TITLE}</h2>
				<p className={BODY}>{m.GETTING_STARTED_BUILDERS_INFRA_SDK}</p>
				<CodeBlock className="text-xs" code={SYSTEM_METRICS_SNIPPET_PYTHON} language="python" />
				<CodeBlock className="mt-2 text-xs" code={SYSTEM_METRICS_SNIPPET_TYPESCRIPT} language="typescript" />
				<p className={`${BODY} mt-3`}>{m.GETTING_STARTED_BUILDERS_INFRA_COLLECTOR}</p>
				<CodeBlock className="text-xs" code={HOST_COLLECTOR_CONFIG} language="yaml" />
				<CodeBlock className="mt-2 text-xs" code={HOST_COLLECTOR_ENV} language="bash" />
				<p className={`${BODY} mt-3`}>
					{m.GETTING_STARTED_BUILDERS_INFRA_NOTE}{" "}
					<Link className={LINK} href="/telemetry/infrastructure">
						{m.INFRA_TITLE}
					</Link>
					{" · "}
					<Link className={LINK} href="/telemetry/uptime">
						{m.UPTIME_TITLE}
					</Link>
				</p>
			</section>
		</div>
	);
}
