"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ExternalLink, KeyRound, PlugZap } from "lucide-react";
import CodeBlock from "@/components/common/code-block";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import KubernetesBuilder from "@/components/(playground)/setup-guides/kubernetes-builder";
import ServerBuilder from "@/components/(playground)/setup-guides/server-builder";
import { DOCS_BASE_URL } from "@/constants/documentation-links";
import getMessage from "@/constants/messages";
import { SETUP_TABS, setupTabLink } from "@/lib/platform/connect/setup-links";
import {
	OTEL_LANGUAGES,
	SETUP_CATEGORIES,
	SETUP_STAGES,
	guidesFor,
	otelLanguageSnippet,
	setupSnippets,
	type OtelLanguage,
	type SetupGuide,
	type SetupOptions,
	type SetupStage,
} from "@/lib/platform/connect/setup-guides";
import { isValidAppName } from "@/lib/security/app-identity";
import { cn } from "@/lib/utils";
import { getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";

// SHIELD: setup guides — a tab of /setup. Every way to
// connect an app, filtered by stage, with configuration for this deployment.
// No snippet holds a key: the page links to where one is created.

const DEFAULT_APP = "my-app";

function Chip({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: React.ReactNode }) {
	return (
		<button
			type="button"
			aria-pressed={selected}
			onClick={onClick}
			className={cn(
				"rounded-md border px-3 py-1.5 text-xs font-medium transition-colors",
				selected
					? "border-primary bg-primary/10 text-primary"
					: "border-stone-200 text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
			)}
		>
			{children}
		</button>
	);
}

function Snippets({ snippets }: { snippets: { id: string; language: string; code: string }[] }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-3">
			{snippets.map((snippet) => (
				<div key={snippet.id} className="flex flex-col gap-1">
					{m.SETUP_GUIDES_SNIPPETS[snippet.id] ? <p className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.SETUP_GUIDES_SNIPPETS[snippet.id]}</p> : null}
					<CodeBlock className="text-xs" code={snippet.code} language={snippet.language} />
				</div>
			))}
		</div>
	);
}

function OtelLanguages({ options }: { options: SetupOptions }) {
	const m = getMessage();
	const [language, setLanguage] = useState<OtelLanguage>("java");
	return (
		<div className="flex flex-col gap-3">
			<Snippets snippets={setupSnippets("otel", options)} />
			<div className="flex flex-wrap gap-2" role="group" aria-label={m.SETUP_GUIDES_OTEL_LANGUAGE}>
				{OTEL_LANGUAGES.map((l) => (
					<Chip key={l} selected={language === l} onClick={() => setLanguage(l)}>
						{m.SETUP_GUIDES_OTEL_LANGUAGES[l]}
					</Chip>
				))}
			</div>
			<Snippets snippets={[otelLanguageSnippet(language)]} />
		</div>
	);
}

function GuideCard({ guide, options }: { guide: SetupGuide; options: SetupOptions }) {
	const m = getMessage();
	const copy = m.SETUP_GUIDES_GUIDES[guide.id];
	const snippets = guide.id === "otel" ? null : setupSnippets(guide.id, options);
	return (
		<article className="flex flex-col gap-3 rounded-lg border border-stone-200 p-4 dark:border-stone-800" data-testid={`setup-guide-${guide.id}`} aria-labelledby={`setup-guide-${guide.id}-title`}>
			<header className="flex flex-wrap items-start justify-between gap-2">
				<div className="flex min-w-0 flex-col gap-1">
					<h3 id={`setup-guide-${guide.id}-title`} className="text-sm font-semibold text-stone-900 dark:text-stone-100">
						{copy.title}
					</h3>
					<p className="text-xs text-stone-600 dark:text-stone-400">{copy.description}</p>
					<p className="flex flex-wrap gap-1 text-[11px] text-stone-500 dark:text-stone-400">
						{guide.stages.map((s) => (
							<span key={s} className="rounded-sm bg-stone-100 px-1.5 py-0.5 dark:bg-stone-800">
								{m.SETUP_GUIDES_STAGES[s]}
							</span>
						))}
					</p>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					<span
						className={cn(
							"rounded-full px-2 py-0.5 text-[11px] font-medium",
							guide.status === "available"
								? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
								: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300"
						)}
					>
						{m.SETUP_GUIDES_STATUS[guide.status]}
					</span>
					<a
						href={`${DOCS_BASE_URL}${guide.docsPath}`}
						target="_blank"
						rel="noopener noreferrer"
						className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
					>
						{m.SETUP_GUIDES_OPEN_DOCS}
						<ExternalLink className="h-3 w-3" />
					</a>
				</div>
			</header>
			{guide.id === "otel" ? (
				<OtelLanguages options={options} />
			) : guide.id === "server" ? (
				// SHIELD: one-line server install.
				<ServerBuilder url={options.url} />
			) : guide.id === "kubernetes" ? (
				// SHIELD: one-command Kubernetes install.
				<KubernetesBuilder url={options.url} environment={options.environment} />
			) : snippets && snippets.length > 0 ? (
				<Snippets snippets={snippets} />
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{guide.category === "sdk" ? m.SETUP_GUIDES_NOT_PUBLISHED : m.SETUP_GUIDES_SERVERLESS_HINT}</p>
			)}
		</article>
	);
}

