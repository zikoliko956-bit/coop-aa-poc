# DRAFT — Obyte COOP stale-vote emissions

**Status:** Not submitted. A local PoC run passed 29 tests, including the stale-vote withdrawal/claim scenario. A local instrumented run completed successfully with 29 passing tests. It quantified the stale-vote reward in the test fixture; no mainnet USD valuation or bounty eligibility has been established.  
**Target:** Obyte Autonomous Agent for Obyte Coop  
**Reviewed source revision:** `d7d5e57f0c6932f8a0d644c23a81bf43ee29e22a`

## Summary

A possible stale-voting-power accounting issue may exist when an account's vote records expire but remain in state until explicit lazy cleanup. The hypothesis is that a user who fully withdraws can retain stale vote counters and may continue receiving vote-based emissions.

**Primary reproduced finding:** a fully withdrawn account can retain expired vote weight and subsequently accrue and claim vote-based emissions while its principal balance is zero. This is a concrete post-withdrawal reward-accounting failure reproduced against the pinned AA source, not merely a static-code suspicion. It demonstrates stale-vote reward accrual, not theft of principal or an unauthorized transfer from a victim.

## Affected asset

Obyte COOP Autonomous Agent, specifically vote accounting and emission distribution in `coop.oscript`.

## Root-cause hypothesis

The reviewed code sets a 90-day vote lifetime. Expired vote records are removed only when the `delete_expired_votes` cleanup path is invoked. The withdrawal path reduces the user's balances and global vote-balance accounting but does not appear to directly clear the user's vote count or all vote records.

The reward update logic uses the user's vote count for vote-based emission calculations. This combination may leave stale voting weight after withdrawal. In the local fixture, expired votes remain in the denominator after full withdrawal, and the vote-only emission component continues to credit the withdrawn account until cleanup.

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

The behavior is reproduced locally at the pinned upstream revision. The test asserts that stale vote-based locked and liquid rewards accrue after withdrawal and that the liquid component can be claimed. The successful local run measured 320,722.4066 stale votes out of 1,178,579.6918 total votes (27.2126%). Over the 30-day post-withdrawal interval, the withdrawn account accrued 1,089,794,659.67 base units of locked rewards and 108,979,465.97 base units of liquid rewards. With the test asset's 1e9 base units per COOP, this is 1.089794660 COOP locked plus 0.108979466 COOP liquid, or 1.198774126 COOP total. The liquid portion was claimed in an actual AA test transaction; the test also verifies the locked balance and a subsequent withdrawal after unlock. The fixture's governance vote share at this point is 30%. The 30-day vote-based pool is therefore approximately 4.004740011 COOP locked plus 0.400474001 COOP liquid. Active voters receive approximately 2.914945352 COOP locked plus 0.291494535 COOP liquid while the stale votes remain. If the expired votes are removed at the start of the interval, active voters would receive the full vote-based pool; the aggregate shortfall is 1.089794660 COOP locked plus 0.108979466 COOP liquid (1.198774126 COOP total). This is a counterfactual calculation using the contract's fixed emission pool and vote denominator, not a separate victim-by-victim transfer or live-mainnet/USD valuation.

## Impact

Potential reward misallocation / dilution of emissions available to other participants.

**Measured local impact:** 1.198774126 COOP of vote-based emissions was allocated to an account whose principal balance was zero and whose vote record was older than 90 days. The local test shows an equal aggregate reduction in the vote-based emissions available to active voters under the counterfactual where stale votes are removed before the interval.

**Important limitation:** This is reward dilution / stale-yield allocation, not demonstrated theft of principal. No mainnet pool balance, token market value, or USD 1,000 direct-loss threshold has been established. The Immunefi scope excludes direct theft of user funds when the impact is only unclaimed yield, and lists only specified impacts as in-scope; this may still be rejected as reward-allocation/economic impact.

**Cleanup limitation:** The `delete_expired_votes` loop runs before the normal vote-path balance and unlock checks, and a different eligible user can supply expired `(from,to)` pairs when making a valid vote. The existing local suite already exercises Bob deleting an expired Alice-to-Bob vote. Thus stale records are lazily removable by another active voter; the finding is a race/window before cleanup, not an irrevocable lock or an access-control bypass. This materially weakens severity and scope eligibility.

## PoC status

**LOCAL BEHAVIOR REPRODUCED — BOUNTY ELIGIBILITY AND FINANCIAL IMPACT NOT ESTABLISHED.**

The first GitHub Actions run failed before tests started because the harness repository did not contain the upstream project's `package.json`; that checkout issue was corrected. A successful instrumented run (`46911618174`) completed with 29 passing tests and verified the post-withdrawal claim and subsequent withdrawal assertions. Two later reruns failed during local-network startup with `all potential parents underpay the tps fee` before the test suite began, so those failures do not falsify the PoC. The workflow was updated to retry transient local-network startup failures up to three times. Retry-enabled run `46913981131` completed successfully with 29 passing tests and no failures. Its logs explicitly report `active_shortfall_locked` of 1,089,794,659.6745265 base units and `active_shortfall_liquid` of 108,979,465.96745259 base units, matching the stale allocation calculation within floating-point tolerance. This is stronger local reproduction evidence, but it does not establish a live-mainnet loss or in-scope bounty impact.

## Follow-up investigation

A separate local test for possible retroactive referral-balance weighting has been added to the PoC harness in commit `8d03c773512fa522302238ee9000f265231a3809`. Its CI run `46915306985` is pending; this is a separate hypothesis and is not included in the reproduced stale-vote finding until its assertions pass.

## References

- Upstream repository: https://github.com/byteball/coop-aa
- Reviewed source commit: https://github.com/byteball/coop-aa/commit/d7d5e57f0c6932f8a0d644c23a81bf43ee29e22a
- Test workflow: https://github.com/zikoliko956-bit/coop-aa-poc/blob/poc/stale-vote-reward/.github/workflows/coop-tests.yml
- Instrumented test source: https://github.com/zikoliko956-bit/coop-aa-poc/blob/poc/stale-vote-reward/test/coop.test.oscript.js
- Successful instrumented run: https://github.com/zikoliko956-bit/coop-aa-poc/actions/runs/46911618174
- PoC patch: https://github.com/zikoliko956-bit/coop-aa-poc/blob/main/coop-stale-votes-poc%281%29.patch
