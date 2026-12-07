# k6 load tests for Agentic RAG

Run these from this folder, with the API running separately from `D:\Agentic-RAG`.

| File | What it tests | Costs OpenAI money? |
| --- | --- | --- |
| `smoke.js` | health, ready, cache stats | No |
| `upload.js` | ingests `handbook.pdf` once | Yes, a few embeddings |
| `chat.js` | chat with a question pool, cache hit vs graph latency | Yes on cache misses |
| `stream.js` | streaming (SSE) chat | Yes on cache misses |
| `conversation.js` | multi-turn sessions, never cached | Yes, every turn |
| `run-all.ps1` | all of the above, in order | Yes |

Never run `upload.js` during a chat test: an upload invalidates the answer cache.
