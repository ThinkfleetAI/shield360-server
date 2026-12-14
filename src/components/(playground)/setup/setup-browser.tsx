"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import CodeBlock from "@/components/common/code-block";
import { BROWSER_KEY_PLACEHOLDER, CORS_SNIPPET, npmSnippet, scriptSnippet } from "@/components/(playground)/browser-rum/snippets";
import getMessage from "@/constants/messages";
import { BROWSER_PATH } from "@/lib/platform/browser-rum/shared";

// SHIELD: browser monitoring (RUM) — the Setup page's Browser tab: make a
// browser key, add the Web SDK by npm or a script tag, and link browser
// requests to backend traces.

const HEADING = "mb-2 text-sm font-semibold text-stone-900 dark:text-stone-100";
const BODY = "mb-2 text-xs text-stone-600 dark:text-stone-400";
const LINK = "font-medium text-primary hover:underline";

export default function SetupBrowser() {
	const m = getMessage();
	const [endpoint, setEndpoint] = useState("https://app.shield360.ai");
	useEffect(() => setEndpoint(window.location.origin), []);
	return (
		<div className="flex flex-col gap-4" data-testid="setup-browser">
			<section className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
				<h2 className={HEADING}>{m.SETUP_BROWSER_KEY_TITLE}</h2>
				<p className={BODY}>
					{m.SETUP_BROWSER_KEY_BODY}{" "}
					<Link className={LINK} href="/settings/browser-keys">
						{m.BROWSER_KEYS_TITLE}
					</Link>
				</p>
			</section>
			<section className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
				<h2 className={HEADING}>{m.SETUP_BROWSER_INSTALL_TITLE}</h2>
				<p className={BODY}>{m.SETUP_BROWSER_NPM}</p>
				<CodeBlock className="text-xs" code={npmSnippet(BROWSER_KEY_PLACEHOLDER, endpoint)} language="typescript" />
				<p className={`${BODY} mt-3`}>{m.SETUP_BROWSER_SCRIPT}</p>
				<CodeBlock className="text-xs" code={scriptSnippet(BROWSER_KEY_PLACEHOLDER, endpoint)} language="html" />
			</section>
			<section className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
				<h2 className={HEADING}>{m.SETUP_BROWSER_TRACES_TITLE}</h2>
				<p className={BODY}>{m.SETUP_BROWSER_TRACES_BODY}</p>
				<CodeBlock className="text-xs" code={CORS_SNIPPET} language="bash" />
				<p className={`${BODY} mt-3`}>
					{m.SETUP_BROWSER_PRIVACY}{" "}
					<Link className={LINK} href={BROWSER_PATH}>
						{m.BROWSER_TITLE}
					</Link>
				</p>
			</section>
		</div>
	);
}
