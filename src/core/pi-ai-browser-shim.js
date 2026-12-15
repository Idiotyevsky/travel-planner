// Lightweight browser/WebView shim for @earendil-works/pi-ai.
// Re-exports only the authentic pure-JS runtime utilities required by @earendil-works/pi-agent-core
// so Vite does not bundle unused Node/cloud provider SDKs (Bedrock, Mistral, Anthropic, etc.)
// while all LLM traffic stays securely routed through Shitu's Tauri/local `chat` bridge via `streamFn`.
export {
  EventStream,
  AssistantMessageEventStream,
  createAssistantMessageEventStream,
} from '../../node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js';
export { validateToolArguments } from '../../node_modules/@earendil-works/pi-ai/dist/utils/validation.js';
export { parseStreamingJson } from '../../node_modules/@earendil-works/pi-ai/dist/utils/json-parse.js';

export function streamSimple() {
  throw new Error('Shitu Pi runtime requires a configured streamFn (createShituStreamFn).');
}

export async function completeSimple() {
  throw new Error('Shitu Pi runtime requires a configured streamFn (createShituStreamFn).');
}
