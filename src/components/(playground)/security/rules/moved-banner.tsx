"use client";

// SHIELD: Edge firewall rules — the banner on the Edge screen's old firewall,
// listener and honeypot cards: read only now, with a link to where they are
// managed (Security → Rules, or its Protection settings).

import Link from "next/link";
import { ArrowRight } from "lucide-react";

export default function MovedBanner({ text, href, linkText }: { text: string; href: string; linkText: string }) {
	return (
		<div role="note" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-bg-secondary px-3 py-2 text-sm text-text-secondary ring-1 ring-border-secondary">
			<span>{text}</span>
			<Link href={href} className="inline-flex items-center gap-1 font-medium text-brand-secondary underline-offset-2 hover:underline">
				{linkText}
				<ArrowRight className="size-3.5" />
			</Link>
		</div>
	);
}
