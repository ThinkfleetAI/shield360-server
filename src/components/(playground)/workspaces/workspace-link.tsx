"use client";

import Link from "next/link";
import type { ReactNode } from "react";

// SHIELD: workspace isolation — a link whose href went through the workspace
// gate (use-workspace-href.ts): a link when the gate opened it, otherwise the
// same content as text (or nothing, with `hideWhenClosed`), so a page never
// shows a link into another workspace and never a dead one.

export default function WorkspaceLink({
	href,
	className,
	plainClassName,
	title,
	target,
	hideWhenClosed = false,
	children,
}: {
	href: string | null | undefined;
	className?: string;
	/** The text's class when there is no link; the link's class otherwise. */
	plainClassName?: string;
	title?: string;
	target?: string;
	hideWhenClosed?: boolean;
	children: ReactNode;
}) {
	if (!href) {
		if (hideWhenClosed) return null;
		return (
			<span className={plainClassName} title={title}>
				{children}
			</span>
		);
	}
	return (
		<Link href={href} className={className} title={title} target={target}>
			{children}
		</Link>
	);
}
