"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";

// SHIELD: workspace detail drawers (workspace isolation, owner 2026-11-17).
// A workspace never links into another workspace's pages; where it shows a
// record another workspace owns (a rule, a problem, a case, a session), it
// opens this side panel on the same page instead, with the part of the record
// it is entitled to. The panel reads one API route the server authorizes for
// the workspace the panel is in (lib/modules/routes.ts WORKSPACE_DETAIL_READS,
// or a narrow route of its own); it never navigates anywhere.

export type DetailRead<T> =
	| { state: "idle" }
	| { state: "loading" }
	| { state: "ready"; data: T }
	| { state: "refused" }
	| { state: "missing" }
	| { state: "error" };

/** GET `url` while it is set (the panel is open), unwrapping a `{ data }` envelope unless `unwrap` is false. */
export function useDetailRead<T>(url: string | null, { unwrap = true }: { unwrap?: boolean } = {}): [DetailRead<T>, () => void] {
	const [read, setRead] = useState<DetailRead<T>>({ state: "idle" });
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		if (!url) {
			setRead({ state: "idle" });
			return;
		}
		let cancelled = false;
		setRead({ state: "loading" });
		(async () => {
			try {
				const response = await fetch(url, { cache: "no-store", headers: getRequestHeaders() });
				if (cancelled) return;
				if (response.status === 401 || response.status === 402 || response.status === 403) return setRead({ state: "refused" });
				if (response.status === 404) return setRead({ state: "missing" });
				if (!response.ok) return setRead({ state: "error" });
				const body = (await response.json()) as unknown;
				if (cancelled) return;
				const data = unwrap && body && typeof body === "object" && !Array.isArray(body) && "data" in body ? (body as { data: T }).data : (body as T);
				setRead({ state: "ready", data });
			} catch {
				if (!cancelled) setRead({ state: "error" });
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [url, attempt, unwrap]);
	const retry = useCallback(() => setAttempt((n) => n + 1), []);
	return [read, retry];
}

/** Label and value pairs, one per row; a row whose value is empty is left out. */
export function DetailFacts({ rows }: { rows: { label: string; value: ReactNode }[] }) {
	const shown = rows.filter((row) => row.value !== null && row.value !== undefined && row.value !== "");
	if (!shown.length) return null;
	return (
		<dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
			{shown.map((row) => (
				<div key={row.label} className="contents">
					<dt className="text-tertiary">{row.label}</dt>
					<dd className="min-w-0 break-words text-text-primary">{row.value}</dd>
				</div>
			))}
		</dl>
	);
}

/** A titled part of a panel. */
export function DetailSection({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-xs font-semibold uppercase tracking-wide text-tertiary">{title}</h3>
			{children}
		</section>
	);
}

/**
 * The side panel: open while `open`, showing `read`'s loading, refused,
 * missing and error states, and `children(data)` once it is ready.
 */
export default function DetailSheet<T>({
	open,
	onOpenChange,
	title,
	description,
	read,
	onRetry,
	testId,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description?: string;
	read: DetailRead<T>;
	onRetry: () => void;
	testId?: string;
	children: (data: T) => ReactNode;
}) {
	const m = getMessage();
	return (
		<Sheet open={open} onOpenChange={onOpenChange}>
			<SheetContent side="right" className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-lg" data-testid={testId}>
				<SheetHeader className="pr-6">
					<SheetTitle className="break-words">{title}</SheetTitle>
					{description ? <SheetDescription>{description}</SheetDescription> : <SheetDescription className="sr-only">{title}</SheetDescription>}
				</SheetHeader>
				{read.state === "loading" || read.state === "idle" ? (
					<p role="status" className="flex items-center gap-2 text-sm text-tertiary">
						<Loader2 className="size-4 animate-spin" aria-hidden />
						{m.WORKSPACE_DETAIL_LOADING}
					</p>
				) : read.state === "refused" ? (
					<p role="status" className="text-sm text-tertiary">
						{m.WORKSPACE_DETAIL_REFUSED}
					</p>
				) : read.state === "missing" ? (
					<p role="status" className="text-sm text-tertiary">
						{m.WORKSPACE_DETAIL_MISSING}
					</p>
				) : read.state === "error" ? (
					<div role="alert" className="flex flex-col items-start gap-2 text-sm text-error-primary">
						<span>{m.WORKSPACE_DETAIL_FAILED}</span>
						<Button size="sm" color="secondary" onPress={onRetry}>
							{m.WORKSPACE_DETAIL_RETRY}
						</Button>
					</div>
				) : (
					<div className="flex flex-col gap-5">{children(read.data)}</div>
				)}
			</SheetContent>
		</Sheet>
	);
}

/** The text of a name that opens a panel: a button styled like a link, so the page keeps no route to another workspace. */
export function DetailTrigger({ onOpen, children, className = "", title }: { onOpen: () => void; children: ReactNode; className?: string; title?: string }) {
	return (
		<button
			type="button"
			onClick={(event) => {
				event.stopPropagation();
				onOpen();
			}}
			title={title}
			className={`cursor-pointer text-left text-sky-700 underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-hidden dark:text-sky-400 ${className}`}
		>
			{children}
		</button>
	);
}
