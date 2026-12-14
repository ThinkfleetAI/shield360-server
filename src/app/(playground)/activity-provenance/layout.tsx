import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — Agent activity: the demo records no activity provenance.
export default function ActivityProvenanceLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="provenance">{children}</DemoGate>;
}
