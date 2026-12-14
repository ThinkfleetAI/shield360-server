import type { ReactNode } from "react";
import DemoGate from "@/components/(playground)/demo/demo-gate";

// SHIELD: demo — Billing is Base316's, and the demo user has no Base316 session.
export default function BillingLayout({ children }: { children: ReactNode }) {
	return <DemoGate feature="billing">{children}</DemoGate>;
}
