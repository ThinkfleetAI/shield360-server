"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * SHIELD: navigation v2 — the links a person pinned to the top of the
 * sidebar, and the pages they opened last (for the command palette).
 *
 * Kept in this browser, per user, like the sidebar's folded groups: a
 * convenience that may come back empty (private windows, cleared storage),
 * never state anything depends on.
 */

const PINNED_PREFIX = "shield360:nav-pinned:";
const RECENT_PREFIX = "shield360:nav-recent:";
const MAX_PINNED = 8;
const MAX_RECENT = 5;

function read(key: string | null): string[] {
	if (!key) return [];
	try {
		const parsed = JSON.parse(window.localStorage.getItem(key) || "[]");
		return Array.isArray(parsed) ? parsed.filter((link): link is string => typeof link === "string") : [];
	} catch {
		return [];
	}
}

function write(key: string | null, links: string[]) {
	if (!key) return;
	try {
		window.localStorage.setItem(key, JSON.stringify(links));
	} catch {
		// Blocked storage: the choice lasts this visit only.
	}
}

function useStoredLinks(prefix: string, userId?: string) {
	const key = userId ? `${prefix}${userId}` : null;
	const [links, setLinks] = useState<string[]>([]);
	useEffect(() => setLinks(read(key)), [key]);
	const update = useCallback(
		(next: (previous: string[]) => string[]) =>
			setLinks((previous) => {
				const value = next(previous);
				if (value !== previous) write(key, value);
				return value;
			}),
		[key]
	);
	return [links, update] as const;
}

export function usePinnedLinks(userId?: string) {
	const [pinned, update] = useStoredLinks(PINNED_PREFIX, userId);
	const toggle = useCallback(
		(link: string) =>
			update((previous) =>
				previous.includes(link)
					? previous.filter((item) => item !== link)
					: [...previous, link].slice(-MAX_PINNED)
			),
		[update]
	);
	const isPinned = useCallback((link: string) => pinned.includes(link), [pinned]);
	return { pinned, toggle, isPinned };
}

export function useRecentLinks(userId?: string) {
	const [recent, update] = useStoredLinks(RECENT_PREFIX, userId);
	const remember = useCallback(
		(link: string) =>
			update((previous) =>
				previous[0] === link ? previous : [link, ...previous.filter((item) => item !== link)].slice(0, MAX_RECENT)
			),
		[update]
	);
	return { recent, remember };
}
