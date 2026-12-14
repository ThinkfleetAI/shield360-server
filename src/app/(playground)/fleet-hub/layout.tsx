import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — Fleet Hub reads live collectors from the OpAMP server, which the demo has none of.
export default function FleetHubLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="fleetHub">{children}</DemoGate>;
}
