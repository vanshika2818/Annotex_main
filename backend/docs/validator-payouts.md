# Validator rewards and payout operations

## Reward policy

New datasets use an 80% contributor pool and a 20% validator pool by default. An admin may authorize a different contributor percentage while approving a validator-created dataset. The total budget stays unchanged. SOL inputs are converted to integer lamports (at most nine decimal places); the validator percentage is floored and the contributor pool receives the split remainder. The pool for each record is divided among eligible work in stable timestamp and ID order, with one-lamport remainders assigned to the earliest items. Empty pools and unused per-record rounding remain unspent.

For example, a 101-lamport budget splits into 81 contributor lamports and 20 validator lamports. If one record has two eligible accepted labels and three eligible finalized reviews, its label shares are 41 and 40 lamports, and its review shares are 7, 7, and 6 lamports. The total is 101; stable timestamp and ID ordering decides which recipient gets each remainder lamport.

Only accepted annotations by non-owners receive annotation payouts. A finalized accepted or rejected review can receive a validation payout when its reviewer is a validator, the reviewer is not the dataset owner, and the reviewer is not the annotation author. Dataset owners can perform quality-control reviews, but those reviews are marked ineligible. New datasets and historical datasets are kept separate by `rewardPolicyVersion`; historical payout rows are never recalculated or overwritten.

Admin budget authorization records permission to allocate the dataset's stated budget. It does not prove that SOL was deposited, reserved, or available in a treasury.

## Safe Neon migration procedure

The migration has not been applied to Neon. After a reviewed backup and an approval to proceed:

1. Confirm the exact target Neon project and branch, and use its direct migration connection only through the deployment secret store. Do not paste or print connection strings.
2. Deploy this feature to a staging environment pointed at an isolated Neon branch first. Confirm its `DATABASE_URL` and `DIRECT_URL` target that staging branch.
3. Review `backend/prisma/migrations/20261228125500_validator_rewards/migration.sql`. It adds nullable budget snapshots and lamport fields, safe legacy defaults, and new review/payout request tables; it does not backfill reviewer identities.
4. Run `npm ci` in `backend`, then `npx prisma migrate deploy` with the staging environment's connection variables. Do not use `migrate dev`, `db push`, or reset commands against production.
5. Check Prisma migration status, existing payout counts and amounts, dataset counts, and representative task/payout reads. Run the application and Devnet checks in staging.
6. With a separate approval, repeat the same reviewed migration deploy against the intended Neon production branch during a maintenance window. Retain the backup and migration logs. Do not recalculate historical payouts.

Before publication, an admin must approve the current total budget and percentage split. A changed budget or pool after approval blocks publication until a fresh approval snapshot matches. This approval is not a deposit workflow.

## Manual Solana Devnet walkthrough

Use only Devnet RPC and faucet-funded Devnet wallets. Never use a mainnet wallet or approve a mainnet transfer.

1. Create separate admin, validator, contributor, and dataset-owner test accounts. Connect a Devnet wallet to the validator and contributor accounts from their dashboards. The backend rejects duplicate wallet ownership.
2. Sign in as a validator and upload a small CSV or JSON dataset with a budget such as `0.000001001` SOL. Confirm the page displays 80% contributor and 20% validator allocation, the dataset appears as pending on the validator dashboard, and publishing is blocked.
3. Sign in as admin, open **Dataset approvals**, verify owner identity, set/confirm the total and split, then approve. The interface states that this authorization does not deposit or reserve SOL. Change the budget after approval in a staging database and verify publication requires fresh approval.
4. Return as the validator and publish the approved dataset. Dataset creation alone should not create payouts.
5. As contributors, submit labels. Test a validator attempting to review their own submitted label (blocked). Have validators review other contributors' labels with both accepted and rejected decisions. Have the dataset owner review a label for quality control; the review is recorded but is ineligible for validator rewards. Verify each review records reviewer and timestamp.
6. Run the admin payout calculation endpoint for this dataset after reviews are finalized. Check the contributor and validator payout rows and their lamport amounts. Repeating calculation should not add or change rows. Owners should have no reward rows for their own dataset.
7. Connect wallets for recipients who will receive payouts. As admin, open Payout Management, select **Annotation** or **Validation**, and generate a payment request. Scan the QR with a Devnet-compatible wallet. This action creates a request only; do not initiate a payment unless deliberately testing with faucet SOL.
8. For an end-to-end Devnet settlement, send exactly the displayed amount to the displayed recipient with the request's reference, then confirm the request in the app. Verify recipient, amount, reference, network, transaction signature, and linked payout rows; only those linked rows should become completed. Validator Earnings should show review count, validation amount, and pending/processing/completed states.
9. For an expired request, first verify in the explorer that no payment references it, then allow expiry processing and confirm claimed payout rows return to pending. If an on-chain payment exists or RPC verification is uncertain, the payout remains locked for review rather than being released. Never create a second payment to work around a pending verification.

## Test scope

Backend unit tests cover exact lamport splits, deterministic rounding, accepted/rejected eligibility, ownership and self-validation conflicts. Integration tests require a dedicated local PostgreSQL database and mocked Solana modules; they cover review records, budget approval, duplicate payout requests, linked settlement, expiry handling, and historical payout preservation. Do not point tests at Neon.
