"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import dynamic from "next/dynamic";
import getMessage from "@/constants/messages";

// Loaded when the panel opens: the steps bring a code highlighter the list does not need.
const ConnectApp = dynamic(() => import("@/components/(playground)/connect/connect-app"), { ssr: false });

// SHIELD: workspace detail drawers — "Connect an app" in Security (the agents
// list, an empty Applications list). The guided page is Engineering's Setup;
// here the same steps open in a side panel. They use the platform's own
// routes (an app key, the live check), which every workspace may call.

export default function ConnectAppButton({ size = "sm", className, variant = "secondary" }: { size?: "sm" | "default"; className?: string; variant?: "secondary" | "default" | "outline" }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button variant={variant} size={size} className={className} onClick={() => setOpen(true)}>
				<Plus className="mr-1.5 h-3 w-3" aria-hidden />
				{m.CONNECT_CTA}
			</Button>
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetContent side="right" className="w-full overflow-y-auto sm:max-w-3xl" data-testid="connect-app-sheet">
					<SheetHeader className="pr-6">
						<SheetTitle>{m.CONNECT_CTA}</SheetTitle>
						<SheetDescription>{m.WORKSPACE_DETAIL_CONNECT_DESCRIPTION}</SheetDescription>
					</SheetHeader>
					<div className="mt-4">{open ? <ConnectApp /> : null}</div>
				</SheetContent>
			</Sheet>
		</>
	);
}
