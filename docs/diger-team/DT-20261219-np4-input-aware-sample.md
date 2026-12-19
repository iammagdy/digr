# DT-20261219-np4-input-aware-sample — input-aware contact-sample ranking (NP-4, D-0656 / D-0657)

Tier A gateway, Lead Architect. Base origin/main bb6f1e7a. Merges BEFORE #901 (rev 10). No price, pin, catalog, ledger or settlement change.

## Problem
During planning the gateway lets the model sample one e-mail finder and one phone finder, "the cheapest ranked finder first" (step 4c, `contactSampling.ts`). `cheapestFinder` ranked every allowed finder of the kind with the general source ranking (`rankEndpoints`), whatever the call carried:
- **input-blind:** at rev 10 it named the article-page e-mail finder (one untyped `url` input) as "first" for a call that only had a LinkedIn profile. The scripted blitz sample was refused, the person-list e-mail stage had no measured call, and the plan was rejected ("no measured call with rows").
- **wrong order:** the general ranking prices a lookup as a 5-row list, so even among profile finders it put a 0.011 USD finder before blitz (0.001 a record). The finder step that the approved job runs (`finderSourcesOf`: one-call price / measured hit rate) puts blitz first.

Production had 0 e-mail finder calls in 14 days (CTO, D-0657), so measured stats cannot fix the order. The D-0656 test fixtures in #901 only hid the gap.

## Fix
- `contactFinders.ts`:
  - `personFactsOfCall(params)` returns the person facts a call carries, read from its filled parameter NAMES by the finder step's own `INPUT_KINDS` reader. A call carries person facts only when at least one of linkedin/profile, name, first, last or e-mail is filled.
  - `finderTakesFacts(finder, facts)`: every input the finder requires has a kind among the facts, and it takes at least one person fact.
  - `allRankedHelpers` is the unsliced `rankedHelpers`. `rankedHelpers` returns exactly what it returned before.
- `gateway.ts cheapestFinder`, for a call with person facts:
  - The candidates are the finders that take those facts, plus the called finder itself.
  - They are ordered by the finder step's key, and the first one whose one call fits the quarter cap is named (same cap test as before).
  - When no other finder takes the facts, the called finder is the only candidate. It is allowed when it fits the cap, never newly refused.
- A call with no person fact (an article page, a stored id, a phone number) keeps the old rule unchanged.
- The order of refusals is unchanged: kind_sampled → too_dear → over_cap → cheapest_first. The quarter cap, one sample per kind, F4 holds and the access policy are untouched.

## Tests — `tests/np4-contact-sample-inputs.test.ts` (real catalog, no network)
- U1: facts of a call (profile; name + domain; an article url, a domain alone, `_` keys and empty values carry none).
- U2: the taker rule, plus a catalog sweep showing that a profile taker never requires an untyped input.
- U3: `rankedHelpers` equals `allRankedHelpers` sliced (offsets 0 and 3, both kinds).
- G1: exact `cheapestId` through the refusal message:
  - profile e-mail call → blitz e-mail;
  - name + company call → tomba name finder;
  - profile phone call → blitz phone.
  - Each named finder is then made, with exactly one call.
- G2: the article-page call keeps today's verdict and today's named finder.
- G3: a sweep of every finder called with no person fact (today's verdict and named finder), plus "facts present, only the called finder takes them → allowed, one call".
- G4: too_dear and kind_sampled still come before the order.
- Mutants (scratch, both bases), each red: M1 takers = whole group; M2 order by the general ranking; M3 no person-fact rule; M4 old rule removed.

## Must-pass (O-NP4)
1. With #901 applied and the D-0656 fixtures removed, `agent-replay-phase1` and `customer-exclusion-phase53` pass (see GATES in the handoff).
2. Article-page call: today's rule (G2).
3. No fitting finder: today's behaviour, no new refusal, no extra call (G3).
4. Cap / one-per-kind / access policy: existing suites are green with no re-pin (G4 plus `contact-sample-cap`, `dt-0119-11-gate2-contact`, `contact-finder-step`, `dt-20261126-planning-budget-llm`).

## Known limits (next non-money PR: a typed `input.role` in the catalog overlay)
- Untyped inputs (`url`, `id`, nested `data`/`lead` objects) have no meaning in catalog metadata. A call that has only those keeps the old rule, and a finder that requires one is never named for a call with person facts.
- HoCR P2-3: the takers are not filtered by the finder step's async/ceiling rules. For a name + company call the sample can measure a finder the job reaches only as an alternate (for example the tomba name finder, while the step's first chain is blitz, anyapi, dropleads). This affects plan quality only, not money.
- HoCR P2-4: `profile_url`/`profileUrl` count as the linkedin kind (the existing finder-step reading, used by 7 finders). It is not changed here.
