"use client";

// Building blocks the Compliance pages share.

import Link from "next/link";
import { Download } from "lucide-react";
import { toast } from "sonner";
import getMessage from "@/constants/messages";
import { Button } from "@/components/ui/button";
import { getRequestHeaders } from "@/utils/api";

/**
 * SHIELD: page standard — every number leads somewhere. A tile with `href`
 * opens the list behind its number; with `onClick` it filters the page it is
 * on. Without either it is a plain tile, as before.
 */
type TileLink = { href?: string; onClick?: () => void; pressed?: boolean };

const TILE = "rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
const TILE_ACTIVE =
	"block w-full text-left transition-shadow hover:border-stone-300 hover:shadow-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:hover:border-stone-700 dark:focus-visible:ring-stone-300";

function TileFrame({ label, href, onClick, pressed, children }: TileLink & { label: string; children: React.ReactNode }) {
	const name = getMessage().TILE_OPEN(label);
	if (href) {
		return (
			<Link href={href} aria-label={name} className={`${TILE} ${TILE_ACTIVE}`}>
				{children}
			</Link>
		);
	}
	if (onClick) {
		return (
			<button type="button" onClick={onClick} aria-label={name} aria-pressed={pressed} className={`${TILE} ${TILE_ACTIVE} ${pressed ? "ring-2 ring-stone-900 dark:ring-white" : ""}`}>
				{children}
			</button>
		);
	}
	return <div className={TILE}>{children}</div>;
}

export function Tile({ label, value, hint, tone, ...link }: { label: string; value: number; hint?: React.ReactNode; tone?: string } & TileLink) {
	return (
		<TileFrame label={label} {...link}>
			<div className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</div>
			<div className={`mt-1 text-2xl font-semibold tabular-nums ${tone || "text-stone-900 dark:text-stone-100"}`}>
				{value.toLocaleString()}
			</div>
			{hint ? <div className="mt-1 text-xs text-stone-500 dark:text-stone-400">{hint}</div> : null}
		</TileFrame>
	);
}

/** A tile whose value is already formatted (money, a percentage, a range). */
export function ValueTile({ label, value, hint, tone, ...link }: { label: string; value: string; hint?: React.ReactNode; tone?: string } & TileLink) {
	return (
		<TileFrame label={label} {...link}>
			<div className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</div>
			<div className={`mt-1 text-2xl font-semibold tabular-nums ${tone || "text-stone-900 dark:text-stone-100"}`}>{value}</div>
			{hint ? <div className="mt-1 text-xs text-stone-500 dark:text-stone-400">{hint}</div> : null}
		</TileFrame>
	);
}

/** SHIELD: drill-down — `id` lets a tile above open (scroll to) the breakdown it sums. */
export function Panel({ title, children, actions, id }: { title: string; children: React.ReactNode; actions?: React.ReactNode; id?: string }) {
	return (
		<section id={id} className="scroll-mt-4 rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
			<header className="flex items-center justify-between gap-2 border-b border-stone-200 px-4 py-2.5 dark:border-stone-800">
				<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h2>
				{actions}
			</header>
			<div className="p-4">{children}</div>
		</section>
	);
}

/** Downloads a CSV a report route builds from the same POST body as the screen. */
export async function downloadCsv(url: string, body: string, fallbackName: string): Promise<void> {
	try {
		const response = await fetch(url, {
			method: "POST",
			headers: getRequestHeaders({ "Content-Type": "application/json" }),
			body,
		});
		if (!response.ok) throw new Error(String(response.status));
		const blob = await response.blob();
		const filename = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || fallbackName;
		const href = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = href;
		anchor.download = filename;
		anchor.click();
		URL.revokeObjectURL(href);
	} catch {
		toast.error("The export failed. Try again.", { id: "compliance-export" });
	}
}

export function ExportButton({ onClick, busy, disabled, label = "Export (CSV)" }: { onClick: () => void; busy: boolean; disabled?: boolean; label?: string }) {
	return (
		<Button size="sm" variant="outline" onClick={onClick} disabled={busy || disabled}>
			<Download className="mr-1.5 h-3.5 w-3.5" />
			{busy ? "Exporting…" : label}
		</Button>
	);
}
