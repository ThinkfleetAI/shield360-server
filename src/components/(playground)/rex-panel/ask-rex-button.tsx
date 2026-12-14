"use client";

// SHIELD: Rex panel — one "Ask Rex" button for a page's own item (a problem,
// an SLO, a security event): opens the side panel about it.

import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { RexContextItem } from "@/lib/platform/chat/rex-context";
import { useDemoSnapshot } from "@/components/(playground)/demo/demo-banner";
import { openRexPanel } from "./rex-panel-store";

export default function AskRexButton({ item }: { item: RexContextItem }) {
	const m = getMessage();
	// Rex is off in the public demo, so it offers no way in.
	if (useDemoSnapshot()) return null;
	return (
		<Button type="button" size="sm" variant="outline" onClick={() => openRexPanel({ item })}>
			<Sparkles className="mr-1 h-4 w-4" aria-hidden />
			{m.REX_PANEL_OPEN}
		</Button>
	);
}
