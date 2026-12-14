import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — eDiscovery searches what legal holds keep; none are placed in the demo.
export default function ComplianceEdiscoveryLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="legalHolds">{children}</DemoGate>;
}
