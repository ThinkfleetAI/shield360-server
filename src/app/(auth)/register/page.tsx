import { redirect } from "next/navigation";
import { hostedAuthUrl, usesBase316 } from "@/lib/base316/config";
import { registrationMode } from "@/lib/registration";
import getMessage from "@/constants/messages";
import RegisterForm from "./register-form";

// SHIELD: whether anybody is registered yet decides the notice, so this page
// is rendered per request rather than once at build time.
export const dynamic = "force-dynamic";

/**
 * Signing up in the cloud edition creates a Base316 account, not a Shield360
 * one, so this hands straight over to Base316's hosted sign-up page.
 *
 * Whether that page offers sign-up at all is the environment's setting: an
 * environment that admits people by invitation only turns it off there rather
 * than here.
 *
 * Everywhere else the notice says who may register: the first account becomes
 * the administrator, and after that registration is by invitation. The server
 * enforces this (src/lib/registration.ts); the notice only explains it.
 */
export default async function Register() {
	if (usesBase316()) {
		redirect(hostedAuthUrl("sign-up"));
	}

	const m = getMessage();
	let notice: string | undefined;
	try {
		const mode = await registrationMode();
		if (mode === "bootstrap") notice = m.AUTH_REGISTER_BOOTSTRAP;
		if (mode === "invitation") notice = m.AUTH_REGISTER_INVITATION_ONLY;
	} catch {
		// The database being unreachable is reported by the registration itself.
	}

	return <RegisterForm notice={notice} />;
}
