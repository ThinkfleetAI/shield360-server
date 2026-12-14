import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — Detection rules: the demo has none of its own.
export default function RuleEngineLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="detections">{children}</DemoGate>;
}
