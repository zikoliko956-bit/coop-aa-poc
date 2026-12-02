# DRAFT — Obyte COOP retroactive referral-balance emissions

**Status:** Local PoC reproduced in the harness; not submitted. Bounty eligibility and live-network financial impact are not established.  
**Target:** Obyte Autonomous Agent for Obyte Coop  
**Reviewed source revision:** `d7d5e57f0c6932f8a0d644c23a81bf43ee29e22a`

## Summary

The first-deposit referral-reward path increases the referrer's `balance` and `total_balance`, and increases `state.total_locked` and `state.total_votes_bal`, but does not call `$update_user($referrer)` before changing the referrer's balance. The referrer's reward-index checkpoints therefore remain at their earlier values.

On a later claim, `$update_user($user)` applies the referrer's increased `total_balance` to the entire uncheckpointed vote-balance emission-index delta. That delta includes the period before the referral bonus was credited. This over-credits the referrer for the pre-bonus interval.

## Root cause

At the start of each COOP AA trigger, `$update_emissions()` advances the global emission indices. The deposit path calls `$update_user($user)` for the depositor, but the fixed-referral-reward block directly increments the referrer's:

- `balance`
- `total_balance`
- `referral_rewards`
- `referred_users`

It also increments global `total_locked` and `total_votes_bal`. It does not checkpoint the referrer's `last_locked_emissions_per_vb` or `last_liquid_emissions_per_vb`.

When the referrer later claims, the normal update formula multiplies the full index delta since the previous checkpoint by the *new* balance. The balance increase is consequently applied retroactively to emissions accrued before the referral deposit.

## Local reproduction

The test was added to `test/coop.test.oscript.js` in commit `0d5857de082c04b7406c25f9f4a3baffa5b567ee`. The stricter follow-up assertion on incremental locked accrual was added in commit `85e2d8ee0bf5a5e50e925b9d52da9850c75e71da`. GitHub Actions run `46916223905` completed successfully on attempt 2 with **30 passing tests and 0 failures**. Attempt 1 hit a transient local-network/TPS-fee startup failure before the suite ran; attempt 2 completed the full suite.

The local fixture recorded:

- Referrer's balance before referral reward: 39,438,251,619.19 base units.
- Referrer's balance after referral reward: 40,261,851,564.66 base units.
- Referral balance increase: 117,625,016 base units (0.117625016 COOP).
- Votes held by referrer: 131,213.0301.
- Vote-based share: 50%.
- Baseline liquid reward for the interval, calculated using the pre-bonus balance: 98,243,692.10 base units.
- Liquid reward calculated using the increased balance: 98,444,017.83 base units.
- Retroactive excess liquid reward: 200,325.74 base units (0.00020032574 COOP).
- Actual liquid payment asserted in the AA claim transaction: 98,444,017 base units.

The test compares the actual AA external payment against the pre-bonus baseline and confirms the claim is greater.

A separate local-only multi-referral test was added in `test/referral-compounding.test.oscript.js` to measure two 30-day-separated referral bonuses before the referrer claims. The test snapshots the emission indices and the referrer's balance before each bonus, then compares the actual claim with a piecewise pre-bonus baseline. GitHub Actions run `46940090937` is still in progress; this amplification test is not yet confirmed and no metrics from it are claimed here. The successful run `46916223905` logs an actual incremental locked-accrual value of 984,440,178.3453231 base units against a pre-bonus baseline of 982,436,920.9603778 base units, yielding 2,003,257.3849452566 base units (0.002003257385 COOP) of retroactive locked excess. The test asserts the incremental delta separately from cumulative `locked_rewards`; this assertion passed.

## Impact and limitations

The demonstrated effect is over-allocation of emissions to a referrer, not unauthorized withdrawal of another user's principal. The local test fixture is not a live-mainnet balance or USD valuation. The observed one-referral liquid excess is small; amplification through multiple referred accounts and its effect on the aggregate emissions budget have not yet been measured.

The finding may be classified as reward-accounting / economic impact and could be excluded by the program's scope. It must not be presented as direct theft of user funds without additional evidence that an in-scope user-fund loss occurs.

## Reproduction

1. Check out the pinned upstream revision.
2. Run the COOP test suite with the harness test file.
3. Observe the first-deposit referral reward credited to the referrer.
4. Trigger the referrer's claim.
5. Compare the actual liquid external payment with the counterfactual calculation using the referrer's pre-bonus balance for the pre-deposit emission-index delta.

## References

- Upstream source: https://github.com/byteball/coop-aa/blob/d7d5e57f0c6932f8a0d644c23a81bf43ee29e22a/coop.oscript
- PoC test: https://github.com/zikoliko956-bit/coop-aa-poc/blob/poc/stale-vote-reward/test/coop.test.oscript.js
- Successful local test run with precise incremental locked-accrual assertion (30 passing, 0 failures): https://github.com/zikoliko956-bit/coop-aa-poc/actions/runs/46916223905
- Follow-up precise locked-accrual assertion commit: https://github.com/zikoliko956-bit/coop-aa-poc/commit/85e2d8ee0bf5a5e50e925b9d52da9850c75e71da
