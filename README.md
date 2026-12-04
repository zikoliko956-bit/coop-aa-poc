# COOP AA stale-vote PoC

This repository contains a local-only regression test patch for `byteball/coop-aa`.

## What the test checks

The patch extends the existing `Carol withdraws` scenario. It asks whether a user whose COOP balance has been fully withdrawn can later accrue and claim liquid/locked emissions solely because an expired vote remains in `state.total_votes` and `user.votes`.

The test also checks that:
- the vote record is older than the configured 90-day lifetime;
- the user has zero balance immediately after withdrawal;
- a later claim produces an actual payment;
- the post-claim locked balance is positive and can be withdrawn after the original unlock date.

## Run

The GitHub Actions workflow clones the public upstream repository into an ephemeral runner, applies the patch, installs its dependencies, and runs only the added test. It does not modify the upstream repository or contact a live Obyte network.

You can also run it locally:

```bash
git clone https://github.com/byteball/coop-aa.git
cd coop-aa
git apply ../coop-aa-poc/coop-stale-votes-poc\(1\).patch
npm install
npm test -- --grep "Carol withdraws, then claims emissions from an expired stale vote"
```

## Evidence status

The patch is a candidate reproduction, not yet a confirmed vulnerability. A passing test would demonstrate the reward path in the local AA testkit. It would not by itself establish the program's intended economics, severity, or bounty eligibility. Preserve the complete test output and compare against a control run where the expired vote is removed before emission accounting.
