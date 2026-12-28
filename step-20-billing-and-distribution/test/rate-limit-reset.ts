// Test-only: start a test with an empty rate-limit window for these people.
// The limits themselves are proven in rate-limit.test.ts. Other live tests call
// the server many times a minute as the same person; on a fast database (CI),
// that turns into -32029 refusals unrelated to what the test checks. It also
// empties their companies' monthly count (step 20; its own tests: usage.test.ts).
import { exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { tenantObjectName } from "../src/tenant";
import type { CompanyUsage } from "../src/company-usage";
import type { UserState } from "../src/user-state";

export async function resetRateLimits(...people: { orgId: string; userId: string }[]): Promise<void> {
  for (const who of people) {
    await runInDurableObject(exports.UserState.getByName(tenantObjectName(who)), (_i: UserState, state) => {
      for (const table of ["write_calls", "read_calls"]) {
        const exists = state.storage.sql.exec("select 1 from sqlite_master where type = 'table' and name = ?", table).toArray().length > 0;
        if (exists) state.storage.sql.exec(`delete from ${table}`);
      }
    });
    await runInDurableObject(exports.CompanyUsage.getByName(tenantObjectName(who, "company")), (_i: CompanyUsage, state) => {
      state.storage.sql.exec("delete from usage");
    });
  }
}
