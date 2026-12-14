import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — Agent tests run with your own model keys, which the demo has none of.
export default function AgentTestsLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="agentTests">{children}</DemoGate>;
}
