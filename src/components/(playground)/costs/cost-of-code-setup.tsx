"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";
import CodeBlock from "@/components/common/code-block";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";

// SHIELD: how to get an application's model calls onto Cost of code. Open by
// default when the page has nothing to show, folded away once it does.

const DOCS_URL = "https://docs.shield360.ai/latest/shield360/costs/cost-of-code";

const envBlock = (origin: string) => `export SHIELD360_URL=${origin}
export SHIELD360_API_KEY=<your API key>`;

// SHIELD: the Python SDK is not on PyPI yet, so this starts the app with the CLI, as Setup does.
const PYTHON = `shield360 run -- python app.py`;

const TYPESCRIPT = `npm install shield360

// index.ts — before the model client is created
import shield360 from "shield360";

shield360.init({ applicationName: "checkout-api", environment: "production" });`;

const ROUTES_PYTHON = `pip install opentelemetry-instrumentation-fastapi

from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
FastAPIInstrumentor.instrument_app(app)   # Flask, Django: the matching package`;

const ROUTES_TYPESCRIPT = `npm install @opentelemetry/instrumentation @opentelemetry/instrumentation-http @opentelemetry/instrumentation-express

// after shield360.init(...)
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { ExpressInstrumentation } from "@opentelemetry/instrumentation-express";

registerInstrumentations({
  instrumentations: [new HttpInstrumentation(), new ExpressInstrumentation()],
});`;

const BUILD = `export SHIELD360_SERVICE_VERSION=1.42.0
export SHIELD360_GIT_COMMIT=$(git rev-parse HEAD)
export SHIELD360_GIT_REPOSITORY_URL=https://github.com/acme/checkout-api`;

function Step({ title, help, children }: { title: string; help: string; children?: React.ReactNode }) {
	return (
		<li className="flex flex-col gap-2">
			<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{title}</p>
			<p className="text-xs text-stone-500 dark:text-stone-400">{help}</p>
			{children}
		</li>
	);
}

export default function CostOfCodeSetup({ defaultOpen }: { defaultOpen: boolean }) {
	const m = getMessage();
	const [open, setOpen] = useState(defaultOpen);
	const [origin, setOrigin] = useState("https://app.shield360.ai");

	useEffect(() => setOpen(defaultOpen), [defaultOpen]);
	useEffect(() => {
		if (typeof window !== "undefined") setOrigin(window.location.origin);
	}, []);

	return (
		<section className="rounded-md border border-stone-200 dark:border-stone-800">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				aria-expanded={open}
				className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
			>
				<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.COST_OF_CODE_SETUP_TITLE}</span>
				<span className="flex items-center gap-1 text-xs text-stone-500 dark:text-stone-400">
					{open ? m.COST_OF_CODE_SETUP_HIDE : m.COST_OF_CODE_SETUP_SHOW}
					{open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
				</span>
			</button>

			{open ? (
				<div className="flex flex-col gap-5 border-t border-stone-200 px-4 py-4 dark:border-stone-800">
					<p className="max-w-3xl text-sm text-stone-600 dark:text-stone-300">{m.COST_OF_CODE_SETUP_INTRO}</p>

					<ol className="flex max-w-4xl flex-col gap-5">
						<Step title={m.COST_OF_CODE_SETUP_STEP_KEY} help={m.COST_OF_CODE_SETUP_STEP_KEY_HELP}>
							<Link href="/settings/api-keys" className="text-xs font-medium text-primary hover:underline">
								{m.COST_OF_CODE_SETUP_STEP_KEY_LINK}
							</Link>
							<CodeBlock className="text-xs" language="bash" code={envBlock(origin)} />
						</Step>

						<Step title={m.COST_OF_CODE_SETUP_STEP_INSTALL} help={m.COST_OF_CODE_SETUP_STEP_INSTALL_HELP}>
							<Tabs defaultValue="python">
								<TabsList>
									<TabsTrigger value="python">Python</TabsTrigger>
									<TabsTrigger value="typescript">TypeScript</TabsTrigger>
								</TabsList>
								<TabsContent value="python">
									<CodeBlock className="text-xs" language="python" code={PYTHON} />
								</TabsContent>
								<TabsContent value="typescript">
									<CodeBlock className="text-xs" language="typescript" code={TYPESCRIPT} />
								</TabsContent>
							</Tabs>
						</Step>

						<Step title={m.COST_OF_CODE_SETUP_STEP_CODE} help={m.COST_OF_CODE_SETUP_STEP_CODE_HELP}>
							<Tabs defaultValue="python">
								<TabsList>
									<TabsTrigger value="python">Python</TabsTrigger>
									<TabsTrigger value="typescript">TypeScript</TabsTrigger>
								</TabsList>
								<TabsContent value="python">
									<CodeBlock className="text-xs" language="python" code={ROUTES_PYTHON} />
								</TabsContent>
								<TabsContent value="typescript">
									<CodeBlock className="text-xs" language="typescript" code={ROUTES_TYPESCRIPT} />
								</TabsContent>
							</Tabs>
						</Step>

						<Step title={m.COST_OF_CODE_SETUP_STEP_BUILD} help={m.COST_OF_CODE_SETUP_STEP_BUILD_HELP}>
							<CodeBlock className="text-xs" language="bash" code={BUILD} />
						</Step>

						<Step title={m.COST_OF_CODE_SETUP_STEP_PRICES} help={m.COST_OF_CODE_SETUP_STEP_PRICES_HELP}>
							<Link href="/manage-models" className="text-xs font-medium text-primary hover:underline">
								{m.COST_OF_CODE_SETUP_STEP_PRICES_LINK}
							</Link>
						</Step>
					</ol>

					<p className="text-xs text-stone-600 dark:text-stone-300">{m.COST_OF_CODE_SETUP_VERIFY}</p>
					<p className="rounded-md bg-stone-50 p-3 text-xs text-stone-600 dark:bg-stone-900 dark:text-stone-300">
						{m.COST_OF_CODE_SETUP_NOT_HERE}
					</p>
					<a
						href={DOCS_URL}
						target="_blank"
						rel="noopener noreferrer"
						className="inline-flex w-fit items-center gap-1 text-xs font-medium text-primary hover:underline"
					>
						{m.COST_OF_CODE_SETUP_DOCS}
						<ExternalLink className="h-3 w-3" />
					</a>
				</div>
			) : null}
		</section>
	);
}
