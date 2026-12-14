import { registerDefendFeed } from "@/lib/platform/blocking/layers";
import { registerClientTypeProvider, registerTrapProvider } from "@/lib/platform/ai-defense/providers";
import { defendClientTypes } from "./client-types";
import { defendTraps } from "./traps-provider";
import { defendFeed } from "./feed";

// SHIELD: Defend — registers its producers once, at server start (lib/startup/node.ts):
// the block-everywhere layer (feed.ts) and AI Defense's client-type split (client-types.ts).
registerDefendFeed(defendFeed());
// SHIELD: Defend traps — AI Defense's traps part (traps-provider.ts).
registerTrapProvider(defendTraps);
registerClientTypeProvider(defendClientTypes);
