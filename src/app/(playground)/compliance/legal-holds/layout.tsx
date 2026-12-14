import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — Legal holds: none are placed in the demo.
export default function ComplianceLegalHoldsLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="legalHolds">{children}</DemoGate>;
}
