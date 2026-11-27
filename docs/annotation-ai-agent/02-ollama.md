# Local Ollama

Intent parsing runs in the Electron main process against a local Ollama server. The renderer sends the brief and the chosen operations. It receives mentions, or a failure the modal can show. The renderer never opens a socket to Ollama.

## Endpoint

- Base URL: `http://127.0.0.1:11434`
- Generate API: `POST /api/chat`
- Default model name: `qwen2.5:7b`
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

Grounding, clustering, and `compilePlan` do not call Ollama. They run in the renderer on `DesignFile` and `AnnotationProject`, which are already in memory. A later slice may send two node cards back to the model when structural scores tie and both cards lack text. That call is a separate channel, specified in the implementation slices, and it is not part of `agent:intent`.
