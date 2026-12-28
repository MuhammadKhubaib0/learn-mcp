#!/usr/bin/env bash
# Checks the boundaries in ARCHITECTURE.md (rules 1 to 10). Run from anywhere:
#   bash scripts/check-architecture.sh      (or: npm run check:architecture)
# It prints one line per check and exits 1 if any check fails.
#
# It FAILS rather than passes when it can't look: a missing folder or file, a
# folder with no source files, or a search that errors out (grep exit 2) is a
# failure, never a silent pass.
#
# What it can NOT catch (each rule in ARCHITECTURE.md says more):
# - It searches text, line by line. Comment lines (// and *) and the generated
#   src/widgets.generated.ts are skipped; widgets/dist is built output.
# - It can't follow values: where a company ID, a Durable Object name's
#   arguments or a KV key really came from (rules 1, 2, 8).
# - Background code calling inTenantTransaction is trusted to re-check the
#   person (reloadTenant); the authority-at-run-time tests prove that, not this.
# - Rule 5: a module-level const object or array that is changed later.
# - Rule 6: it compares counts; tool-contract.test.ts test 7 checks each tool.
# - Rule 7: markup built other ways (srcdoc, javascript: links) or in libraries.
# - Rule 10 is checked by tests (tool-contract test 8, tenant.test.ts, the
#   cross-tenant suite); this script only checks that test 8 still exists.
set -uo pipefail

cd "$(dirname "$0")/.." || { echo "FAIL  can't enter the step folder"; exit 1; }

failures=0
pass() { printf 'ok    %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; failures=$((failures + 1)); }

# --- The folders and files this script reads must exist and hold source. ----
for dir in src widgets test; do
  [ -d "$dir" ] || { fail "folder $dir/ is missing"; }
done
[ -f test/tool-contract.test.ts ] || fail "test/tool-contract.test.ts is missing"
[ -f src/db.ts ] || fail "src/db.ts is missing"
if [ "$failures" -gt 0 ]; then echo; echo "$failures check(s) failed: can't check a step with missing folders."; exit 1; fi
src_count=$(find src -name '*.ts' -not -name 'widgets.generated.ts' | wc -l)
widget_count=$(find widgets -path widgets/dist -prune -o \( -name '*.ts' -o -name '*.tsx' -o -name '*.html' \) -print | wc -l)
[ "$src_count" -gt 0 ] || fail "src/ has no .ts files"
[ "$widget_count" -gt 0 ] || fail "widgets/ has no source files"

# hits PATTERN WHERE...: matching code lines as "file:line:text", comment lines
# skipped. A grep error (exit 2: bad pattern, unreadable file) stops the script.
hits() {
  local pattern=$1; shift
  local out status
  out=$(grep -rnE --include='*.ts' --include='*.tsx' --include='*.html' --exclude='widgets.generated.ts' --exclude-dir=dist -- "$pattern" "$@")
  status=$?
  if [ "$status" -gt 1 ]; then echo "FAIL  search for /$pattern/ errored (grep exit $status)"; exit 1; fi
  printf '%s\n' "$out" | grep -vE '^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)' | grep -v '^$' || true
}
# outside FILE...: drop hits in the named files (paths as grep prints them).
outside() {
  local allowed=" $* "
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    case "$allowed" in *" ${line%%:*} "*) ;; *) printf '%s\n' "$line" ;; esac
  done
}
# expect_none NAME HITS: pass if HITS is empty, else fail and show them.
expect_none() {
  if [ -z "$2" ]; then pass "$1"; else fail "$1"; printf '%s\n' "$2" | sed 's/^/        /'; fi
}

# --- Rule 1: one door to the database ----------------------------------------
expect_none "rule 1: only src/db.ts imports the database driver (pg)" \
  "$(hits "from ['\"]pg['\"]|require\\(['\"]pg['\"]\\)" src | outside src/db.ts)"
expect_none "rule 1: only src/db.ts sets the tenant (app.tenant_id)" \
  "$(hits 'app\.tenant_id' src | outside src/db.ts)"
expect_none "rule 1: inTenantTransaction( only in db, router, audit, event-delivery, imports-consumer, report-workflow, billing" \
  "$(hits 'inTenantTransaction\(' src | grep -v 'export async function inTenantTransaction' \
     | outside src/db.ts src/router.ts src/audit.ts src/event-delivery.ts src/imports-consumer.ts src/report-workflow.ts src/billing.ts)"
expect_none "rule 1: the read with no company set, companyForCheckoutSession(, only in billing.ts" \
  "$(hits 'companyForCheckoutSession\(' src | grep -v 'export async function companyForCheckoutSession' | outside src/billing.ts)"

# --- Rule 2: Durable Object names from the verified company -------------------
expect_none "rule 2: getByName( only in user-state.ts, company-events.ts and company-usage.ts" \
  "$(hits 'getByName\(' src | outside src/user-state.ts src/company-events.ts src/company-usage.ts)"
expect_none "rule 2: every getByName( names its object with tenantObjectName(" \
  "$(hits 'getByName\(' src | grep -v 'tenantObjectName(')"
expect_none "rule 2: no idFromName( or newUniqueId(" \
  "$(hits 'idFromName\(|newUniqueId\(' src)"

