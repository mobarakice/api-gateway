// Open-model load (constant arrival rate) for the TLS and HTTP/2 scenarios (wrk2 has no HTTP/2).
// k6 does not correct for coordinated omission: when it runs out of VUs it drops iterations instead, so
// dropped_iterations > 0 marks the point invalid (analyze.py). Env: TARGET, RATE, DURATION, VUS, EXPECT_PROTO.
import http from 'k6/http';
import { check } from 'k6';

const vus = parseInt(__ENV.VUS || '256', 10);

export const options = {
  insecureSkipTLSVerify: true, // throwaway self-signed bench certificate (performance/prepare.sh)
  discardResponseBodies: true,
  summaryTrendStats: ['p(50)', 'p(75)', 'p(90)', 'p(99)', 'p(99.9)', 'p(99.99)', 'max'],
  scenarios: {
    load: {
      executor: 'constant-arrival-rate',
      rate: parseInt(__ENV.RATE, 10),
      timeUnit: '1s',
      duration: __ENV.DURATION,
      preAllocatedVUs: vus,
      maxVUs: vus * 4,
    },
  },
};

export default function () {
  const res = http.get(__ENV.TARGET, { timeout: '10s' });
  check(res, {
    ok: (r) => r.status === 200,
    proto: (r) => !__ENV.EXPECT_PROTO || r.proto === __ENV.EXPECT_PROTO,
  });
}
