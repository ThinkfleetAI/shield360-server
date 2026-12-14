import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — Rex calls a paid model, which the server refuses in the demo.
export default function ChatLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="rex">{children}</DemoGate>;
}
