import { handleQuery } from "@/lib/query/server";

export const dynamic = "force-dynamic";

// SHIELD: query engine — POST /api/query: named PromQL or builder queries and
// formulas over them, across every kind of data the caller holds. Each source
// a query names is authorised on the server for the person asking
// (lib/query/access.ts); the data source is their own current one.
// Request and response: lib/query/run.ts.

export const POST = (request: Request) => handleQuery(request);
