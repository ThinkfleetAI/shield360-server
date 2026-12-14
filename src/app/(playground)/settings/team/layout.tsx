import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — Team membership is Base316's, and the demo user has no Base316 session.
export default function TeamLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="team">{children}</DemoGate>;
}
