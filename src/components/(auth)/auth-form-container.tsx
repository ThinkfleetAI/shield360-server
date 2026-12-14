"use client";
import type { JSX } from "react";
import { MoveRightIcon } from "lucide-react";
import { Globe } from "lucide-react";
import { Button } from "../ui/button";
import Link from "next/link";
import Confetti from "../common/confetti";
import getMessage from "@/constants/messages";

export default function AuthFormContainer({
	children,
}: {
	children: JSX.Element;
}) {
	const m = getMessage();
	return (
		<div className="flex flex-col justify-center p-8 lg:p-16 bg-stone-50 dark:bg-stone-900 relative">
			<Confetti />
			<div className="flex flex-col w-full max-w-sm mx-auto gap-12 z-10">
				<div className="text-center">
					<h1 className="text-4xl font-bold tracking-tight text-primary">
						{m.AUTH_WELCOME}
					</h1>
					<p className="text-stone-600 dark:text-stone-400">
						{m.AUTH_SUBTITLE}
					</p>
				</div>
				{children}
				<div className="grid grid-cols-2 text-center text-sm">
					<Link
						// SHIELD: the source repository is private; send people to the site.
						href={"https://shield360.ai"}
						target="_blank"
						className="w-full"
					>
						<Button
							className={`w-full rounded-full gap-2 font-bold bg-stone-900 text-stone-50 hover:bg-stone-900/90 dark:bg-stone-300 dark:text-stone-700 dark:hover:bg-stone-300/90`}
						>
							{m.AUTH_WEBSITE}
							<Globe className="ml-2 w-4" />
						</Button>
					</Link>
					<Link
						href="https://docs.shield360.ai/latest/overview"
						target="_blank"
					>
						<Button variant={"ghost"} className="hover:bg-stone-100 hover:text-stone-900 dark:hover:bg-stone-800 dark:hover:text-stone-100 dark:text-stone-300">
							<b>{m.AUTH_DOCUMENTATION}</b>
							<MoveRightIcon className="ml-2 h-5 w-5" />
						</Button>
					</Link>
				</div>
			</div>
		</div>
	);
}
