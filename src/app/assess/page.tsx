import getMessage from "@/constants/messages";
import Assessment from "./assessment";

// SHIELD: the AI risk self-assessment — a public page: no sign-in, and the
// answers are scored in the browser and never sent (lib/platform/assessment).
// Like /verify, it is outside the middleware matcher.

export const metadata = { title: getMessage().ASSESS_PAGE_TITLE };

export default function AssessPage() {
	return <Assessment />;
}
