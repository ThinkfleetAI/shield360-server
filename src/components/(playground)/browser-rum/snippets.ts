// SHIELD: browser monitoring (RUM) — the Web SDK snippets the Setup page and
// a new key show. Code, not copy: kept out of the messages file.

export const BROWSER_KEY_PLACEHOLDER = "s360_web_YOUR_BROWSER_KEY";

export function npmSnippet(key: string, endpoint: string): string {
	return `npm install @shield360/web

// At the start of your app, before other code runs:
import { init } from "@shield360/web";

init({
  key: "${key}",
  endpoint: "${endpoint}",
  service: "my-web-app",
  environment: "production",
  // Origins (besides your own) whose requests should link to backend traces:
  traceOrigins: ["https://api.example.com"],
});`;
}

export function scriptSnippet(key: string, endpoint: string): string {
	return `<script
  src="https://cdn.jsdelivr.net/npm/@shield360/web@0/dist/shield360-web.iife.js"
  data-key="${key}"
  data-endpoint="${endpoint}"
  data-service="my-web-app"
  data-environment="production"
  data-trace-origins="https://api.example.com"
  async></script>`;
}

export const CORS_SNIPPET = `# Your API must allow the traceparent header from your site, for example:
Access-Control-Allow-Headers: traceparent, content-type`;
