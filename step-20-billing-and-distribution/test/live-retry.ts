// Retries for the LIVE test files (step 10), the ones that reach the Neon dev
// branches over the internet: each describe in them is given { retry: LIVE_RETRY }.
//
// Why: locally there is no Hyperdrive, so every request opens its own
// connection straight to Neon, and a branch that scaled to zero (or a dropped
// connection) can make one attempt time out or answer 503, with nothing wrong
// in our code. Steps 08 to 10 lost hours to rerunning whole suites for that.
//
// Why it is safe: a retry runs the WHOLE test again from the start. A leak, a
// wrong answer or a missing check fails on every attempt, so it still fails
// the run; only a one-off network drop passes on a later attempt. And every
// failed attempt is logged (test/apply-migrations.ts), so a test that needed a
// retry is visible in the output, never hidden.
export const LIVE_RETRY = 2;
