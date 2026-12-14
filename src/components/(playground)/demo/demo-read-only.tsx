"use client";

import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import getMessage from "@/constants/messages";
import { useDemoSnapshot } from "@/components/(playground)/demo/demo-banner";

// SHIELD: demo — the public demo is read-only (the server refuses every
// change: lib/demo/read-only.ts). Its visitor still sees the actions a real
// organisation has, so the product reads as it would, but each one is
// disabled with a "Read-only demo" tooltip instead of failing after a click.
// Outside the demo this renders its child unchanged.

/** Whether the person is in the read-only demo. */
export function useDemoReadOnly(): boolean {
	return !!useDemoSnapshot();
}

/**
 * Wraps one action (a button, usually). In the demo the action is disabled and
 * the tooltip says why; the wrapper carries the tooltip because a disabled
 * button raises no pointer events of its own.
 */
export default function DemoReadOnly({ children }: { children: ReactNode }) {
	const locked = useDemoReadOnly();
	if (!locked || !isValidElement(children)) return children as ReactElement;
	const hint = getMessage().DEMO_READ_ONLY_HINT;
	return (
		<span title={hint} className="inline-flex w-fit cursor-not-allowed" data-testid="demo-read-only">
			{cloneElement(children as ReactElement<Record<string, unknown>>, { disabled: true, "aria-disabled": true, title: hint })}
		</span>
	);
}
