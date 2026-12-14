"use client";

import { BookOpen, CheckCircle2, ExternalLink } from "lucide-react";
import getMessage from "@/constants/messages";
import { connectorFieldHelpUrl, connectorSetupGuideUrl } from "@/lib/platform/connectors/setup-guides";

/**
 * The top-of-form pointer to a connector's step-by-step setup guide, with a
 * short "What you'll need" checklist. Renders nothing for a type with no guide.
 */
export default function ConnectorSetupGuide({ type }: { type: string | null | undefined }) {
	const messages = getMessage();
	const href = connectorSetupGuideUrl(type);
	if (!type || !href) return null;
	const needs = messages.CONNECTOR_SETUP_NEEDS[type] || [];
	return (
		<section
			data-testid="connector-setup-guide"
			className="rounded-lg border border-stone-200 bg-stone-50/70 p-4 dark:border-stone-800 dark:bg-stone-900/50"
		>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="flex min-w-0 items-start gap-2">
					<BookOpen className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
					<p className="text-[11px] leading-4 text-muted-foreground">{messages.CONNECTOR_SETUP_GUIDE_DESCRIPTION}</p>
				</div>
				<a
					href={href}
					target="_blank"
					rel="noreferrer noopener"
					className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-2.5 py-1.5 text-xs font-semibold text-primary hover:bg-primary/15 dark:border-primary/50 dark:bg-primary/15"
				>
					{messages.CONNECTOR_SETUP_GUIDE_LINK}
					<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
					<span className="sr-only">{messages.CONNECTOR_OPENS_IN_NEW_TAB}</span>
				</a>
			</div>
			{needs.length > 0 && (
				<div className="mt-3 pl-6">
					<p className="text-xs font-semibold text-stone-950 dark:text-stone-50">{messages.CONNECTOR_SETUP_NEEDS_TITLE}</p>
					<ul className="mt-1.5 space-y-1">
						{needs.map((need) => (
							<li key={need} className="flex items-start gap-1.5 text-[11px] leading-4 text-stone-700 dark:text-stone-300">
								<CheckCircle2 className="mt-px h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
								<span>{need}</span>
							</li>
						))}
					</ul>
				</div>
			)}
		</section>
	);
}

/** A small "How to get this" link under a field whose value needs a specific setup step. */
export function ConnectorFieldHelpLink({ type, fieldKey }: { type: string | null | undefined; fieldKey: string }) {
	const messages = getMessage();
	const href = connectorFieldHelpUrl(type, fieldKey);
	if (!href) return null;
	return (
		<a
			href={href}
			target="_blank"
			rel="noreferrer noopener"
			data-testid={`connector-field-help-${fieldKey}`}
			className="inline-flex items-center gap-1 text-[11px] font-medium text-primary underline underline-offset-2"
		>
			{messages.CONNECTOR_FIELD_HELP_LINK}
			<ExternalLink className="h-3 w-3" aria-hidden="true" />
			<span className="sr-only">{messages.CONNECTOR_OPENS_IN_NEW_TAB}</span>
		</a>
	);
}
