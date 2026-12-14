"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import CodeBlock from "@/components/common/code-block";
import getMessage from "@/constants/messages";
import { COLLECTION_LINKS } from "@/lib/platform/collector/collection-links";

// SHIELD: installing the collector on a company's computers, from what was
// Getting started. Install keys and downloads stay in Deployment settings.

const HEADING = "mb-2 mt-5 text-sm font-semibold text-stone-900 dark:text-stone-100";
const BODY = "mb-2 text-xs text-stone-600 dark:text-stone-400";
const LINK = "font-medium text-primary hover:underline";

export default function SetupCollector() {
	const m = getMessage();
	const [url, setUrl] = useState("");
	useEffect(() => setUrl(window.location.origin), []);
	return (
		<div className="flex flex-col rounded-lg border border-stone-200 p-4 dark:border-stone-800" data-testid="setup-collector">
			<p className={BODY}>{m.SETUP_COLLECTOR_INTRO}</p>
			<h2 className={HEADING}>{m.SETUP_COLLECTOR_KEY_TITLE}</h2>
			<p className={BODY}>
				{m.SETUP_COLLECTOR_KEY_BODY}{" "}
				<Link className={LINK} href={COLLECTION_LINKS.collectors}>
					{m.SETUP_DEPLOYMENT_LINK}
				</Link>
				.
			</p>
			<h2 className={HEADING}>{m.SETUP_COLLECTOR_INSTALL_TITLE}</h2>
			<p className={BODY}>{m.SETUP_COLLECTOR_ENROLL_BODY}</p>
			<CodeBlock className="text-xs" code={`SHIELD360_INSTALL_KEY=<your install key> \\\n  shield360 collector enroll --url ${url}`} language="bash" />
			<p className={`${BODY} mt-3`}>{m.SETUP_COLLECTOR_SERVICE_BODY}</p>
			<CodeBlock className="text-xs" code="sudo shield360 collector install" language="bash" />
			<p className={`${BODY} mt-3`}>{m.SETUP_COLLECTOR_NETWORK_NOTE}</p>
			<h2 className={HEADING}>{m.SETUP_COLLECTOR_WATCH_TITLE}</h2>
			<p className={BODY}>
				{m.SETUP_COLLECTOR_WATCH_BODY}{" "}
				{/* SHIELD: workspace isolation — Visibility is Security's page; it is named, not linked. */}
				<span className="font-medium">{m.SETUP_COLLECTOR_WATCH_VISIBILITY}</span>{" "}
				{m.SETUP_COLLECTOR_WATCH_AND}{" "}
				{/* SHIELD: landing — Home is gone; the Security command center is Security's page, so it is named, not linked. */}
				<span className="font-medium">{m.SETUP_COLLECTOR_WATCH_HOME}</span>
				.
			</p>
		</div>
	);
}
