import { demoEnabled, demoSignUpUrl } from "@/lib/demo/config";

// SHIELD: demo — what the app shell needs to show the demo banner. Null for
// everybody outside the demo organisation and on every deployment without one.

export type DemoSnapshot = { signUpUrl: string };

async function signUpUrl(): Promise<string> {
	if (process.env.SHIELD360_DEMO_SIGNUP_URL) return demoSignUpUrl();
	const { usesBase316, hostedAuthUrl } = await import("@/lib/base316/config");
	if (usesBase316()) {
		try {
			return hostedAuthUrl("sign-up", "/home");
		} catch {
			return demoSignUpUrl();
		}
	}
	return "/register";
}

export async function getDemoSnapshot(): Promise<DemoSnapshot | null> {
	if (!demoEnabled()) return null;
	const { isDemoSession } = await import("@/lib/demo/read-only");
	if (!(await isDemoSession().catch(() => false))) return null;
	return { signUpUrl: await signUpUrl() };
}
