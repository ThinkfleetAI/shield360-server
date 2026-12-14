"use client";

import * as React from "react";
import * as SwitchPrimitives from "@radix-ui/react-switch";

import { cn } from "@/lib/utils";

export type SwitchProps = React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root> & {
	thumbClassName?: string;
};

const Switch = React.forwardRef<
	React.ElementRef<typeof SwitchPrimitives.Root>,
	React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root> & {
		thumbClassName?: string;
	}
>(({ className, thumbClassName, ...props }, ref) => (
	<SwitchPrimitives.Root
		className={cn(
			// SHIELD: Untitled UI toggle design (see components/base/toggle/toggle.tsx).
			"peer inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition duration-150 ease-linear focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-brand-solid data-[state=checked]:hover:bg-brand-solid_hover data-[state=unchecked]:bg-bg-quaternary data-[state=unchecked]:hover:bg-stone-300 dark:data-[state=unchecked]:hover:bg-stone-700",
			className
		)}
		{...props}
		ref={ref}
	>
		<SwitchPrimitives.Thumb
			className={cn(
				"pointer-events-none block h-5 w-5 rounded-full bg-white shadow-sm ring-0 transition-transform duration-150 ease-in-out data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0",
				thumbClassName
			)}
		/>
	</SwitchPrimitives.Root>
));
Switch.displayName = SwitchPrimitives.Root.displayName;

export { Switch };
