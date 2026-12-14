import { isCloudEdition } from "@/lib/edition";

/**
 * Base316 is Shield360's identity, tenancy and billing platform in the cloud
 * edition, and absent from every other one.
 *
 * OSS runs on its own users and its own roles with nothing to phone home to,
 * and an enterprise deployment points at the customer's own issuer instead.
 * So everything here is read through `usesBase316()`, and the app must behave
 * correctly when it answers false.
 */

export type Base316Config = {
	/** The public API, e.g. https://api.base316.com */
	apiUrl: string;
	/**
	 * Where the hosted sign-in and sign-up pages are served from: Shield360's
	 * own domain (https://auth.shield360.ai) once it is verified in Base316,
	 * otherwise the API.
	 *
	 * It matters beyond looks. Base316 builds the links in its emails — confirm
	 * your email, reset your password — from the host the person arrived on, so
	 * a sign-up started on api.base316.com mails a base316.com link under a
	 * Shield360 heading, which is the mismatch mail filters quarantine.
	 */
	authUrl: string;
	/** Scopes the hosted pages to one environment and picks their branding. */
	publishableKey: string;
	/** Redeems authorization codes. Server only — never send this to a browser. */
	secretKey: string;
};

function read(): Base316Config | null {
	const apiUrl = process.env.BASE316_API_URL;
	const publishableKey = process.env.BASE316_PUBLISHABLE_KEY;
	const secretKey = process.env.BASE316_SECRET_KEY;

	if (!apiUrl || !publishableKey || !secretKey) return null;

	const authUrl = process.env.BASE316_AUTH_URL?.trim() || apiUrl;

	return {
		apiUrl: apiUrl.replace(/\/$/, ""),
		authUrl: authUrl.replace(/\/$/, ""),
		publishableKey,
		secretKey,
	};
}

/**
 * Whether this deployment signs people in through Base316.
 *
 * Both halves matter. The edition says this is the SaaS; the keys say it is
 * actually configured. A cloud build with no keys would otherwise render a
 * sign-in page that redirects nowhere.
 */
export function usesBase316(): boolean {
	return isCloudEdition() && read() !== null;
}

/** Throws rather than returning null: callers are already inside a cloud path. */
export function base316Config(): Base316Config {
	const config = read();

	if (!config) {
		throw new Error(
			"Base316 is not configured. Set BASE316_API_URL, BASE316_PUBLISHABLE_KEY and BASE316_SECRET_KEY."
		);
	}

	return config;
}

/**
 * Where Base316 returns somebody after the hosted pages.
 *
 * Matched against the environment's allow-list exactly, and sent again when
 * the code is redeemed, so it has to be derived the same way in both places.
 */
export function callbackUrl(): string {
	const base = process.env.NEXTAUTH_URL?.replace(/\/$/, "") ?? "";
	return `${base}/auth/callback`;
}

/** The hosted sign-in or sign-up page, branded for this environment. */
export function hostedAuthUrl(page: "sign-in" | "sign-up", state?: string): string {
	const { authUrl, publishableKey } = base316Config();
	const url = new URL(`${authUrl}/hosted/${page}`);

	url.searchParams.set("key", publishableKey);
	url.searchParams.set("redirect_uri", callbackUrl());

	if (state) url.searchParams.set("state", state);

	return url.toString();
}
