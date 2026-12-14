import { redirect } from "next/navigation";
import { hostedAuthUrl, usesBase316 } from "@/lib/base316/config";
import { DEFAULT_LOGGED_IN_ROUTE } from "@/constants/route";
import LoginForm from "./login-form";

/**
 * In the cloud edition there is no Shield360 sign-in page.
 *
 * Base316 owns who exists, so this redirects to its hosted page rather than
 * offering a button to it: somebody arriving here is trying to sign in, and
 * asking them first to understand which platform holds their account is a
 * question they have no way to answer.
 *
 * Every other edition owns its own users and renders the form.
 */
export default async function Login({
	searchParams,
}: {
	searchParams: Promise<{ callbackUrl?: string }>;
}) {
	if (usesBase316()) {
		const { callbackUrl } = await searchParams;
		// Carried as `state` so somebody sent here from a deep link lands back
		// on the page they asked for, not on the dashboard.
		redirect(hostedAuthUrl("sign-in", safeReturn(callbackUrl)));
	}

	return <LoginForm />;
}

/**
 * Only our own paths. `state` comes back in a redirect, so accepting an
 * absolute URL here would turn sign-in into an open redirect.
 */
function safeReturn(callbackUrl?: string): string {
	if (!callbackUrl) return DEFAULT_LOGGED_IN_ROUTE;

	try {
		const path = callbackUrl.startsWith("/")
			? callbackUrl
			: new URL(callbackUrl).pathname + new URL(callbackUrl).search;

		return path.startsWith("//") ? DEFAULT_LOGGED_IN_ROUTE : path;
	} catch {
		return DEFAULT_LOGGED_IN_ROUTE;
	}
}
