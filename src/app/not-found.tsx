import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import getMessage from "@/constants/messages";

// SHIELD: the page for an address that does not exist — Shield360's own, in
// both themes, with a way home (it replaced the upstream "Bug or Feature?" page).
export default function NotFound() {
	const m = getMessage();
	return (
		<main className="flex min-h-screen items-center justify-center bg-stone-50 p-4 dark:bg-stone-950">
			<section className="w-full max-w-md rounded-lg border border-stone-200 bg-white p-6 text-center dark:border-stone-800 dark:bg-stone-900" data-testid="not-found">
				<div className="mx-auto flex w-fit items-center gap-2 text-stone-900 dark:text-stone-100">
					<ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
					<span className="text-sm font-semibold tracking-tight">Shield360</span>
				</div>
				<p className="mt-6 text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">404</p>
				<h1 className="mt-1 text-xl font-semibold text-stone-900 dark:text-stone-100">{m.NOT_FOUND_TITLE}</h1>
				<p className="mt-2 text-sm leading-6 text-stone-600 dark:text-stone-300">{m.NOT_FOUND_BODY}</p>
				<div className="mt-6 flex justify-center">
					<Link href="/home" className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-white hover:bg-primary/90">
						{m.NOT_FOUND_HOME}
					</Link>
				</div>
			</section>
		</main>
	);
}
