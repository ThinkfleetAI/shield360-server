"use client";

// A person's or a computer's name, linking to their details page — so a name
// shown anywhere is a way in, not a dead end.

import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { type DetailsKind, detailsHref } from "@/lib/visibility/subject-links";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

type Props = {
	kind: DetailsKind;
	name?: string | null;
	className?: string;
	/** Shown when there is no name. */
	fallback?: string;
	/** SHIELD: what to show instead of the name, such as the directory's display name; the link still goes by name. */
	label?: string | null;
	/**
	 * Inside a clickable row or card: keep the click on the link, so opening
	 * the page does not also open whatever the row opens.
	 */
	isolate?: boolean;
};

export default function EntityLink({ kind, name, className = "", fallback = "—", isolate = false, label }: Props) {
	// SHIELD: workspace isolation — the details pages are Security's; elsewhere the name shows without the link.
	const inWorkspace = useWorkspaceHref();
	const href = name ? inWorkspace(detailsHref(kind, name)) : null;
	if (!name) return <span className={className}>{fallback}</span>;
	if (!href) return <span className={className}>{label || name}</span>;
	return (
		<Link
			href={href}
			title={label && label !== name ? `${name} · Open ${label}'s details` : `Open ${name}'s details`}
			onClick={isolate ? (event) => event.stopPropagation() : undefined}
			className={`hover:underline ${className}`}
		>
			{label || name}
		</Link>
	);
}

/** Just the arrow, for beside a name whose own click does something else. */
export function EntityLinkIcon({ kind, name }: { kind: DetailsKind; name?: string | null }) {
	const inWorkspace = useWorkspaceHref();
	const href = name ? inWorkspace(detailsHref(kind, name)) : null;
	if (!name || !href) return null;
	return (
		<Link
			href={href}
			title={`Open ${name}'s details`}
			aria-label={`Open ${name}'s details`}
			className="inline-flex shrink-0 text-stone-400 hover:text-sky-600 dark:hover:text-sky-400"
		>
			<ArrowUpRight className="h-3.5 w-3.5" />
		</Link>
	);
}

/** Several names, each linked, the rest counted. */
export function EntityLinks({
	kind,
	names,
	max = 3,
	fallback = "—",
}: {
	kind: DetailsKind;
	names: string[];
	max?: number;
	fallback?: string;
}) {
	if (names.length === 0) return <span>{fallback}</span>;
	return (
		<span>
			{names.slice(0, max).map((name, i) => (
				<span key={name}>
					{i > 0 ? ", " : null}
					<EntityLink kind={kind} name={name} />
				</span>
			))}
			{names.length > max ? <span title={names.slice(max).join(", ")}> +{names.length - max}</span> : null}
		</span>
	);
}
