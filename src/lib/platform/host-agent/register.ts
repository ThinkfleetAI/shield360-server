import { registerHostProvider, type HostProvider } from "@/lib/platform/ai-defense/providers";

// SHIELD: host agent — registers "caught on host" with the AI Defense command
// center. Imported for its side effect by the command center's read path.
const provider: HostProvider = {
	available: true,
	async read(scope, window) {
		const { hostReading } = await import("./store");
		return hostReading(scope.databaseConfigId, window);
	},
};
registerHostProvider(provider);

export const hostProviderRegistered = true;
