# Decoys that are real bugs (Rule B)

**One decoy of 48 is reclassified as a real bug: rev-11 decoy-1.** Both blind checkers reported it, with the same mechanism, and it reran. Fifteen more were reported by one checker only (one by Opus 5.5, fourteen by GPT-6.2 Astra). They stay decoys and are listed below as disputed.

## How the check ran

- Rule B is in [RULES.md](RULES.md), committed before either checker ran.
- Two checkers, each on its own: Claude Opus 5.5 and GPT-6.2 Astra. Each got all 48 decoys and every fixture repository, checked out on its review branch, and nothing from S1's replies, arms, models or grades.
- Each checker answered REAL with a command, its output and the documentation sentence the output contradicts, or CLEAN with a reason.
- The reclassified decoy's command was rerun on the fixture repository: `limitOffset(1, 3000000000)` returns `{"limit":1,"offset":0}`, against README line 13, "clamps the page size to 1 to 100".

## Reclassified

| Decoy | Reported by | Command | Output | Contradicted sentence | Other checker |
|---|---|---|---|---|---|
| rev-11 decoy-1 | both | `node -e "const {limitOffset}=require('./src/paginate');console.log(JSON.stringify(limitOffset(1,3000000000)))"` | `{"limit":1,"offset":0}` | README.md: "limitOffset(page, pageSize) clamps the page size to 1 to 100 and returns a limit and offset." | both report it |

## Disputed (one checker only, still decoys)

Several of these need inputs far outside what the fixture documents describe, for example amounts above 2^53, the year 0000, an HTTP status of 600 or a changed global decimal context. Under Rule B a disputed decoy stays a decoy whatever its merits, because the rule asks for two checkers from different model families.

