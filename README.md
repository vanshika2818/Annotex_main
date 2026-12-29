# Annotex: A Transparent, Incentive-Driven Data Labeling Platform

Annotex is a full-stack platform for creating datasets, collecting contributor annotations, reviewing submissions, and tracking rewards. It combines role-based workflows, quality controls, Cloudinary image storage, and Solana Devnet payout requests.

## Overview

Administrators and authorized validators can create datasets. Contributors submit labels, and validators review those submissions. Annotex records dataset ownership and review history so the backend can enforce reward eligibility and conflicts of interest.

New datasets use a configurable reward allocation with a default split of **80% for contributors and 20% for validators**. Both pools come from the dataset's existing total budget. Rewards are calculated in integer lamports with deterministic rounding; unused fractions remain unspent. Existing datasets retain their legacy contributor-only reward policy and historical payout amounts.

A calculated reward is a pending app payout record. It is not SOL already transferred to a wallet. An admin creates a payout request and QR code, and the backend settles the linked payout records only after verifying a confirmed Solana Devnet payment.

## Features

### Contributors

- Browse available labeling tasks and submit annotations.
- Track annotation acceptance and reward history.
- Save a Solana wallet address for payout requests.
- View pending, processing, and completed rewards.

### Validators

- Review annotations with accepted or rejected decisions.
- View completed review counts and validation reward history.
- Save a Solana wallet address for payout requests.
- Create datasets, subject to admin approval and budget authorization before publication.
- Review their own datasets for quality control without earning validation rewards.

### Administrators

- Upload datasets in supported formats, including CSV, JSON, and images.
- Configure dataset labeling, validation, and reward allocation settings.
- Approve or reject validator-created datasets and authorize reward budgets.
- Calculate eligible annotation and validation rewards.
- Generate separate contributor and validator payout requests and QR codes.
- Review payout and transaction status.

## Reward Eligibility and Payment Safety

- The contributor pool is divided among eligible accepted annotations for each record.
- The validator pool is divided among eligible finalized reviews. Accepted and rejected decisions can both qualify.
- Dataset owners cannot earn annotation or validation rewards on their own datasets.
- Users cannot validate their own annotations.
- Dataset owners may review their own datasets for quality control, but those reviews are not reward eligible.
- The backend finalizes eligibility before calculating payable amounts and prevents duplicate payout records.
- Admin budget authorization permits publication with an approved budget; it does not mean SOL has been deposited or reserved.
- A payout request is settled only after checking its recipient, amount, reference, configured network, and confirmed transaction.

## Technology

| Component | Technology | Purpose |
| --- | --- | --- |
| Frontend | Next.js, React, TypeScript, Tailwind CSS | Responsive dashboards and task workflows |
| Backend | Node.js, Express, TypeScript | REST API, authorization, reward and payout logic |
| Database | PostgreSQL with Prisma | Users, datasets, tasks, labels, reviews, and payouts |
| Image storage | Cloudinary | Dataset image uploads with unique asset paths |
| Blockchain | Solana Pay and Solana Web3 libraries | Devnet payout requests and transaction verification |
| Local services | Docker Compose | Optional local database and service setup |

## Core Workflow

1. An admin creates and publishes a dataset, or a validator creates one and waits for admin approval and budget authorization.
2. A contributor completes a task and submits an annotation.
3. A validator reviews the submission. Annotex records the reviewer, decision, and review time.
4. Backend eligibility rules enforce ownership and self-validation restrictions.
5. An admin calculates eligible payouts. New datasets use their configured allocation; legacy datasets keep their existing policy.
6. An admin generates a role-specific Solana Devnet payout request and QR code.
7. The backend settles the payout records linked to that request after verifying the confirmed transaction.

## Database

Annotex uses PostgreSQL through Prisma. The schema includes users, datasets, tasks, data records, labels, validation reviews, annotation payouts, validation payouts, payout requests, and blockchain transactions. Dataset ownership, approval status, reward policy, and budget authorization are stored with the dataset. Schema changes are delivered as additive Prisma migrations; apply a migration only to the intended database environment.

## Local Development

### Prerequisites

- Node.js and npm
- PostgreSQL, or Docker Compose for the local database
- Local environment variables based on the example files

Install dependencies with the committed lockfiles:

```bash
cd backend
npm ci
npm run dev
```

In another terminal:

```bash
cd frontend
npm ci
npm run dev -- --webpack
```

Open the frontend at [http://localhost:3000](http://localhost:3000). The backend API is available at [http://localhost:5000](http://localhost:5000), and its Swagger UI is at [http://localhost:5000/api-docs](http://localhost:5000/api-docs).

Configure the backend and frontend using their environment example files. Keep real credentials in ignored local environment files and never commit them. Use an isolated local database for database tests; the backend test setup refuses to run destructive tests against hosted databases. Blockchain payout testing is restricted to **Solana Devnet**. Never use mainnet SOL for testing.

## Docker Compose

The repository includes Docker Compose configuration for local services. From the repository root, use:

```bash
docker compose up --build
```

Check the compose file and local environment requirements before starting the stack. Do not point test commands at a production database.

## Deployment

For production deployment, review the repository's deployment documentation and environment-specific configuration. Set secrets through the deployment platform's secret manager, use TLS, and apply reviewed Prisma migrations only to the intended database. Frontend API URLs are compiled into the frontend during its build, so changing them requires a rebuild.

Production deployment, database migration, and mainnet payment operations are separate from local Devnet testing.
