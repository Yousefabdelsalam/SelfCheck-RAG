// Chat under load, with a small pool of standalone questions (no session_id),
// so repeats can be served by the answer cache.
//
//   k6 run chat.js                              cache on  -> mostly cache hits
//   k6 run -e VUS=3 -e DURATION=2m chat.js
//
// To measure the real graph instead, start the API with RAG_CACHE_ENABLED=false.
// Each uncached request makes several paid OpenAI calls: keep VUS small.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'http://localhost:8000/api/v1';

const cacheHitRate = new Rate('cache_hit_rate');
const cachedLatency = new Trend('chat_cached_ms', true);
const graphLatency = new Trend('chat_graph_ms', true);

const QUESTIONS = [
  'How many days of annual leave do full-time staff get?',
  'What is the notice period for resignation?',
  'Who approves remote work requests?',
  'How many days per week can staff work remotely?',
];

export const options = {
  vus: Number(__ENV.VUS || 3),
  duration: __ENV.DURATION || '1m',
  thresholds: {
    http_req_failed: ['rate<0.02'],
    // A full graph run takes seconds; a cache hit should be far quicker.
    chat_graph_ms: ['p(95)<40000'],
    chat_cached_ms: ['p(95)<2000'],
    checks: ['rate>0.98'],
  },
};

export default function () {
  const query = QUESTIONS[Math.floor(Math.random() * QUESTIONS.length)];
  const res = http.post(`${BASE}/chat`, JSON.stringify({ query }), {
    headers: { 'Content-Type': 'application/json' },
    timeout: '130s',
  });

  const ok = check(res, {
    'status is 200': (r) => r.status === 200,
    'has an answer': (r) => r.status === 200 && r.json('answer').length > 0,
  });

  if (ok) {
    const hit = res.json('cache_hit') === true;
    cacheHitRate.add(hit);
    (hit ? cachedLatency : graphLatency).add(res.timings.duration);
  }
  sleep(1);
}
