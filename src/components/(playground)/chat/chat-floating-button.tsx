"use client";

import { useMemo } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@/components/ui/tooltip";
import Rex from "@/components/svg/rex";
import getMessage from "@/constants/messages";
// SHIELD: demo — Rex is turned off in the public demo, so it offers no way in.
import { useDemoSnapshot } from "@/components/(playground)/demo/demo-banner";
// SHIELD: Rex panel.
import { openRexPanel } from "@/components/(playground)/rex-panel/rex-panel-store";

const OTTER_TOOLTIPS = [
	"Hi, I'm Rex 🤖, ask me anything!",
	"Rex here! Ready to dive into your data?",
	"Psst... Rex can run SQL so you don't have to.",
	"Need a dashboard? Rex's got you covered.",
	"Rex is standing by, ready to help!",
	"Ask Rex. It's faster than googling.",
	"Rex knows your traces like the back of its paw.",
	"Click me! I won't bite, I'm a robot.",
	"Rex's a 10x engineer. Try it.",
	"Your observability BFF, Rex.",
];

/**
 * Where Rex opens from here: /chat, carrying the page the person is on so
 * "this session" or "this page" means something. Read from the URL bar at
 * click time — the path and its query string are exactly what the person
 * can see, nothing more.
 */
export function rexHref(): string {
	if (typeof window === "undefined") return "/chat";
	const location = `${window.location.pathname}${window.location.search}`;
	if (location.startsWith("/chat")) return "/chat";
	return `/chat?from=${encodeURIComponent(location)}`;
}

export default function ChatFloatingButton() {
	const pathname = usePathname();
	const router = useRouter();
	const inDemo = Boolean(useDemoSnapshot());

	// Pick a random tooltip per page load
	const tooltip = useMemo(
		() => OTTER_TOOLTIPS[Math.floor(Math.random() * OTTER_TOOLTIPS.length)],
		[]
	);

	// Don't show on the chat page itself
	if (pathname?.startsWith("/chat") || inDemo) return null;

	return (
		<div className="fixed bottom-6 right-6 z-50">
			<Tooltip>
				<TooltipTrigger asChild>
					<Link
						href="/chat"
						onClick={(event) => {
							event.preventDefault();
							router.push(rexHref());
						}}
					>
						<button
							aria-label="Open Rex"
							className="relative flex items-center justify-center h-14 w-14 rounded-full bg-white dark:bg-stone-300 border border-stone-200 dark:border-stone-700 shadow-lg hover:shadow-xl hover:scale-105 active:scale-95 transition-all duration-200 group"
						>
							<Rex className="transition-transform group-hover:rotate-6 text-stone-700" />
							{/* Online pulse dot */}
							<span className="absolute top-1 right-1 h-2.5 w-2.5 rounded-full bg-primary ring-2 ring-white dark:ring-stone-900">
								<span className="absolute inset-0 rounded-full bg-primary animate-ping opacity-75" />
							</span>
						</button>
					</Link>
				</TooltipTrigger>
				<TooltipContent side="left" className="max-w-xs text-xs">
					<p>{tooltip}</p>
				</TooltipContent>
			</Tooltip>
		</div>
	);
}

export function ChatHeaderButton() {
	const messages = getMessage();
	const inDemo = Boolean(useDemoSnapshot());
	const tooltip = useMemo(
		() => OTTER_TOOLTIPS[Math.floor(Math.random() * OTTER_TOOLTIPS.length)],
		[]
	);

	if (inDemo) return null;

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Link
					href="/chat"
					onClick={(event) => {
						// SHIELD: Rex panel — opens beside the page (⌘J), not on /chat.
						if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
						event.preventDefault();
						openRexPanel();
					}}
					aria-label={messages.CHAT_ASK_OTTER}
					aria-keyshortcuts="Meta+J Control+J"
					className="group inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-primary/90"
				>
					<Rex className="h-5 w-5 text-white transition-transform group-hover:rotate-6" />
					<span>{messages.CHAT_ASK_OTTER}</span>
				</Link>
			</TooltipTrigger>
			<TooltipContent side="bottom" className="max-w-xs text-xs"><p>{tooltip}</p><p className="mt-0.5 opacity-70">{messages.REX_PANEL_SHORTCUT_HINT}</p></TooltipContent>
		</Tooltip>
	);
}
