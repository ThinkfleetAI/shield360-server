import { withAddinAccess } from "@/lib/platform/office-addin/access";
import { screeningForm } from "@/lib/platform/governance/intake/screening";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 for Microsoft 365 — the EU AI Act Art. 5 screening questions.
//
// GET /api/office-addin/screening
//   The eight prohibited-practice questions, in Art. 5(1) order, with their
//   title and hint, from the same message catalog the web form uses, so the
//   add-in's "Request approval" form asks exactly what Shield360 asks. Needs
//   the permission to submit AI requests.

async function GETHandler() {
	return Response.json({ data: screeningForm() }, { headers: { "Cache-Control": "no-store" } });
}

export const GET = withAddinAccess("intake.submit", GETHandler);
