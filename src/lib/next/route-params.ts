// SHIELD: Next.js 15 — a route's dynamic segments (`params`) arrive as a
// promise. Handlers here were written for the resolved object; this wraps one
// so it is handed `params` already awaited, whatever wraps it inside
// (permission checks, audit, demo guards). The exported handler then has the
// type Next.js checks for, and the code inside is unchanged.
//
//   export const GET = withResolvedParams(withRouteAccess("x.read", GETHandler));

export function withResolvedParams<Req, C extends { params?: unknown }, R>(
	handler: (request: Req, context: C) => R
): (request: Req, context: Omit<C, "params"> & { params: Promise<Awaited<NonNullable<C["params"]>>> }) => Promise<Awaited<R>> {
	const resolved = async (request: Req, context: Omit<C, "params"> & { params: Promise<Awaited<NonNullable<C["params"]>>> }): Promise<Awaited<R>> => {
		const params = await context?.params;
		return (await handler(request, { ...(context as object), params } as unknown as C)) as Awaited<R>;
	};
	// Whatever a wrapper hung on the handler (its permission, for instance)
	// stays visible on the exported one.
	return Object.assign(resolved, handler);
}

/** A route context with its params as Next.js 15 passes them (a promise), for calling a handler directly. */
export function routeContext<C extends { params?: unknown }>(context: C): Omit<C, "params"> & { params: Promise<Awaited<NonNullable<C["params"]>>> } {
	return { ...context, params: Promise.resolve(context?.params) } as Omit<C, "params"> & { params: Promise<Awaited<NonNullable<C["params"]>>> };
}
