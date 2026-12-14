import { handleCatalog } from "@/lib/query/server";

export const dynamic = "force-dynamic";

// SHIELD: query engine — GET /api/query/catalog: the sources the caller may
// query, with their labels, for the editor; `?metric=` lists an OTel metric's labels.

export const GET = (request: Request) => handleCatalog(request);
