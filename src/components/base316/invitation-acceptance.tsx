"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { AcceptInvitation, useBase316 } from "@base316/react";
import getMessage from "@/constants/messages";
import { DEFAULT_LOGGED_IN_ROUTE } from "@/constants/route";
import { Base316Session } from "./provider";

/**
 * SHIELD: plans — signed in as somebody other than the invited address,
 * Base316's <AcceptInvitation /> says so and stops: it offers no way to
 * switch. This line does: it ends the Base316 session and the Shield360 one,
 * then sends the person through sign-in back to this same invitation link, so
 * they can sign in (or create the account) as the address it was sent to.
 */
function SwitchAccount() {
	const m = getMessage();
	const { data } = useSession();
	const { signOut: base316SignOut } = useBase316();
	const [busy, setBusy] = useState(false);
	const email = data?.user?.email;
	if (!email) return null;
	const switchAccount = async () => {
		setBusy(true);
		// Back to this invitation after signing in again (the login page keeps a local path only).
		const back = `${window.location.pathname}${window.location.search}`;
		await base316SignOut().catch(() => undefined);
		await signOut({ callbackUrl: `/login?callbackUrl=${encodeURIComponent(back)}` });
	};
	return (
		<p className="text-sm text-stone-600 dark:text-stone-300">
			{m.INVITATION_SIGNED_IN_AS(email)}{" "}
			<button
				type="button"
				onClick={() => void switchAccount()}
				disabled={busy}
				className="font-medium text-orange-600 underline-offset-2 hover:underline disabled:opacity-50 dark:text-orange-400"
			>
				{m.INVITATION_SWITCH_ACCOUNT}
			</button>
		</p>
	);
}

export function InvitationAcceptance({ publishableKey, apiUrl }: { publishableKey: string; apiUrl: string }) {
	const router = useRouter();
	const m = getMessage();
	return (
		<div className="flex w-full flex-col gap-4">
			<h1 className="text-xl font-semibold text-stone-950 dark:text-stone-50">{m.INVITATION_PAGE_TITLE}</h1>
			<Base316Session publishableKey={publishableKey} apiUrl={apiUrl}>
				<AcceptInvitation
					signInUrl="/login"
					signUpUrl="/register"
					onAccepted={() => router.push(DEFAULT_LOGGED_IN_ROUTE)}
				/>
				<SwitchAccount />
			</Base316Session>
		</div>
	);
}
