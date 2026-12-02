# DRAFT — Obyte COOP stale-vote emissions

**Status:** Not submitted. The proof of concept has not passed execution.  
**Target:** Obyte Autonomous Agent for Obyte Coop  
**Reviewed source revision:** `d7d5e57f0c6932f8a0d644c23a81bf43ee29e22a`

## Summary

A possible stale-voting-power accounting issue may exist when an account's vote records expire but remain in state until explicit lazy cleanup. The hypothesis is that a user who fully withdraws can retain stale vote counters and may continue receiving vote-based emissions.

This is a hypothesis requiring a successful local reproduction. No unauthorized reward extraction or loss has been demonstrated.

## Affected asset

Obyte COOP Autonomous Agent, specifically vote accounting and emission distribution in `coop.oscript`.

## Root-cause hypothesis

The reviewed code sets a 90-day vote lifetime. Expired vote records are removed only when the `delete_expired_votes` cleanup path is invoked. The withdrawal path reduces the user's balances and global vote-balance accounting but does not appear to directly clear the user's vote count or all vote records.

The reward update logic uses the user's vote count for vote-based emission calculations. This combination may leave stale voting weight after withdrawal. The practical effect is not yet established.

## Preconditions to verify

1. An account has a nonzero balance and casts votes.
2. The vote records become older than 90 days.
3. Expired-vote cleanup has not removed those records.
4. The account fully withdraws its eligible balance.
5. The account remains eligible to trigger reward updates or claims.
6. A local test demonstrates additional emissions attributable solely to stale voting weight.

## Steps to reproduce

1. Start from the exact reviewed upstream revision above.
2. Run the existing COOP test suite.
3. Apply the proposed test patch in `coop-stale-votes-poc(1).patch`.
4. Run the full test suite and inspect the Carol withdrawal/claim scenario.
5. Compare user and global accounting before and after the withdrawal and subsequent emission interval.
6. Quantify any reward credited to the withdrawn account and any corresponding shortfall to other users.

## Expected versus hypothesized actual behavior

**Expected:** After a full withdrawal, expired vote weight should not continue to accrue emissions to the withdrawn account.

**Hypothesized actual:** Stale vote counters may remain and continue to participate in vote-based emission calculations until cleanup occurs.

This expected/actual difference is not yet confirmed by an executed PoC.

## Impact

Potential reward misallocation / dilution of emissions available to other participants.

**Direct financial loss:** Not quantified. The program's stated minimum direct-loss threshold of USD 1,000 has not been demonstrated. No claim of theft, permanent fund loss, or qualifying severity is made at this stage.

## PoC status

**UNVERIFIED — DO NOT TREAT AS A CONFIRMED VULNERABILITY.**

The first GitHub Actions run failed before tests started because the harness repository did not contain the upstream project's `package.json`. The workflow has since been corrected to check out the upstream repository at the pinned revision and apply the PoC patch before running tests. A successful follow-up run and patch-application result are still required.

## References

- Upstream repository: https://github.com/byteball/coop-aa
- Reviewed source commit: https://github.com/byteball/coop-aa/commit/d7d5e57f0c6932f8a0d644c23a81bf43ee29e22a
- Test workflow: https://github.com/zikoliko956-bit/coop-aa-poc/blob/poc/stale-vote-reward/.github/workflows/coop-tests.yml
- PoC patch: https://github.com/zikoliko956-bit/coop-aa-poc/blob/main/coop-stale-votes-poc%281%29.patch
