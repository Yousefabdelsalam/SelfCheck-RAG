// Free smoke test: no OpenAI calls, works even with a fake API key.
// Run:  k6 run smoke.js
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE_URL || 'http://localhost:8000/api/v1';

export const options = {
  vus: 5,
  duration: '20s',
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<300'],
  },
};

export default function () {
  const health = http.get(`${BASE}/health`);
  check(health, { 'health is 200': (r) => r.status === 200 });

  const ready = http.get(`${BASE}/ready`);
  check(ready, {
    'ready is 200': (r) => r.status === 200,
    'ready is true': (r) => r.status === 200 && r.json('ready') === true,
  });

  const stats = http.get(`${BASE}/cache/stats`);
  check(stats, { 'cache stats is 200': (r) => r.status === 200 });

  sleep(1);
}
