"use client";

// SHIELD: Rex panel — what the shared app layout mounts on every page: the
// ⌘J / Ctrl+J shortcut, "Ask Rex about this" on the detail side panel, and
// the panel itself, loaded the first time it opens so pages that never use
// it do not carry its code.

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { registerAskRexAction } from "./ask-rex-action";
import { toggleRexPanel, useRexPanelState } from "./rex-panel-store";

const RexPanel = dynamic(() => import("./rex-panel"), { ssr: false });

/** ⌘J on a Mac, Ctrl+J elsewhere; no Shift or Alt. ⌘K stays the command menu's. */
export function isRexShortcut(event: KeyboardEvent): boolean {
	return (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && (event.key === "j" || event.key === "J");
}

export default function RexPanelHost() {
	const { open } = useRexPanelState();
	const [used, setUsed] = useState(false);

	useEffect(() => registerAskRexAction(), []);

	// Opens and closes the panel anywhere, even from a text field.
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (!isRexShortcut(event)) return;
			event.preventDefault();
			toggleRexPanel();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	useEffect(() => {
		if (open) setUsed(true);
	}, [open]);

	return used ? <RexPanel /> : null;
}