# --- Rule 3: only the router chooses the database -----------------------------
# A read is env.HYPERDRIVE... or the binding's name as a string (for a lookup
# by name); the word in an error message or a comment isn't a read.
quote="[\"'\`]"
expect_none "rule 3: only src/router.ts reads HYPERDRIVE / HYPERDRIVE_ENTERPRISE" \
  "$(hits "env\\.HYPERDRIVE|${quote}HYPERDRIVE" src | outside src/router.ts)"

# --- Rule 4: only tenant.ts reads who the request is for -----------------------
expect_none "rule 4: only src/tenant.ts reads .authInfo" \
  "$(hits '\.authInfo' src | outside src/tenant.ts)"

# --- Rule 5: no company data in a Worker's memory -----------------------------
expect_none "rule 5: module-level let/var only in confirm.ts and events.ts" \
  "$(hits '^(export )?(let|var) ' src | outside src/confirm.ts src/events.ts)"
expect_none "rule 5: no module-level new Map / new WeakMap" \
  "$(hits '^(export )?const [A-Za-z_$][A-Za-z0-9_$]*(: [^=]+)? = new (Weak)?Map\b' src)"

# --- Rule 6: every tool goes through withTenant --------------------------------
expect_none "rule 6: tools are registered only in src/server.ts" \
  "$(hits '(registerTool|registerAppTool)\(' src | outside src/server.ts)"
registrations=$(hits '(registerTool|registerAppTool)\(' src/server.ts | wc -l)
wraps=$(hits 'withTenant\("' src/server.ts | wc -l)
if [ "$registrations" -gt 0 ] && [ "$registrations" -eq "$wraps" ]; then
  pass "rule 6: $registrations tool registrations, $wraps withTenant(\"...\") wraps in src/server.ts"
else
  fail "rule 6: $registrations tool registrations but $wraps withTenant(\"...\") wraps in src/server.ts"
fi
if grep -qE '^[[:space:]]+it\("7\. every registered tool.s handler is a withTenant wrapper' test/tool-contract.test.ts; then
  pass "rule 6: tool-contract.test.ts test 7 (each handler is withTenant(<its own name>)) exists"
else
  fail "rule 6: tool-contract.test.ts test 7 is missing"
fi

# --- Rule 7: widgets never turn data into code or markup ----------------------
expect_none "rule 7: no innerHTML, outerHTML, insertAdjacentHTML, document.write, dangerouslySetInnerHTML, eval( or new Function( in widgets/" \
  "$(hits 'innerHTML|outerHTML|insertAdjacentHTML|document\.write|dangerouslySetInnerHTML|\beval\(|new Function\(' widgets)"

# --- Rule 8: only settings.ts touches Workers KV -------------------------------
expect_none "rule 8: only src/settings.ts uses the SETTINGS KV binding" \
  "$(hits '\bSETTINGS\b' src | outside src/settings.ts)"
expect_none "rule 8: each KV call's key is settingsKey(...), tenantKey(...) or key" \
  "$(hits 'SETTINGS\.(get|put|delete|list)\(' src/settings.ts | grep -vE 'SETTINGS\.(get|put|delete)\((settingsKey\(|tenantKey\(|key[,)])')"
expect_none "rule 8: every key = in src/settings.ts comes from settingsKey( or tenantKey(" \
  "$(hits '\bkey[[:space:]]*=[^=>]' src/settings.ts | grep -vE 'key[[:space:]]*=[[:space:]]*(settingsKey|tenantKey)\(')"

# --- Rule 9: who may read a secret ---------------------------------------------
expect_none "rule 9: BETTER_AUTH_SECRET is read only in src/auth.ts" \
  "$(hits 'BETTER_AUTH_SECRET' src | outside src/auth.ts)"
expect_none "rule 9: REQUEST_STATE_SECRET is read only in src/confirm.ts" \
  "$(hits 'REQUEST_STATE_SECRET' src | outside src/confirm.ts)"
expect_none "rule 9: the two Stripe secrets are read only in src/stripe.ts" \
  "$(hits 'STRIPE_(SECRET_KEY|WEBHOOK_SECRET)' src | outside src/stripe.ts)"
# env[...] and a cast first, (env as ...)[...], are both computed reads. Two
# exact lines are allowed (ARCHITECTURE.md rule 9 says why each is safe).
expect_none "rule 9: env is read by a computed name only at the two named lines (index.ts env[binding], router.ts catalog lookup)" \
  "$(hits '\benv\[|\(env as [^)]*\)\[' src \
     | grep -vE '^src/index\.ts:[0-9]+:.*await env\[binding\]\.limit\(' \
     | grep -v '^src/router\.ts:[0-9]*:[[:space:]]*const binding = (env as unknown as Record<string, unknown>)\[route\.database\];$' )"
expect_none "rule 9: env is never copied, spread or looped over" \
  "$(hits 'JSON\.stringify\(env\b|\.\.\.env\b|Object\.(keys|entries|values)\(env\b' src)"

# --- Rule 10: no tool input names a company or a user (checked by tests) --------
if grep -qE '^[[:space:]]+it\("8\. no tool.s input names a company, tenant or user' test/tool-contract.test.ts; then
  pass "rule 10: tool-contract.test.ts test 8 (no input field names a company or user; strict schemas) exists"
else
  fail "rule 10: tool-contract.test.ts test 8 is missing"
fi

echo
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed. See ARCHITECTURE.md for each rule and how to change one."
  exit 1
fi
echo "All architecture checks passed ($src_count source files in src/, $widget_count in widgets/)."
