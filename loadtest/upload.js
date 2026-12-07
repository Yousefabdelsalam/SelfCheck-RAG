// Ingests handbook.pdf once. Run this BEFORE the chat tests, never during them:
// every upload bumps the knowledge-base version and invalidates the answer cache.
// Run:  k6 run upload.js
import http from 'k6/http';
import { check } from 'k6';

const BASE = __ENV.BASE_URL || 'http://localhost:8000/api/v1';
const pdf = open('./handbook.pdf', 'b'); // relative to this script file

export const options = {
  vus: 1,
  iterations: 1,
  thresholds: { checks: ['rate==1'] },
};

export default function () {
  const res = http.post(
    `${BASE}/upload`,
    { file: http.file(pdf, 'handbook.pdf', 'application/pdf') },
    { timeout: '120s' },
  );
  check(res, {
    'upload is 201': (r) => r.status === 201,
    'chunks were indexed': (r) => r.status === 201 && r.json('chunks_indexed') > 0,
  });
}
