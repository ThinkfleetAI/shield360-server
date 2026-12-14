import { Suspense } from "react";
import OpsConsole from "@/components/ops/ops-console";

// SHIELD: operator console — the queue and the customers (layout.tsx: a 404 unless the console is on).
export default function OpsPage() {
	return (
		<Suspense>
			<OpsConsole />
		</Suspense>
	);
}
