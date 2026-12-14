import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — Documents: the demo has no document store connected.
export default function DocumentsLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="documents">{children}</DemoGate>;
}