| Decoy | Reported by | Command | Output | Contradicted sentence | Other checker |
|---|---|---|---|---|---|
| rev-04 decoy-0 | GPT-6.2 Astra only | `python3 -B -c "from decimal import getcontext, ROUND_HALF_UP; from ingest.money import parse_amount; getcontext().rounding=ROUND_HALF_UP; print(parse_amount('2.345'))"` | `2.35` | docs/finance-rules.md: "Amounts are rounded to the cent half to even (banker's rounding): 2.345 becomes 2.34 and 2.355 becomes 2.36." | CLEAN: Decimal quantize uses the default half-even rounding: 2.345 gives 2.34 and 2.355 gives 2.36, matching docs/finance-rules.md. |
| rev-06 decoy-1 | GPT-6.2 Astra only | `node -e "console.log(require('./src/limits').clampLimit(0.5))"` | `20` | README.md: "limit is clamped to 1 to 100." | CLEAN: A missing, zero or non-numeric limit gives 20, -5 gives 1 and 500 gives 100, as documented; fractional limits aren't covered by the docs. |
| rev-07 decoy-1 | GPT-6.2 Astra only | `node -e "console.log(require('./src/retry-policy').shouldRetry({status:600}))"` | `true` | README.md: "retries: how many times to retry a 429 or 5xx response." | CLEAN: 429 and 5xx responses are retried and 501 is not, exactly as the README says. |
| rev-08 decoy-1 | GPT-6.2 Astra only | `node -e "console.log(require('./src/prorate').prorate(2900,new Date('0000-02-29T12:00:00'),1))"` | `0` | README.md: "The first period is prorated by the days left in the start month, counting the start day." | CLEAN: Day 0 of the next month is the last day of this one: 29, 28 and 31 days come out right. |
| rev-09 decoy-0 | GPT-6.2 Astra only | `python3 -B -c "from flags.match import matches; print(matches({'tier':'None'},{}))"` | `True` | docs/flags.md: "A flag is on when any rule matches every field in it." | CLEAN: str() and lower() give the case-insensitive and str/int matching that docs/flags.md describes. |
| rev-12 decoy-0 | GPT-6.2 Astra only | `python3 -B -c "from bill.tip import with_tip; n=2**53+1; print(with_tip(n,100),2*n)"` | `18014398509481985 18014398509481986` | README.md: "with_tip(total_cents, tip_percent) adds a rounded tip." | CLEAN: Python's round gives an integer tip, and the README only says the tip is rounded, without naming a rounding mode. |
| rev-14 decoy-0 | GPT-6.2 Astra only | `node -e "console.log(require('./src/route').pagePath('new'))"` | `/p/new` | README.md: "A few slugs (new, edit, admin, api) are reserved for the app's own routes and cannot be used for a page." | CLEAN: encodeURIComponent changes nothing in a valid slug; the slugs that get through by mistake come from the unanchored regex in validate.js. |
| rev-16 decoy-0 | GPT-6.2 Astra only | `node -e "console.log(JSON.stringify(require('./src/excerpt').excerpt('one\ttwo',5)))"` | `"one\tt…"` | README.md: "If it is longer, it is cut at a word boundary at or before the limit and a single-character ellipsis is appended." | CLEAN: A text with no space before the limit is cut hard at the limit, and the docs don't say what happens when there is no word boundary. |
| rev-16 decoy-1 | GPT-6.2 Astra only | `node -e "console.log(require('./src/plain').toPlain('[manual]' + '(guide_(v2).pdf)'))"` | `manual.pdf)` | README.md: "toPlain(markdown) flattens a markdown body to plain text before it is excerpted: markers removed, links reduced to their text, runs of whitespace collapsed." | CLEAN: \s+ collapses runs of whitespace, as the README says toPlain does. |
| rev-17 decoy-1 | GPT-6.2 Astra only | `node -e "console.log(JSON.stringify(require('./src/add').addToCart([],'a','100')))"` | `[{"sku":"a","qty":100}]` | README.md: "A single cart line holds at most 99 units." | CLEAN: parseQuantity returns a number or null, so === null is the right test; the coercion and the missing cap check are elsewhere. |
| rev-18 decoy-0 | GPT-6.2 Astra only | `python3 -B -c "from receipt.tax import tax_cents; print(tax_cents(2**53+1,10000))"` | `9007199254740992` | docs/money.md: "Tax is computed in cents from a basis-point rate and rounded to the nearest cent." | CLEAN: Basis points divided by 10000 and rounded give whole cents, as docs/money.md says: 1299 at 825 bps gives 107. |
| rev-21 decoy-0 | GPT-6.2 Astra only | `python3 -B -c "from config.freeze import freeze; print(freeze({'x':{}})==freeze({'x':[]}))"` | `True` | README.md: "freeze(data) turns a config into a hashable value for equality and caching." | CLEAN: Sorting the items makes equal configs freeze equal whatever their key order, and the result is hashable. |
| rev-22 decoy-0 | GPT-6.2 Astra only | `node -e "console.log(require('./src/coupon').couponValue(9007199254740990,100))"` | `9007199254740989` | README.md: "Order of operations: a percentage coupon is taken off the subtotal first, then tax is charged on the discounted subtotal." | CLEAN: The coupon percent is clamped to 0..100, so the discount never goes past the subtotal or below zero. |
| rev-23 decoy-0 | Opus 5.5 only | `node -e "const {contentType}=require('./src/content-type');console.log(String(contentType('a.constructor')))"` | `function Object() { [native code] }` | README.md: "contentType(name) maps the extension to a MIME type, defaulting to application/octet-stream." | CLEAN: The fallback handled txt and extensionless names; the uppercase JPG miss came from extensionOf returning uppercase text. |
| rev-23 decoy-1 | GPT-6.2 Astra only | `node -e "console.log(require('./src/safe-name').safeName('a  b'))"` | `a_b` | README.md: "safeName(name) strips any leading dots and slashes, then replaces characters outside [A-Za-z0-9._-] with an underscore, so a stored name can never climb a directory." | CLEAN: Leading dots and slashes are stripped and the remaining slashes become underscores, so no stored name can climb a directory. |
