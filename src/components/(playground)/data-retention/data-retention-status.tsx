"use client";

/**
 * SHIELD: data retention in the app chrome.
 *
 * ContentStoredIndicator — a small, persistent pill in the header while the
 * current environment stores prompt, tool or free-text content.
 * DataRetentionNotice — the one-time notice that content is no longer stored
 * by default, shown until the person dismisses it (remembered in this browser).
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { Archive, Info, X } from "lucide-react";
import getMessage from "@/constants/messages";
import { alertsApi, useScopeKey } from "../alerts/parts";

export const DATA_RETENTION_PAGE_PATH = "/settings/data-retention";
const DISMISSED_KEY = "shield360.dataRetentionNotice.dismissed";

type Current = { storesContent: boolean; noticeSince: string | null };

// The header pill and the notice both need this, and both mount on every page:
// share one request per scope for a short while instead of one each.
const SHARED_FOR_MS = 30_000;
let shared: { scopeKey: string; at: number; request: Promise<Current> } | null = null;

export function currentRetentionRequest(scopeKey: string, now = Date.now()): Promise<Current> {
	if (shared && shared.scopeKey === scopeKey && now - shared.at < SHARED_FOR_MS) return shared.request;
	const request = alertsApi<Current>("/api/data-retention/current");
	const entry = { scopeKey, at: now, request };
	shared = entry;
	// A failed request is not kept, so the next mount asks again.
	request.catch(() => {
		if (shared === entry) shared = null;
	});
	return request;
}

function useCurrentRetention(): Current | null {
	const scopeKey = useScopeKey();
	const [current, setCurrent] = useState<Current | null>(null);
	useEffect(() => {
		if (scopeKey === null) return;
		let live = true;
		currentRetentionRequest(scopeKey)
			.then((data) => live && setCurrent(data))
			.catch(() => live && setCurrent(null));
		return () => {
			live = false;
		};
	}, [scopeKey]);
	return current;
}

export function ContentStoredIndicator() {
	const m = getMessage();
	const current = useCurrentRetention();
	if (!current?.storesContent) return null;
	return (
		<Link
			href={DATA_RETENTION_PAGE_PATH}
			title={m.DATA_RETENTION_INDICATOR_TITLE}
			className="flex shrink-0 items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 hover:underline dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200"
		>
			<Archive className="h-3 w-3" aria-hidden="true" />
			{m.DATA_RETENTION_INDICATOR}
		</Link>
	);
}

function readDismissed(): string | null {
	try {
		return window.localStorage.getItem(DISMISSED_KEY);
	} catch {
		return null;
	}
}

export function DataRetentionNotice() {
	const m = getMessage();
	const current = useCurrentRetention();
	const [dismissed, setDismissed] = useState<string | null>(null);
	useEffect(() => setDismissed(readDismissed()), []);
	const since = current?.noticeSince;
	if (!since || dismissed === since) return null;
	const dismiss = () => {
		setDismissed(since);
		try {
			window.localStorage.setItem(DISMISSED_KEY, since);
		} catch {
			// Shown again next time; nothing else depends on it.
		}
	};
	return (
		<div
			role="status"
			className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-sky-200 bg-sky-50 px-4 py-2 text-[13px] text-sky-900 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-200"
		>
			<Info className="h-4 w-4 shrink-0" aria-hidden="true" />
			<span className="min-w-0 flex-1">{m.DATA_RETENTION_NOTICE}</span>
			<Link href={DATA_RETENTION_PAGE_PATH} className="shrink-0 font-medium underline underline-offset-2">
				{m.DATA_RETENTION_NOTICE_LINK}
			</Link>
			<button type="button" onClick={dismiss} aria-label={m.DATA_RETENTION_NOTICE_DISMISS} className="shrink-0 rounded-sm p-0.5 hover:bg-sky-100 dark:hover:bg-sky-900/50">
				<X className="h-3.5 w-3.5" aria-hidden="true" />
			</button>
		</div>
	);
}
