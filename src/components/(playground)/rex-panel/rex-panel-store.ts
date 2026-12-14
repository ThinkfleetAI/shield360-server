"use client";

// SHIELD: Rex panel — whether the side panel is open and what it was opened
// about. A small store outside React so anything can open it: the header
// button, ⌘J, an "Ask Rex" button on a page, or an action registered on the
// detail side panel (which runs outside any component).

import { useSyncExternalStore } from "react";
import type { RexContextItem } from "@/lib/platform/chat/rex-context";
import type { SharedQuery } from "@/lib/platform/filter-query/state";

/** What a caller opened the panel about; kept only while the person stays on `path`. */
export type RexPanelSelection = { path: string; item: RexContextItem | null; query?: SharedQuery };

export type RexPanelState = { open: boolean; selection: RexPanelSelection | null };

let state: RexPanelState = { open: false, selection: null };
const listeners = new Set<() => void>();

function set(next: RexPanelState) {
	state = next;
	listeners.forEach((listener) => listener());
}

const currentPath = () => (typeof window === "undefined" ? "/" : window.location.pathname);

/** Open the panel, optionally about one item (and the query it was found with). */
export function openRexPanel(about?: { item: RexContextItem | null; query?: SharedQuery }) {
	set({ open: true, selection: about ? { path: currentPath(), item: about.item, query: about.query } : state.selection });
}

export function closeRexPanel() {
	if (state.open) set({ ...state, open: false });
}

export function toggleRexPanel() {
	if (state.open) closeRexPanel();
	else openRexPanel();
}

/** For tests: back to closed with nothing selected. */
export function resetRexPanel() {
	set({ open: false, selection: null });
}

export function getRexPanelState(): RexPanelState {
	return state;
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useRexPanelState(): RexPanelState {
	return useSyncExternalStore(subscribe, getRexPanelState, getRexPanelState);
}
