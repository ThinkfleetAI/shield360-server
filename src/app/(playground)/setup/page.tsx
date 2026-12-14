import { Suspense } from "react";
import SetupPage from "@/components/(playground)/setup/setup-page";

// SHIELD: the one setup page. Suspense for the ?tab= it reads from the address.
export default function Page() {
	return (
		<Suspense fallback={null}>
			<SetupPage />
		</Suspense>
	);
}