export default function SetupGuides() {
	const m = getMessage();
	const environment = useRootStore(getCurrentProjectEnvironment) || "production";
	const [url, setUrl] = useState("");
	const [name, setName] = useState("");
	const [stage, setStage] = useState<SetupStage | null>(null);

	useEffect(() => setUrl(window.location.origin), []);

	const app = isValidAppName(name.trim()) ? name.trim() : DEFAULT_APP;
	const options = useMemo<SetupOptions>(() => ({ url, app, environment }), [url, app, environment]);
	const guides = guidesFor(stage);

	return (
		<div className="flex flex-col gap-4" data-testid="setup-guides">
			<p className="text-xs text-stone-600 dark:text-stone-400">{m.SETUP_GUIDES_DESCRIPTION}</p>
			<section className="flex flex-col gap-2 rounded-lg border border-stone-200 p-4 dark:border-stone-800" aria-labelledby="setup-guides-key">
				<h2 id="setup-guides-key" className="flex items-center gap-2 text-sm font-semibold text-stone-900 dark:text-stone-100">
					<KeyRound className="h-4 w-4" />
					{m.SETUP_GUIDES_KEY_TITLE}
				</h2>
				<p className="text-xs text-stone-600 dark:text-stone-400">{m.SETUP_GUIDES_KEY_HINT}</p>
				<div className="flex flex-wrap gap-2">
					<Button size="sm" asChild>
						<Link href="/settings/api-keys">{m.SETUP_GUIDES_KEY_CREATE}</Link>
					</Button>
					<Button size="sm" variant="outline" asChild>
						<Link href={setupTabLink(SETUP_TABS.connect)}>
							<PlugZap className="mr-1.5 h-3.5 w-3.5" />
							{m.SETUP_GUIDES_KEY_GUIDED}
						</Link>
					</Button>
				</div>
			</section>

			<div className="flex flex-wrap items-end gap-4">
				<label className="flex flex-col gap-1 text-xs font-medium text-stone-700 dark:text-stone-300">
					{m.SETUP_GUIDES_APP_LABEL}
					<Input className="h-8 w-64 text-sm" maxLength={128} placeholder={DEFAULT_APP} value={name} onChange={(e) => setName(e.target.value)} />
				</label>
				<div className="flex flex-col gap-1">
					<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.SETUP_GUIDES_STAGE_LABEL}</span>
					<div className="flex flex-wrap gap-2" role="group" aria-label={m.SETUP_GUIDES_STAGE_LABEL}>
						<Chip selected={stage === null} onClick={() => setStage(null)}>
							{m.SETUP_GUIDES_STAGE_ALL}
						</Chip>
						{SETUP_STAGES.map((s) => (
							<Chip key={s} selected={stage === s} onClick={() => setStage(s)}>
								{m.SETUP_GUIDES_STAGES[s]}
							</Chip>
						))}
					</div>
				</div>
			</div>

			{guides.length === 0 ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.SETUP_GUIDES_EMPTY}</p> : null}
			{SETUP_CATEGORIES.map((category) => {
				const inCategory = guides.filter((g) => g.category === category);
				if (inCategory.length === 0) return null;
				return (
					<section key={category} className="flex flex-col gap-3" aria-labelledby={`setup-category-${category}`}>
						<h2 id={`setup-category-${category}`} className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">
							{m.SETUP_GUIDES_CATEGORIES[category]}
						</h2>
						{inCategory.map((guide) => (
							<GuideCard key={guide.id} guide={guide} options={options} />
						))}
					</section>
				);
			})}
		</div>
	);
}
