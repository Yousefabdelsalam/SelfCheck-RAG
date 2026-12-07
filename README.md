# SelfCheck RAG
 
**Question answering over your own PDFs, with answers that check themselves.**
 
Ingest documents, then ask about them. Each question runs through a LangGraph agent that analyses it, plans how to gather evidence, uses tools and retrieval only where they are needed, drafts an answer, and has a critic check that answer against its sources before returning it.
 
Answers carry citations. Every response reports which nodes ran and what the critic concluded, so a confident answer can be told apart from one that was accepted reluctantly.
 
## Contents
 
- [Key features](#key-features)
- [Tech stack](#tech-stack)
- [Quick start](#quick-start)
- [How a question is answered](#how-a-question-is-answered)
- [API reference](#api-reference)
- [Answer caching](#answer-caching)
- [Configuration](#configuration)
- [Docker](#docker)
- [Observability: LangSmith and Studio](#observability-langsmith-and-studio)
- [Production behaviour](#production-behaviour)
- [Load testing with Grafana k6](#load-testing-with-grafana-k6)
- [Tests](#tests)
- [Project layout](#project-layout)
- [Conventions](#conventions)
- [Known limits](#known-limits)
 
## Key features
 
| Feature | What it does |
| --- | --- |
| **Self-checking answers** | A critic node judges whether the context was sufficient and whether the answer stayed within it, and can send the run back for another attempt. |
| **Cited answers** | Every answer carries citations, plus a trace of the nodes that ran and the critic's conclusion. |
| **Adaptive planning** | The planner decides independently whether retrieval and tools are needed. Nodes that are not needed are skipped. |
| **Two-level answer cache** | An exact cache and a semantic cache serve repeated questions without running the graph or calling a model. |
| **Streaming** | Server-Sent Events show progress node by node. |
| **Conversation memory** | Recent turns are kept verbatim and older turns are kept as a summary. |
| **Production behaviour** | Health and readiness probes, retries with backoff, layered timeouts, structured logs and a uniform error envelope. |
| **Tracing and cost estimates** | LangSmith traces every node, model call and retriever. Costs are also estimated in-process. |
| **Load-tested** | k6 scripts and baseline results are included. |
 
## Tech stack
 
| Area | Technology |
| --- | --- |
| API | FastAPI, served with Uvicorn |
| Agent | LangGraph |
| Models | OpenAI (chat and embeddings) |
| Vector store | Chroma (local or as a separate server) |
| Cache | In-process, or Redis (optional) |
| Tracing | LangSmith (optional) |
| Packaging | uv, Docker Compose |
| Load testing | Grafana k6 |
 
## Quick start
 
```bash
cp .env.example .env          # then set OPENAI__API_KEY
uv sync
uv run uvicorn app.main:app --reload
```
 
On Windows PowerShell, use `Copy-Item .env.example .env` for the first command, and `curl.exe` instead of `curl` in the examples below.
 
Open `http://localhost:8000/docs` for the interactive API documentation.
 
```bash
# Ingest a document
curl -F "file=@handbook.pdf" http://localhost:8000/api/v1/upload
 
# Ask about it
curl -X POST http://localhost:8000/api/v1/chat \
  -H 'content-type: application/json' \
  -d '{"query": "How many days of leave do staff get?"}'
 
# Stream the run instead
curl -N -X POST http://localhost:8000/api/v1/chat \
  -H 'content-type: application/json' \
  -d '{"query": "How much leave?", "stream": true}'
```
 
Ingestion also runs offline, without the API:
 
```bash
uv run python -m app.ingestion handbook.pdf policies.pdf
```
 
**Starting without an API key is allowed.** The process boots, logs `bootstrap.degraded`, and serves `/health` and `/reset-memory`. `/chat` and `/upload` answer `502` and explain what is missing. A container that refuses to start makes `/health` unreachable exactly when someone is diagnosing why.
 
## How a question is answered
 
```mermaid
flowchart LR
    START --> memory_loader --> query_analyzer --> planner
    planner -->|tools needed| tools
    planner -->|retrieval only| retriever
    planner -->|neither| generator
    tools -->|retrieval needed| retriever
    tools -->|no retrieval| generator
    retriever --> generator
    generator --> critic
    critic -->|insufficient context| planner
    critic -->|accepted| memory_writer --> END
```
 
The planner decides independently whether retrieval and tools are needed, and the graph routes past whichever is not: a question needing neither never enters those nodes.
 
The critic judges two things separately: whether the context was sufficient, and whether the answer stayed within it. Only insufficient context sends the run back to the planner. An answer that strayed from context it already had is not fixed by retrieving again. Revisions are capped by `AGENT__MAX_REVISIONS`.
 
**Tools** are a calculator, a clock, and a web search interface. No search backend ships. The default one fails with a stated reason, so a plan that reaches for it produces a legible gap rather than a silent one.
 
## API reference
 
| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/v1/chat` | Ask a question. `stream: true` returns Server-Sent Events. |
| `POST` | `/api/v1/upload` | Ingest a PDF (multipart, 50 MB limit). |
| `POST` | `/api/v1/reset-memory` | Forget one conversation. |
| `GET` | `/api/v1/cache/stats` | Cache counters and the versions in force. |
| `GET` | `/api/v1/health` | Liveness. Cheap, no dependency calls. |
| `GET` | `/api/v1/ready` | Readiness, per registered component. |
 
### Errors
 
Errors always return the same envelope with `code`, `message`, `request_id` and `details`. The response echoes `X-Request-ID`, which also appears on every log line for that request.
 
### Streaming
 
With `stream: true` the response is `text/event-stream`, one JSON object per event:
 
- `stage`: a graph node finished, so progress is visible during a slow run.
- `answer`: a draft was written (twice, if the critic sent the run back).
- `result`: terminal, carrying the same body as the non-streaming response.
 
A failure after streaming has begun arrives as a terminal `error` event, because the HTTP status is already committed by then.
 
## Answer caching
 
A question that has already been answered does not run the graph again.
 
```
request -> exact cache -> semantic cache -> the graph
```
 
- **Exact cache:** keys on the question after normalisation. Case, whitespace and typographic punctuation are erased, and nothing else is.
- **Semantic cache:** runs only when the exact key missed. It embeds the question and compares it against the cached ones, serving the nearest above `RAG_CACHE_SIMILARITY_THRESHOLD`.
 
Every response says which happened:
 
```json
{ "cache_hit": true, "cache_type": "semantic", "cache_age": 41.2, "answer": "..." }
```
 
**A hit runs no nodes and calls no model.** It still appends the turn to conversation memory, because that costs a dictionary write rather than a model call.
 
**Only answers the critic stood behind are cached.** An answer that was not grounded, ran out of context, failed a tool call, or landed below `AGENT__MIN_CONFIDENCE` is finished but not correct. Caching it would turn one bad answer into every future answer to that question.
 
**Follow-up questions are neither served nor stored.** "And for part-time staff?" means something different in every conversation it appears in, so sessions that already have a turn on record bypass the cache in both directions. What remains cached is the set of questions that stand on their own.
 
### Invalidation
 
An entry is only valid under the three conditions that produced it, and all three are part of its key:
 
| Version | Derived from | Moves when |
| --- | --- | --- |
| `knowledge_base_version` | A counter advanced by ingestion | A document is indexed, by API or CLI |
| `model_version` | `OPENAI__CHAT_MODEL` and `AGENT__TEMPERATURE` | Either is changed |
| `prompt_version` | A digest of `app/prompts/templates/` | Any template is edited |
 
Nothing has to be remembered or bumped by hand. Editing a prompt or swapping a model invalidates the cache by changing what the entries are keyed under. The TTL (`RAG_CACHE_TTL_SECONDS`) is the backstop for everything these three do not cover.
 
### Backend
 
The cache is in-process by default. Set `RAG_CACHE_REDIS_URL` to share the cache across replicas and restarts. This also makes the knowledge base version shared, so a replica that did not perform an ingestion still stops serving answers from the corpus that preceded it.
 
```bash
uv sync --extra redis
RAG_CACHE_REDIS_URL=redis://localhost:6379/0
```
 
Redis is verified with one round trip at boot. If the package is missing or the server is unreachable, the process logs `cache.redis_unavailable` and runs on the in-memory backend. A Redis that fails later degrades to a cache that misses. Neither ever fails a request: the whole layer is an optimisation, and an optimisation that can break the thing it optimises is not one.
 
### Cache observability
 
`GET /api/v1/cache/stats` reports `cache_hits_total`, `cache_misses_total`, `exact_cache_hits`, `semantic_cache_hits`, `cache_hit_rate` and `estimated_llm_calls_saved`, alongside the three versions currently in force. Counters are per process.
 
Lookups and stores are traced as `cache.lookup` and `cache.store` spans carrying `cache_hit`, `cache_type`, `cache_key` and `cache_age`, so a hit is visible in LangSmith as a run that answered without calling anything.
 
## Configuration
 
Every setting is an environment variable. Nested ones use a double underscore (`OPENAI__API_KEY`). `.env.example` lists all of them with defaults. The ones that matter most:
 
| Variable | Default | Notes |
| --- | --- | --- |
| `OPENAI__API_KEY` | none | Required for `/chat` and `/upload`. |
| `OPENAI__CHAT_MODEL` | `gpt-4o` | |
| `OPENAI__EMBEDDING_MODEL` | `text-embedding-3-small` | Changing this invalidates the index. |
| `CHROMA__HOST` / `CHROMA__PORT` | unset | Set to use a Chroma server. Unset persists locally. |
| `AGENT__MAX_REVISIONS` | `2` | Critic to planner loops allowed. |
| `RAG_CACHE_ENABLED` | `true` | Answer cache. Off means every question runs the graph. |
| `RAG_CACHE_TTL_SECONDS` | `3600` | Backstop for what versioning does not catch. |
| `RAG_CACHE_SIMILARITY_THRESHOLD` | `0.92` | Below this, a question is not the same question. |
| `RAG_CACHE_REDIS_URL` | unset | Set to share the cache. Unset keeps it in-process. |
| `MEMORY__SHORT_TERM_TURNS` | `6` | Turns kept verbatim. Older ones survive as a summary. |
| `RESILIENCE__REQUEST_TIMEOUT_SECONDS` | `120` | Time to first byte, not total. |
| `LANGSMITH__ENABLED` | `false` | Set with `LANGSMITH__API_KEY` to trace runs. |
 
## Docker
 
```bash
cp .env.example .env          # then set OPENAI__API_KEY
docker compose up --build
```
 
This starts the API with Chroma as a separate service, so rebuilding the API does not lose the index. For a single container, drop the `chroma` service and unset `CHROMA__HOST`. The API then persists to its own volume.
 
```bash
docker compose ps             # health status of both services
docker compose logs -f api
docker compose down           # add -v to discard the index too
```
 
> **The API runs one worker on purpose.** Conversation memory is in-process, so a second worker would answer follow-up questions from a session it has never seen. Replace `InMemoryStore` with a shared implementation before scaling out.
 
## Observability: LangSmith and Studio
 
Tracing is configured with the double-underscore names below, not the standard `LANGSMITH_*` ones. When `LANGSMITH__ENABLED` is not `true`, the app switches tracing off even if `LANGSMITH_TRACING` is set in your shell.
 
```bash
LANGSMITH__ENABLED=true
LANGSMITH__API_KEY=lsv2_...
LANGSMITH__PROJECT=agentic-rag
```
 
Leaving a key blank is the same as not setting it. Traces appear at <https://smith.langchain.com> under the `agentic-rag` project.
 
### LangSmith Studio
 
To drive the graph from LangSmith Studio, run the LangGraph dev server. The CLI is deliberately not a project dependency. `--with` adds it for this one run:
 
```bash
uv run --with "langgraph-cli[inmem]" langgraph dev
```
 
Then open <https://smith.langchain.com/studio/?baseUrl=http://127.0.0.1:2024>, choose `agentic_rag`, and give it `{"query": "...", "session_id": "studio-1"}`.
 
- Studio runs the graph directly, so it bypasses the answer cache.
- Do not run it at the same time as the API. Both open the same local `.chroma` directory.
- If no traces appear from Studio, also export the standard `LANGSMITH_API_KEY`, `LANGSMITH_TRACING=true` and `LANGSMITH_PROJECT` in the shell.
 
## Production behaviour
 
**Health checks.** `/health` is liveness and touches nothing. `/ready` reports each registered component. Both are cheap by design: the readiness probe does not call OpenAI, because a probe polled every few seconds must not bill per poll. `ChatService.probe()` and `EmbeddingService.probe()` make real round trips when that is actually what you want.
 
**Retries.** Calls to Chroma retry transient failures with exponential backoff and jitter. Rejections are not retried: a bad filter fails identically the second time, so retrying only makes the error slower and the dependency busier. OpenAI calls retry inside the client (`OPENAI__MAX_RETRIES`).
 
**Timeouts.** Timeouts are layered:
 
| Setting | Applies to |
| --- | --- |
| `RESILIENCE__REQUEST_TIMEOUT_SECONDS` | HTTP requests |
| `AGENT__REQUEST_TIMEOUT_SECONDS` | Chat calls |
| `OPENAI__TIMEOUT_SECONDS` | Embeddings |
| `TOOLS__TIMEOUT_SECONDS` | Each tool call |
 
The HTTP budget covers time-to-first-byte only, so streaming runs are not cut off mid-answer.
 
**Embedding cache.** Query embeddings are cached with a TTL, keyed by model and text. Concurrent misses on the same key share one load rather than each starting their own. Document embeddings are not cached, because each chunk is embedded once.
 
**Observability.** With LangSmith enabled, every node, model call and retriever is traced with latency, tokens, cost, retrieved documents, the final prompt, the final answer and errors. Costs are also estimated in-process, so they appear in logs whether or not tracing is on. Logs are structured JSON (`LOGGING__JSON_FORMAT=false` for readable local output).
 
## Load testing with Grafana k6
 
Load tests use [Grafana k6](https://grafana.com/docs/k6/latest/). The scripts and baseline results live in [`loadtest/`](loadtest/README.md).
 
**Install (Windows):** `winget install k6 --source winget`
 
**Run:** start the API, then run from the `loadtest/` folder.
 
```powershell
# One script
k6 run smoke.js
 
# All scripts
powershell -ExecutionPolicy Bypass -File .\run-all.ps1
```
 
### Test scripts
 
| Script | What it tests | Paid OpenAI calls |
| --- | --- | --- |
| `smoke.js` | Health, readiness and cache stats endpoints | No |
| `upload.js` | Ingests `handbook.pdf` once | Yes |
| `chat.js` | Chat, with cached and uncached latency | Yes, on cache misses |
| `stream.js` | Streaming chat | Yes, on cache misses |
| `conversation.js` | Multi-turn sessions | Yes |
 
> Scripts that call OpenAI cost real money. Keep the virtual-user count and duration small, and check the estimated cost before running them.
 
### Results: `chat.js`
 
Measured on a local machine with one API worker.
 
| | Cache on | Cache off |
| --- | --- | --- |
| Virtual users | 3 | 2 |
| Requests | 122 | 21 |
| Failed | 0% | 0% |
| Cache hit rate | 95.1% | 0% |
| Median response | 24 ms | 9 s |
| p95 response | 48 ms | 12 s |
 
With the cache on, the median response drops from about 9 seconds to 24 milliseconds. The hit rate is high because the test repeats four questions, so these figures are **light-load baselines, not capacity limits.**
 
### Live dashboard
 
k6 can show a live web dashboard while a test runs. The screenshot below is the **Overview** tab of one run: request and iteration rates, request duration, failed requests, virtual users and transfer rate over time.
 
![k6 web dashboard, Overview tab, during a load test of the API](docs/images/k6-dashboard.png)
 
*k6 web dashboard (Overview). This run shows 0% failed requests, about 0.4 requests per second and a request duration of about 13 s.*
 
To open the dashboard for your own run (PowerShell):
 
```powershell
$env:K6_WEB_DASHBOARD = "true"
k6 run chat.js
```
 
Then open the address k6 prints (by default `http://127.0.0.1:5665`). Add `$env:K6_WEB_DASHBOARD_EXPORT = "report.html"` to also save a standalone HTML report.
 
## Tests
 
```bash
uv run pytest                      # everything
uv run pytest -m "not integration" # fast unit suite
uv run pytest -m integration       # real stack, no network
uv run ruff check app tests
uv run mypy app
```
 
Integration tests wire the production container and stub only the two paid network calls. The real PDF loader, splitter, Chroma collection, retrievers, graph and HTTP app all run. No test reaches the network.
 
## Project layout
 
| Path | Responsibility |
| --- | --- |
| `app/config` | Typed settings loaded from the environment |
| `app/core` | Logging, tracing, errors, middleware, DI container, retry, cache |
| `app/api` | HTTP transport: routers and dependency providers |
| `app/agents` | The LangGraph agent: state, nodes, graph, facade |
| `app/retrieval` | Vector store, retrievers, filters, compression |
| `app/ingestion` | PDF loading, chunking, indexing, pipeline |
| `app/memory` | Conversation summary, short-term window, user context |
| `app/tools` | Calculator, clock, web search interface, registry |
| `app/services` | Chat and embedding clients |
| `app/prompts` | Prompt templates and renderer |
| `app/models` | Pydantic base schemas and API payloads |
| `loadtest/` | k6 scripts and baseline results |
 
## Conventions
 
- Dependencies flow inward: `api → services → domain contracts`. Nothing in `services` or below imports FastAPI.
- Concrete implementations are chosen in one place, `app/core/bootstrap.py`, and resolved by type from the `Container`.
- Contracts are Protocols. Collaborators arrive via constructor injection.
- Graph nodes communicate only through state. No node imports another.
- Every error reaching the transport becomes an `ErrorResponse` carrying the `X-Request-ID` correlation id.
 
## Known limits
 
- **Memory and the embedding cache are in-process.** They do not survive a restart or span replicas. Both are seams, not assumptions.
- **No sparse retrieval backend.** Hybrid search fuses dense and sparse rankings, but with nothing registered on the sparse side it degrades to dense and says so in the result trace.
- **Metadata values are strings.** Ingestion writes `page="3"`, so `eq` and `in` filters behave, while `gt` and `lt` compare lexically.
- **Semantic cache lookup is a linear scan.** Cached vectors are compared in process, bounded by `RAG_CACHE_SEMANTIC_MAX_ENTRIES`. A vector-native index (RediSearch, or the Chroma collection itself) is the seam for a larger cache.
- **Without Redis, offline ingestion cannot invalidate the API's cache.** The knowledge base version lives in the cache backend, and an in-process one dies with the CLI. Either set `RAG_CACHE_REDIS_URL` or ingest through `/upload`.
- **No web search backend ships.** The default fails with a stated reason.
- **Cost figures are estimates** from a local price table, and embedding token counts are approximated from text length because the endpoint reports none.
 
