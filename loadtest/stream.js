// Streaming (Server-Sent Events) chat. k6 buffers the whole body, so this checks
// that the stream finishes with a `result` event and no `error` event.
//   http_req_waiting  = time to first byte
//   http_req_duration = whole run
// Run:  k6 run stream.js
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE_URL || 'http://localhost:8000/api/v1';

export const options = {
  vus: Number(__ENV.VUS || 2),
  duration: __ENV.DURATION || '1m',
  thresholds: {
    http_req_failed: ['rate<0.02'],
    checks: ['rate>0.98'],
  },
};

export default function () {
  const res = http.post(
    `${BASE}/chat`,
    JSON.stringify({ query: 'What is the notice period for resignation?', stream: true }),
    { headers: { 'Content-Type': 'application/json' }, timeout: '130s' },
  );

  check(res, {
    'status is 200': (r) => r.status === 200,
    'is an event stream': (r) => (r.headers['Content-Type'] || '').includes('text/event-stream'),
    'reports stages': (r) => String(r.body).includes('"type":"stage"'),
    'ends with a result': (r) => String(r.body).includes('"type":"result"'),
    'has no error event': (r) => !String(r.body).includes('"type":"error"'),
  });
  sleep(1);
}
