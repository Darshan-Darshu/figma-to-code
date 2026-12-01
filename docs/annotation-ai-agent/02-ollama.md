# Local Ollama

## Provider selection

The main process and generation CLI load `.env` from the `figma-to-code` project root. Copy `.env.example` to `.env` and set `CLOUD_PROVIDER=true` to route annotation, planning, generation, vision, and document embeddings through Vertex AI. If the setting is false or unset, calls continue to use local Ollama.

Vertex mode requires `VERTEX_AI_PROJECT`; `VERTEX_AI_LOCATION` defaults to `global`. Override the text, vision, and embedding models with `VERTEX_AI_TEXT_MODEL`, `VERTEX_AI_VISION_MODEL`, and `VERTEX_AI_EMBEDDING_MODEL`. Vertex errors are surfaced to the caller; the app does not fall back to Ollama.

## Vertex AI setup

1. Enable the Vertex AI API and billing for the configured Google Cloud project.
2. Grant the signed-in user Vertex AI permissions, such as `roles/aiplatform.user`.
3. Authenticate with Application Default Credentials: `gcloud auth application-default login`.
4. Set `CLOUD_PROVIDER=true` and `VERTEX_AI_PROJECT` in the local `.env` file.

The Google GenAI SDK uses ADC; do not put service-account keys or API keys in `.env`. Cloud mode sends model prompts and generation context, selected design images, and document text to Vertex AI. Keep `CLOUD_PROVIDER=false` when those inputs must remain local.

Intent parsing runs in the Electron main process against a local Ollama server. The renderer sends the brief and the chosen operations. It receives mentions, or a failure the modal can show. The renderer never opens a socket to Ollama.

## Endpoint

- Base URL: `http://127.0.0.1:11434`
- Generate API: `POST /api/chat`
- Default model name: `qwen2.5:14b`
- The model name is read from the environment variable `OLLAMA_MODEL` when it is set. The URL stays on localhost.

No API key is stored. If the server is down or the model is missing, the call returns `{ ok: false, message }` and the modal shows that message. The annotation project is not changed.

## IPC

Follow the existing bridge in `src/preload/preload.ts` and the handlers in `src/main/ipc.ts`.

- Channel: `agent:intent`
- Preload method: `parseAnnotationIntent(input) => Promise<IntentResult>`
- Handler validates `input` with the same style as `figma:import` (`isImportInput`). Unknown shapes return a failure. They are not forwarded to Ollama.

Input:

```ts
{
  brief: string
  operations: { id: string; method: string; path: string; name: string }[]
  screenName: string
}
```

The dialog lists the documents from the left Document tab. A checked document is not sent in full. Before the brief call, only passages that mention the annotation screen name, its route, or a selected API path are sent as `notes`.

The operations are the ones the user checked in the modal, not the whole catalog. `screenName` is the grounded frame name so the model can tell Login from Dashboard.

Output:

```ts
{ ok: true, intent: Intent } | { ok: false, message: string }
```

`Intent` is defined in the architecture doc. The handler parses the model's JSON and runs `parseIntent` before returning `ok: true`. Invalid JSON is one retry with the validator's error appended. A second failure returns `ok: false`.

Timeout is 60 seconds. A timed-out request returns a failure message and does not hang the modal.

## Prompt

The system prompt tells the model to return one JSON object and nothing else. The user message contains the brief, the screen name, and the operation list as `METHOD /path`.

The model must:

- Copy field and control labels from the brief.
- Attach a call only to a control the brief names, using a method and path from the supplied operations when one matches. A method and path written in the brief are kept when they match an operation by `operationKey` in `src/shared/annotation/schema.ts`.
- Represent success navigation and failure frames as mentions. It does not invent a screen the brief did not name.

The model must not return:

- Figma node ids
- `form.` or `server.` paths
- `requestMap`, rules, or bindings
- Operations the user did not select and the brief did not name

`parseIntent` drops mentions that fail those checks. A call whose method and path match neither the selected operations nor a `POST /path` phrase in the brief is dropped, and the result records a warning the modal can show.

## What stays local

The run order is the brief, the canvas page that opened the dialog, document search, layer text, the frame image, then `decide` and `compilePlan`. The dialog lists each stage while it runs. The page name is shown in the header as `Page · Design`. Confirm is still the only save.

Before the brief call, each checked document is split on blank lines into passages of about 800 characters. A passage is kept when it contains the annotation screen name, the screen route, or a selected API path such as `/page` or `GET /page`. The method alone does not keep a passage, and the brief is not a match key. Those passages are the `notes` on the brief call, still cut at 16,000 characters. `applyDocumentEvidence` reads the same passages and does not search the rest of the file. If more than four passages match and `nomic-embed-text` is available, `agent:retrieve` ranks only that filtered set against the screen name, route, and selected APIs, and the top four are sent. If the embed model is missing or Ollama is down, the filtered passages are sent in document order. If none are checked, the stage says `No document selected.` If nothing matches, the stage says `No document passage matched this screen or the selected APIs.` Matches show `Used N passages from <name>.` The run continues from the brief, the layer text, and the frame image. `applyDocumentEvidence` may mark a field required, or email format, only when that field's label is in the passage. It may add a call only when the same passage contains the control label and the checked `METHOD /path`.

Grounding, clustering, `decide`, and `compilePlan` do not call Ollama. They run in the renderer on `DesignFile` and `AnnotationProject`, which are already in memory.

Image matching is a second channel, `agent:vision`. The renderer sends the cached frame PNG (`design://` URL) and up to five text candidates per field or control. Main reads that file from the cache and posts it to the same chat endpoint with `images` set to the base64 PNG. The request sets `think` to false and waits up to 180 seconds, so a thinking vision model answers from the picture instead of spending the text-call minute on a reasoning trace. The vision model is `OLLAMA_VISION_MODEL` when set. Otherwise main reads `GET /api/tags` and uses the first installed model whose name contains `qwen3-vl`, then `qwen2.5vl`, then `llava`, then `minicpm-v`. Within a family, an `instruct` tag wins, and a model that does not advertise `thinking` wins over one that does. If none of those models are installed, the call is skipped and the modal shows `Image matching skipped. Pull qwen3-vl:8b to enable it.` A missing PNG skips with `Image matching skipped. This frame has no rendered image.` A timeout or a down server uses the same failure sentences as `agent:intent`, and the text grounding result is kept. The model may return only ids from the candidate list. `parseVisionPicks` drops any other id.
