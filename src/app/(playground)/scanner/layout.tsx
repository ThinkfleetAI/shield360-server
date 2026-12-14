import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — Scans: the demo has no scanner connected.
export default function ScannerLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="scans">{children}</DemoGate>;
}
