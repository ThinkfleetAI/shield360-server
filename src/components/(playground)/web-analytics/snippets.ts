// SHIELD: web analytics — the snippets the setup state shows. Code, not copy:
// kept out of the messages file.

import { BROWSER_KEY_PLACEHOLDER } from "@/components/(playground)/browser-rum/snippets";

export { BROWSER_KEY_PLACEHOLDER };

export function analyticsScriptSnippet(endpoint: string, key: string = BROWSER_KEY_PLACEHOLDER): string {
	return `<script
  src="https://cdn.jsdelivr.net/npm/@shield360/web@0/dist/shield360-web.iife.js"
  data-key="${key}"
  data-endpoint="${endpoint}"
  data-service="my-web-app"
  data-consent="required"
  data-consent-adapters="tcf,cookiebot,onetrust"
  async></script>`;
}

export const SECTION_SNIPPET = `<section data-s360-section="pricing">…</section>
<div data-s360-section="testimonials">…</div>`;

export const CONSENT_SNIPPET = `// From your own consent banner:
window.Shield360Web.setConsent({ analytics: true });  // visitor id (and fingerprint, if enabled)
window.Shield360Web.setConsent({ analytics: false }); // deletes them at once`;
