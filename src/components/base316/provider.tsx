"use client";

import { Base316Provider } from "@base316/react";
import { useSession } from "next-auth/react";
import type { ReactNode } from "react";

/**
 * Wraps the Base316 components in the signed-in person's own session.
 *
 * The token is the one Base316 issued when they signed in on its hosted page,
 * carried here on the NextAuth session. It is theirs, not a shared key: the
 * team, subscription and invoice screens therefore show what that person is
 * allowed to see, and stop working when their session ends.
 *
 * `token` and `onTokenChange` are passed so the provider does not keep a copy
 * in `localStorage` — Shield360 already has somewhere to hold a session.
 */
/**
 * Shield360's own palette, handed to Base316 as tokens.
 *
 * Without it these components render in their own colours, which on a billing
 * page inside somebody else's product reads as an embedded third party rather
 * than part of the application the person is already in.
 *
 * The neutrals are `var(...)` rather than fixed values, because Shield360 has
 * a dark mode and Base316 does not know about it. A palette passed once is
 * whichever theme was current when this was written, and on the other one the
 * text disappears into the background — which is exactly what happened. The
 * variables are defined either side of Tailwind's `dark` class in
 * globals.css, so these follow the rest of the application.
 *
 * The brand colours are fixed: orange on white reads the same in both themes,
 * and is the one thing here that should not change with the lights.
 */
const APPEARANCE = {
	colorPrimary: "rgb(234 88 12)",
	colorPrimaryText: "rgb(255 255 255)",
	colorText: "rgb(var(--shield-b316-text))",
	colorMuted: "rgb(var(--shield-b316-muted))",
	colorBackground: "transparent",
	colorBorder: "rgb(var(--shield-b316-border))",
	borderRadius: "0.5rem",
	fontFamily: "inherit",
};

export function Base316Session({
	publishableKey,
	apiUrl,
	organizationId,
	children,
}: {
	publishableKey: string;
	apiUrl: string;
	/**
	 * SHIELD: plans — the Base316 organisation whose billing the components
	 * show and change. Without it Base316 uses the person's oldest one.
	 */
	organizationId?: string | null;
	children: ReactNode;
}) {
	const { data: session } = useSession();
	const token = (session as { base316Token?: string } | null)?.base316Token ?? null;

	return (
		<Base316Provider
			publishableKey={publishableKey}
			baseUrl={apiUrl}
			token={token}
			appearance={APPEARANCE}
			organizationId={organizationId}
			onTokenChange={() => {
				// Base316 cannot hand Shield360 a new session; when this one is
				// gone the person signs in again, which mints both.
			}}
		>
			{children}
		</Base316Provider>
	);
}
