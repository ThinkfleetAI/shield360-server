import { notFound } from "next/navigation";
import OpsCustomer from "@/components/ops/ops-customer";

// SHIELD: operator console — one customer (layout.tsx: a 404 unless the console is on).
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export default async function OpsCustomerPage({ params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (!ID.test(id)) notFound();
	return <OpsCustomer id={id} />;
}
