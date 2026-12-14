import { registerRogueProvider, type RogueProvider } from "@/lib/platform/ai-defense/providers";
import { rogueProvider } from "@/lib/platform/rogue/api";

// Registers the rogue score and containment with the AI Defense command
// center. Imported for its side effect by the command center's read path and
// at startup, so whichever module graph serves the screen has it.
const provider: RogueProvider = rogueProvider;
registerRogueProvider(provider);

export const rogueProviderRegistered = true;
