"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { copyText, portalApi, usePortalData } from "@/components/portal/api";
import { CodeLine, PortalEmpty, PortalFailed, PortalLoading, PortalPanel } from "@/components/portal/states";
import type { RegistryLogin, Release, ReleaseList } from "@/lib/portal/types";

// SHIELD: customer portal — Downloads: the self-hosted image releases, the
// commands to pull and run them, and a registry login. When the registry
// cannot be read the page still shows the docs and the commands' shape.

export const DOCS_URL = "https://docs.shield360.ai/latest/shield360/self-hosted-image";

const copy = async (value: string) => {
	const m = getMessage();
	if (await copyText(value)) toast.success(m.PORTAL_COPIED);
	else toast.error(m.PORTAL_COPY_FAILED);
};

export function releaseCommands(registry: string, repository: string, release: Release) {
	const image = `${registry}/${repository}`;
	return {
		pullPlatform: release.platform ? `docker pull ${image}:${release.platform.tag}` : null,
		pullAllInOne: release.allInOne ? `docker pull ${image}:${release.allInOne.tag}` : null,
		runAllInOne: release.allInOne ? getMessage().PORTAL_RUN_ALLINONE_COMMAND(`${image}:${release.allInOne.tag}`) : null,
		bundle: release.platform
			? [
					`IMAGE=${image}:${release.platform.tag}`,
					'docker pull "$IMAGE"',
					'docker create --name shield360-bundle "$IMAGE"',
					"docker cp shield360-bundle:/app/selfhost ./shield360",
					"docker rm shield360-bundle",
				].join("\n")
			: null,
	};
}

function RegistryLoginPanel({ state }: { state: ReleaseList["registryLogin"] }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const [login, setLogin] = useState<RegistryLogin | null>(null);
	const [error, setError] = useState<string | null>(null);
	const get = async () => {
		setBusy(true);
		setError(null);
		try {
			setLogin(await portalApi<RegistryLogin>("/api/portal/registry-login", { method: "POST" }));
		} catch (err) {
			setError(err instanceof Error ? err.message : m.PORTAL_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<PortalPanel title={m.PORTAL_REGISTRY_TITLE} description={m.PORTAL_REGISTRY_DESCRIPTION}>
			{state !== "available" ? (
				<PortalEmpty>{m.PORTAL_REGISTRY_STATE(state)}</PortalEmpty>
			) : (
				<div className="flex flex-col gap-3">
					<div>
						<Button onClick={get} disabled={busy}>
							{busy ? m.PORTAL_WORKING : m.PORTAL_REGISTRY_GET}
						</Button>
					</div>
					{error ? <PortalFailed message={error} /> : null}
					{login ? (
						<div className="flex flex-col gap-2">
							<p className="text-sm text-stone-600 dark:text-stone-400">{m.PORTAL_REGISTRY_ISSUED(login.expiresAt.slice(0, 16).replace("T", " "))}</p>
							<CodeLine value={login.command} onCopy={() => copy(login.command)} />
						</div>
					) : null}
				</div>
			)}
		</PortalPanel>
	);
}

export default function PortalDownloads() {
	const m = getMessage();
	const [load, reload] = usePortalData<ReleaseList>("/api/portal/downloads");
	if (load.state === "loading") return <PortalLoading />;
	if (load.state === "error") return <PortalFailed message={load.message} onRetry={reload} />;
	const list = load.data;
	return (
		<>
			<div>
				<h1 className="text-2xl font-semibold text-stone-900 dark:text-stone-100">{m.PORTAL_NAV_DOWNLOADS}</h1>
				<p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
					{m.PORTAL_DOWNLOADS_DESCRIPTION}{" "}
					<a href={DOCS_URL} target="_blank" rel="noreferrer" className="text-orange-700 hover:underline dark:text-orange-400">
						{m.PORTAL_DOCS_LINK}
					</a>
				</p>
			</div>
			<RegistryLoginPanel state={list.registryLogin} />
			<PortalPanel title={m.PORTAL_RELEASES_TITLE}>
				{list.state === "unavailable" ? (
					<PortalEmpty>{m.PORTAL_RELEASES_UNAVAILABLE}</PortalEmpty>
				) : !list.releases.length ? (
					<PortalEmpty>{m.PORTAL_RELEASES_EMPTY}</PortalEmpty>
				) : (
					<ul className="flex flex-col gap-4">
						{list.releases.map((release, index) => {
							const commands = releaseCommands(list.registry, list.repository, release);
							return (
								<li key={release.version} className="rounded-md border border-stone-200 p-4 dark:border-stone-800">
									<details open={index === 0}>
										<summary className="cursor-pointer text-sm font-semibold text-stone-900 dark:text-stone-100">
											{m.PORTAL_RELEASE_VERSION(release.version)}
											{release.aliases.length ? <span className="ml-2 text-xs font-normal text-stone-500 dark:text-stone-400">{release.aliases.join(", ")}</span> : null}
										</summary>
										<div className="mt-3 flex flex-col gap-3">
											{commands.pullAllInOne ? (
												<div className="flex flex-col gap-1.5">
													<h3 className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.PORTAL_VARIANT_ALLINONE}</h3>
													<CodeLine value={commands.pullAllInOne} onCopy={() => copy(commands.pullAllInOne as string)} />
													{commands.runAllInOne ? <CodeLine value={commands.runAllInOne} onCopy={() => copy(commands.runAllInOne as string)} /> : null}
												</div>
											) : null}
											{commands.pullPlatform ? (
												<div className="flex flex-col gap-1.5">
													<h3 className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.PORTAL_VARIANT_PLATFORM}</h3>
													<CodeLine value={commands.pullPlatform} onCopy={() => copy(commands.pullPlatform as string)} />
													{commands.bundle ? <CodeLine value={commands.bundle} onCopy={() => copy(commands.bundle as string)} /> : null}
												</div>
											) : null}
										</div>
									</details>
								</li>
							);
						})}
					</ul>
				)}
			</PortalPanel>
		</>
	);
}
