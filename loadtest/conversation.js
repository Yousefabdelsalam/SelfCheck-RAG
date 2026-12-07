// Multi-turn conversations: each virtual user keeps one session_id and asks a
// question followed by follow-ups. Sessions with history bypass the answer cache,
// so every follow-up runs the full graph (and costs OpenAI calls). Keep VUS small.
// Run:  k6 run conversation.js
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE_URL || 'http://localhost:8000/api/v1';
const RUN = Date.now(); // keeps session ids unique across repeated runs

const TURNS = [
  'How many days of annual leave do full-time staff get?',
  'And for part-time staff?',
  'Can unused days be carried over?',
];

export const options = {
  vus: Number(__ENV.VUS || 2),
  iterations: Number(__ENV.ITERATIONS || 4), // total conversations across all VUs
  thresholds: {
    http_req_failed: ['rate<0.02'],
    checks: ['rate>0.98'],
  },
};

export default function () {
  const sessionId = `k6-${RUN}-${__VU}-${__ITER}`;
  const headers = { 'Content-Type': 'application/json' };

  for (const query of TURNS) {
    const res = http.post(`${BASE}/chat`, JSON.stringify({ query, session_id: sessionId }), {
      headers,
      timeout: '130s',
    });
    check(res, {
      'status is 200': (r) => r.status === 200,
      'keeps the session': (r) => r.status === 200 && r.json('session_id') === sessionId,
      'not served from cache': (r) => r.status === 200 && r.json('cache_hit') === false,
    });
    sleep(1);
  }

  const reset = http.post(`${BASE}/reset-memory`, JSON.stringify({ session_id: sessionId }), {
    headers,
  });
  check(reset, { 'memory reset is 200': (r) => r.status === 200 });
}
