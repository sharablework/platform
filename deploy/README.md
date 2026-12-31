# Infrastructure

The Sharable platform's AWS infrastructure, managed with [OpenTofu](https://opentofu.org/) (spec §15). Customer apps are not here: publishing an app creates no infrastructure (§15.6).

```
deploy/
  bootstrap/        one-time, applied by a person: state bucket, GitHub OIDC roles, permission boundary
  modules/
    network/        VPC, private and public subnets, NAT, S3 gateway endpoint
    storage/        cell KMS key, blob bucket
    registry/       ECR repository for the API image
    database/       Aurora PostgreSQL Serverless v2, app-role secret
    api/            ECS Fargate service, internal ALB, migration task, roles, secrets
    web/            S3 + CloudFront (one origin for Studio, APIs, MCP, OAuth), WAF, optional domain
  cells/dev/        the dev cell: one region, one account
```

## What runs where

| Piece | Service |
|---|---|
| Studio and App Runtime | S3 behind CloudFront; paths without a file extension get `index.html` |
| API, data API, MCP, OAuth | ECS Fargate behind an internal ALB, reached only through a CloudFront VPC origin on `/api/*`, `/mcp*` and `/.well-known/*` |
| Database | Aurora PostgreSQL 17 Serverless v2 |
| Background jobs | pg-boss in the same database (`pgboss` schema), worked by every API task; installed by the migration task |
| Files and imports | S3, content-addressed, encrypted with the cell's KMS key |
| Assistant | DeepSeek V3.2 on Amazon Bedrock (the Converse API), in the cell's region |
| Secrets | Secrets Manager: the auth secret and app-role password are generated; RDS manages the owner password |

The cell serves everything from one origin, so cookies, OAuth redirects and MCP discovery work without CORS. The spec's split into `app.` and `api.` waits until a domain is set.

## Rules

- **Plans run on pull requests; applies run from `main`.** The `Deploy dev` workflow applies the dev cell on every merge.
- **A person applies destructive changes.** The deploy workflow stops when a plan would delete or replace anything. A person reviews the plan and applies it from a workstation (see "Applying by hand"), then re-runs the workflow.
- **AI agents never run `tofu apply` or `tofu destroy`.** They may write OpenTofu, and run `fmt`, `validate` and, with read-only credentials, `plan`.
- **No secrets in tracked files.** `dev.tfvars` holds settings only. Secrets are generated into Secrets Manager.
- **Every role a cell creates carries the workload boundary.** The infra role can only create `sharable-*` roles that carry it, so a workflow can't grant itself more than the bootstrap allows.

## First deploy

You need an AWS account for the dev cell, administrator credentials for it on your workstation, OpenTofu 1.10 or later (`brew install opentofu`), and admin rights on the GitHub repository.

### 1. Check the assistant's model in Amazon Bedrock

The assistant uses **DeepSeek V3.2** (`deepseek.v3.2`), an open-weight model that Bedrock runs in the cell's region. Bedrock enables a model the first time it is used, so there is nothing to switch on. To check that the account can call it, with tools:

```sh
aws bedrock-runtime converse --region us-east-2 --model-id deepseek.v3.2 \
  --messages '[{"role":"user","content":[{"text":"What is the weather in Columbus, Ohio? Use the tool."}]}]' \
  --tool-config '{"tools":[{"toolSpec":{"name":"get_weather","description":"Get the current weather for a city.","inputSchema":{"json":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}}}]}'
```

The reply should hold a `toolUse` block. Without access the platform still runs, but the assistant can't reach its model. DeepSeek V3.2 writes at most 8,192 tokens in one response, so a very long step is cut off and the assistant asks to continue.

To use another Bedrock model, set `model` in `dev.tfvars` to its id: the API's role is allowed to call that model only. A Claude id (`anthropic.*`) goes through Claude in Amazon Bedrock, which isn't offered in every region. To run without the assistant, set `model = "off"`.

### 2. Apply the bootstrap

The bootstrap creates the bucket its own state lives in, so the first apply uses local state, which you then move into the bucket.

```sh
cd deploy/bootstrap
cp terraform.tfvars.example terraform.tfvars        # set github_repository = "owner/name"
printf 'terraform {\n  backend "local" {}\n}\n' > backend_override.tf
tofu init
tofu plan -out=bootstrap.tfplan                     # read it
tofu apply bootstrap.tfplan

# Move the state into the new bucket.
rm backend_override.tf
cp backend.hcl.example backend.hcl                  # set bucket from: tofu output state_bucket
tofu init -migrate-state -backend-config=backend.hcl
rm terraform.tfstate terraform.tfstate.backup
```

Newer GitHub repositories name themselves by id in their OIDC tokens (`repo:owner@123/name@456:…`). For one of those, also set `github_ids` in `terraform.tfvars` (the example says how to find the ids); without it, deploys fail with "Not authorized to perform sts:AssumeRoleWithWebIdentity". CloudTrail's `AssumeRoleWithWebIdentity` events show the subject GitHub sent, in `userIdentity.userName`.

### 3. Set the GitHub repository variables

`tofu output github_variables` prints six values: `AWS_REGION`, `AWS_PLAN_ROLE`, `AWS_INFRA_ROLE`, `AWS_RELEASE_ROLE`, `TF_STATE_BUCKET` and `TF_STATE_KMS_KEY`. Add each one under **Settings → Secrets and variables → Actions → Variables**. They are role ARNs and names, not secrets.

Then create a GitHub environment named `dev` (**Settings → Environments**). Only workflows running in that environment can assume the infra and release roles. Leave it without required reviewers for dev. Staging and prod environments will have them.

### 4. Push to main

Pushing to `main` runs the `Deploy dev` workflow:

1. CI runs: lint, typecheck, tests, the web build, the image build and `tofu validate`.
2. The dev cell is planned and applied. The first apply takes 15–25 minutes, mostly Aurora and CloudFront.
3. The release job builds and pushes the image, runs migrations, rolls the service, publishes the web app and checks `/api/health`.

The workflow summary links to the cell's URL, which is also in `tofu output public_url`. Open it and sign up; the first account gets a workspace.

The API service is created before any image exists, so its first tasks fail until the release job pushes one. This is expected and settles within the same run.

### 5. Connect Claude

The dev cell's MCP endpoints follow the URL:

- Builder: `https://<cell>/mcp/builder`
- An app: `https://<cell>/mcp/w/<workspace>/apps/<app>`

To use the plugin against the cell instead of localhost, build it with `SHARABLE_URL=https://<cell> pnpm plugin:build`.

## Applying by hand

For destructive changes, or anything the workflow refused:

```sh
cd deploy/cells/dev
tofu init -backend-config="bucket=sharable-tofu-state-<account id>"
tofu plan -var-file=dev.tfvars -out=dev.tfplan     # read every delete and replace
tofu apply dev.tfplan
```

Run it as a person with administrator credentials, not as a GitHub role. Then re-run `Deploy dev` so the release reaches the cell.

## Turning on automations (Lambda)

App automations (§9.7) run on Lambda. It is enabled in the dev cell (`enable_functions = true` in `dev.tfvars`), and
off by default in a new cell until a person turns it on, because the change registers a new API task definition, which
the deploy workflow leaves to a person. When on, the API module creates:

- the shared execution role `<name>-function`: CloudWatch Logs for `/aws/lambda/sw-*` and VPC network interfaces only;
- the `<name>-functions` security group: out to the API's port 8080 and nothing else, so functions have no internet;
- a private DNS namespace `<name>.internal` with `api` registered by the ECS service, which is how functions reach
  the data API;
- an API task policy to create, update, publish and invoke `sw-*` functions and pass that one role;
- four API environment variables (`SHARABLE_FUNCTION_*`, `SHARABLE_FUNCTIONS_API_URL`).

The workload boundary in bootstrap gains the Lambda, `iam:PassRole` and network-interface actions those roles need,
so apply **bootstrap first**, then the cell with `enable_functions = true` (add it to `dev.tfvars` and commit it, so
the workflow keeps it on):

```sh
cd deploy/bootstrap && tofu plan -out=bootstrap.tfplan && tofu apply bootstrap.tfplan
cd ../cells/dev && tofu plan -var-file=dev.tfvars -out=dev.tfplan
# Expect: new role, policies, security group and rules, DNS namespace and service; the API service updated in
# place; the API task definition replaced (a new revision, as for any environment change). Nothing else.
tofu apply dev.tfplan
```

Then re-run `Deploy dev`, so the API runs with the new task definition. Until then, the API has no functions port:
building and checking code works, and running it says the runtime isn't set up here.

## Connecting Salesforce

1. In Salesforce, create an External Client App (or a Connected App) with OAuth: callback URL
   `<public URL>/api/connections/callback`; scopes `api`, `refresh_token, offline_access`; **Require PKCE off**;
   **Require secret for Web Server Flow on**. Copy its consumer key and secret.
2. Put the secret in Secrets Manager (never in git or in tfvars):
   ```sh
   aws secretsmanager create-secret --region us-east-2 \
     --name sharable/dev/salesforce-client-secret --secret-string '<consumer secret>'
   ```
3. Add `salesforce_client_id = "<consumer key>"` to `dev.tfvars`, plan and apply by hand (the API task definition
   is replaced), commit `dev.tfvars`, re-run `Deploy dev`.

Each person gives their own Salesforce address when they connect (My Domain, or "sandbox"), and each connection
keeps it for its refreshes, so one Connected App serves every customer's org. `salesforce_login_url` only changes
the default for people who leave the address empty (`dev.tfvars` sets it to a dev org for convenience; leave it unset
in production cells).

## Connecting Google Sheets and Airtable

Google Sheets:
1. In Google Cloud, create a project, enable the **Google Sheets API** and the **Google Drive API**, configure the
   OAuth consent screen (scopes `.../auth/spreadsheets` and `.../auth/drive.metadata.readonly`), and create an
   **OAuth client ID** of type *Web application* with the redirect URI `<public URL>/api/connections/callback`.
   Until Google verifies the app, only test users you add on the consent screen can connect.
2. Put the client secret in Secrets Manager:
   ```sh
   aws secretsmanager create-secret --region us-east-2 \
     --name sharable/dev/google-client-secret --secret-string '<client secret>'
   ```
3. Add `google_client_id = "<client id>"` to `dev.tfvars`.

Airtable:
1. At airtable.com/create/oauth, register an integration with the redirect URL
   `<public URL>/api/connections/callback` and the scopes `data.records:read`, `data.records:write`,
   `schema.bases:read`, `user.email:read`. Generate a client secret.
2. Put it in Secrets Manager:
   ```sh
   aws secretsmanager create-secret --region us-east-2 \
     --name sharable/dev/airtable-client-secret --secret-string '<client secret>'
   ```
3. Add `airtable_client_id = "<client id>"` to `dev.tfvars`.

Then plan and apply by hand (the API task definition is replaced), commit `dev.tfvars`, and re-run `Deploy dev`.
Locally, `SHARABLE_FAKE_GOOGLE_SHEETS=1` and `SHARABLE_FAKE_AIRTABLE=1` offer fakes that sign in at once.

## Connecting GitHub (sync)

1. On GitHub (your organisation's settings → Developer settings → GitHub Apps → New GitHub App):
   - **Homepage URL:** the cell's public URL.
   - **Setup URL (post installation):** `<public URL>/api/github/callback`, with **Redirect on update** on.
   - **Webhook:** off.
   - **Repository permissions:** Contents *Read and write*, Pull requests *Read and write*, Metadata *Read-only*.
     Nothing else.
   - **Where can this app be installed:** only on this account while testing; any account for customers.
   Create it, note the **App ID** and the slug (the name in `https://github.com/apps/<slug>`), and generate a
   **private key** (a `.pem` file).
2. Put the key in Secrets Manager (never in git or tfvars):
   ```sh
   aws secretsmanager create-secret --region us-east-2 \
     --name sharable/dev/github-app-private-key --secret-string file://<app>.private-key.pem
   ```
3. Add `github_app_id = "<id>"` and `github_app_slug = "<slug>"` to `dev.tfvars`, plan and apply by hand (the
   API task definition is replaced), commit `dev.tfvars`, re-run `Deploy dev`.
4. In the Studio: Connections → **Connect GitHub** (admins) installs the App on the repositories you pick; then an
   app's **Files** tab links it to a repository, branch and folder.

Edits made in GitHub come back (two-way, §8.6): for apps linked in commit mode, the API looks at the linked branch
every two minutes (and on **Check GitHub now**) and merges new commits into the app's draft, file by file. Files
changed on both sides wait in the Files tab for a choice. This polls with the App's own token, so the App needs no
webhook and no new permission.

## Connecting Slack

1. Create a Slack App at api.slack.com/apps using the manifest from `packages/slack/src/manifest.ts` (or `GET <public URL>/api/slack/manifest.json` once mounted). Copy its **Client ID**, **Client Secret**, and **Signing Secret**.
2. Put the three secrets in Secrets Manager as plaintext strings (never in git or `.tfvars`):
   ```sh
   aws secretsmanager create-secret --region us-east-2 \
     --name sharable/dev/slack-client-secret --secret-string '<client secret>'
   aws secretsmanager create-secret --region us-east-2 \
     --name sharable/dev/slack-signing-secret --secret-string '<signing secret>'
   aws secretsmanager create-secret --region us-east-2 \
     --name sharable/dev/slack-token-secret --secret-string "$(openssl rand -hex 32)"
   ```
3. Set `slack_client_id = "<client id>"` in `dev.tfvars` (and the `DEV_TFVARS` Actions variable) and run `Deploy dev`.
4. Back in api.slack.com/apps → **Event Subscriptions**, verify `<public URL>/api/slack/events`, then activate distribution under **Manage Distribution**.

## Enabling Stripe platform billing

Platform subscriptions (Pro, Business, and recurring add-ons) are off by default so local dev and self-hosted instances
stay unmetered. To turn Stripe billing on for a cloud cell:

1. Bootstrap the Stripe Products and Prices (Test or Live mode) using deterministic `lookup_key`s:
   ```sh
   STRIPE_SECRET_KEY=sk_live_... pnpm stripe:bootstrap
   ```
2. In Stripe Dashboard → Developers → Webhooks, add an endpoint at `<public URL>/api/webhooks/stripe` subscribing to
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, and `invoice.payment_failed`. Copy the signing secret (`whsec_...`).
3. Put the two secrets in SSM Parameter Store as `SecureString` (encrypted with `alias/aws/ssm`; never in git or `.tfvars`):
   ```sh
   aws ssm put-parameter --region us-east-2 --type SecureString --overwrite \
     --name /sharable/dev/stripe-secret-key --value '<sk_...>'
   aws ssm put-parameter --region us-east-2 --type SecureString --overwrite \
     --name /sharable/dev/stripe-webhook-secret --value '<whsec_...>'
   ```
4. Set `enable_stripe_billing = true` and `stripe_price_ids = { ... }` (using the `STRIPE_PRICE_*` map printed by
   `pnpm stripe:bootstrap`) in `dev.tfvars` (or the `DEV_TFVARS` Actions variable) and run `Deploy dev`.

## Adding a domain

The product's domains are `sharable.work` and `shareable.work`. Create or delegate a Route 53 hosted zone, then set
`domain_name` and `hosted_zone_id` in the cell's `.tfvars` (the dev cell currently uses `domain_name = "sharable.work"`
to serve `https://app.sharable.work`; once production exists, move dev to a `dev.sharable.work` zone so production can
take `app.sharable.work`). The cell moves to `https://app.<domain>`, with an ACM certificate and TLS 1.2 or later.
Changing the public URL signs everyone out, and MCP clients must sign in again.

## Sending email (Amazon SES)

Sign-in magic links, 6-digit email codes, invitations and access requests send through Amazon SES v2 (§11.6.4) when
`mail_from` is set; without it, the cloud host falls back to the in-memory log-only outbox. To turn it on:

1. Apply the bootstrap again by hand (`cd deploy/bootstrap && tofu plan -out=bootstrap.tfplan`, read it, `tofu apply
   bootstrap.tfplan`): it adds a `Mail` statement (`ses:SendEmail`) to the workload boundary.
2. Set `mail_from` in `dev.tfvars` (or the `DEV_TFVARS` Actions variable, e.g. `mail_from = "no-reply@app.sharable.work"`). By default OpenTofu
   publishes Easy DKIM CNAMEs and a custom MAIL FROM (`mail.<domain>`) MX + SPF record in `hosted_zone_id` (set
   `mail_hosted_zone_id` if the sender's domain lives in a different Route 53 zone), creates a configuration set with
   bounce/complaint suppression, grants `ses:SendEmail` pinned to `mail_from`, and sets `SHARABLE_MAIL_FROM` and
   `SHARABLE_MAIL_CONFIGURATION_SET` on the API task.
3. **SES sandbox:** New AWS accounts start in the SES sandbox per region, where SES only delivers to verified recipient
   addresses. Verify your own test recipient addresses in SES (`aws sesv2 create-email-identity --region us-east-2
   --email-identity you@example.com` and click the link SES emails you), or request SES production access in the AWS
   Console (**Amazon SES → Account dashboard → Request production access**) so any user can receive magic links.
4. **Optional signup notifications:** New-user signup alerts are **off by default** (including on all local and
   self-hosted installs). To receive an email on each signup, set `signup_notify_emails = ["you@example.com"]` in the
   cell's `.tfvars` (or `SHARABLE_SIGNUP_NOTIFY_EMAILS=you@example.com` on self-hosted instances). Leave it unset, empty,
   or set `SHARABLE_SIGNUP_NOTIFY_EMAILS=off` to disable it.

## Long-running automations (Fargate)

Automations that need more than Lambda's limit (scheduled, manual or event ones marked to run up to 4 hours) run as
ECS Fargate tasks of the API's image (`node dist/api/long-runner.mjs`), in the functions' private subnets and security
group, with no task role. Their code and payload wait in the blobs bucket under `long-runs/` behind ten-minute signed
links; the result is read from the task's log (`/sharable/dev/long-runs`). Off by default; it needs automations on
(`enable_functions`). To turn it on:

1. Apply the bootstrap again by hand: it adds a `LongRuns` statement to the workload boundary.
2. Add `enable_long_runs = true` to `dev.tfvars` and commit it. The deploy creates the runner's task family, its
   execution role (pull the image, write its log) and log group, gives the API its settings and a policy limited to
   that family, and the release registers the runner with each new image.

Without it, an automation marked to run long runs as a normal one, within the usual 5 minutes.

## Customer site domains

Public apps can have the customer's own domain (the **Web app** block on the app's Surfaces layer in the Studio;
`/domain` redirects there). One CloudFront multi-tenant distribution serves every such domain, with the same web app
and `/api/*` as the cell; the API adds a distribution tenant per domain, with a certificate CloudFront manages and
validates once the customer's CNAME points at the cell's connection group. Off by default. To turn it on:

1. Apply the bootstrap again by hand (`cd deploy/bootstrap && tofu plan -out=bootstrap.tfplan`, read it, `tofu apply
   bootstrap.tfplan`): it adds a `SiteDomains` statement to the workload boundary, so the API may manage tenants.
2. Add `enable_site_domains = true` to `dev.tfvars` and commit it. The deploy creates the connection group and the
   distribution, gives the API task its settings (`SHARABLE_SITES_*`) and a policy limited to that distribution.
3. Customers point their domain's CNAME at `tofu output sites_cname_target` (the Studio shows it with each domain).

People on a customer's domain aren't signed in (cookies stay on the cell's own domain), so only apps anyone can
open get a domain. The API checks pending domains every five minutes; a domain serves once its certificate is issued.

## Dedicated cells and customer-managed keys

A dedicated cell is a whole platform for one customer (§15.1): the same cell root, its own state, its own name, and
optionally the customer's own KMS key for everything the cell encrypts (blobs, the database and its backups,
Secrets Manager, and the credentials and secrets the API encrypts itself). Nothing here changes the dev cell.

1. Pick the account (ideally its own, with the bootstrap applied there) and a short name, e.g. `acme`.
2. The customer creates a symmetric KMS key in their account (or you create one in the cell's account), and gives
   you its ARN.
3. Write `deploy/cells/dev/acme.tfvars` with at least `cell = "acme"` and
   `customer_kms_key_arn = "arn:aws:kms:<region>:<account>:key/<id>"`, plus the usual settings (domain, Bedrock
   model). Commit it.
4. Plan by hand, with its own state:
   ```sh
   cd deploy/cells/dev
   tofu init -reconfigure -backend-config="bucket=<state bucket>" -backend-config="key=cells/acme.tfstate"
   tofu plan -var-file=acme.tfvars -out=acme.tfplan
   ```
   The plan shows no `aws_kms_key` (the cell uses the customer's key), and its outputs include
   `customer_key_policy`: the statements the customer adds to their key's policy before you apply. They let the
   cell's account use the key, and give grants only to AWS services (RDS, Secrets Manager) acting for it.
5. Apply (`tofu apply acme.tfplan`). The database is created encrypted with the customer's key; so are the blobs
   bucket and the cell's secrets. Then deploy a release to it as for dev.

The key can't be switched on an existing cell: Aurora's key is fixed when the cluster is created (the plan would
replace the database, and deletion protection stops it). If the customer disables or deletes the key, the cell stops
reading its data, which is the point.

## Building customer code (CodeBuild)

Automations, connectors in code and screen parts are type checked and bundled before they run (§9.8). Without a
build service the API does it in its own process: the build never runs the code (tests run in the Lambda sandbox).
To build in CodeBuild instead, away from the API:

1. Apply the bootstrap again by hand (`cd deploy/bootstrap && tofu plan -out=bootstrap.tfplan`, read it, `tofu apply
   bootstrap.tfplan`): it adds a `Builds` statement to the workload boundary, so the API may start builds.
2. Add `enable_builds = true` to `dev.tfvars` and commit it. The deploy creates the `sharable-dev-builds` CodeBuild
   project, its role (only `builds/` in the blobs bucket, its logs and the image), and a CodeArtifact npm proxy for
   later, when customer code may use npm packages.

Each publish of an app with code then starts one build of the API's own image (`node dist/api/build-runner.mjs`),
and what runs is that build's bundles. A build takes about a minute, mostly CodeBuild starting up. Logs:
`aws logs tail /sharable/dev/builds`.

## Rate limits

The API allows 600 requests a minute for each signed-in caller and 60 for each address calling without signing in
(set `SHARABLE_RATE_LIMIT_PER_MINUTE` and `SHARABLE_ANONYMOUS_RATE_LIMIT_PER_MINUTE` on the task to change them).
Each API task counts on its own. WAF limits every address to `rate_limit_per_5_minutes` (3,000). For a tighter
limit at the edge on public surfaces (public apps, forms, web endpoints and app MCP called without signing in), set
`public_rate_limit_per_5_minutes = 300` in `dev.tfvars`: it is off by default because it adds a WAF rule (about
$1 a month).

## Operating

| Task | Command |
|---|---|
| API logs | `aws logs tail /sharable/dev/api --follow` |
| Migration logs | `aws logs tail /sharable/dev/migrate` |
| Shell in a running task | `aws ecs execute-command --cluster sharable-dev --task <id> --container api --interactive --command sh` |
| Roll back the API | Re-run an earlier `Deploy dev` run, or `aws ecs update-service --cluster sharable-dev --service api --task-definition sharable-dev-api:<revision>` |
| Jobs that failed every retry | `select name, data, output from pgboss.job where name like '%.failed' order by created_on desc` (from a task shell, with `psql`) |
| Pull session feedback | `SHARABLE_URL=https://app.sharable.work SHARABLE_OPS_TOKEN=$(aws secretsmanager get-secret-value --region us-east-2 --secret-id sharable/dev/ops-token --query SecretString --output text) pnpm cli feedback pull <id>` |

Every cell generates a `SHARABLE_OPS_TOKEN` in Secrets Manager (`sharable/<cell>/ops-token`, encrypted with the cell's KMS key) for cross-workspace operator access to `/api/ops/v1/feedback`. Optionally set `operator_emails = ["you@example.com"]` in `dev.tfvars` (and `DEV_TFVARS`) to also allow signed-in CLI sessions (`pnpm cli login --url https://app.sharable.work`).

## Cost (dev, idle, approximate)

| Item | Per month |
|---|---|
| NAT gateway | about $33, plus data |
| Fargate API task (0.5 vCPU, 1 GB) | about $18 |
| Internal ALB | about $17 |
| WAF (web ACL and 3 rules) | about $8, plus requests |
| Aurora Serverless v2 | about $44 at 0.5 ACU: the job queue polls the database, so it never pauses |
| CloudFront, S3, KMS, Secrets Manager, CloudWatch | a few dollars |

Bedrock usage is billed per token on top of this.

## Not yet

These parts of §15 come later (the product's own gaps are in [docs/STATUS.md](../docs/STATUS.md#known-gaps)):

- the full AWS Organization: management, security-audit and shared-services accounts, separate runtime and build
  accounts, and staging and prod cells (CodeBuild builds and Fargate long runs run in the cell's own account, each
  with a role limited to its own files or none);
- RDS Proxy, before running more than a few API tasks (each holds two connection pools);
- VPC endpoints in place of NAT for AWS APIs;
- an Envoy egress proxy in the VPC (customer code's calls go through the API's own egress route, which checks each
  host);
- npm packages in customer code, through the CodeArtifact proxy (the proxy is created with `enable_builds`, unused);
- the OpenTelemetry collector;
- cross-region backup copies, and the audit log's export to S3 with Object Lock;
- CAPTCHA on public forms.

Written but switched off until you set them (each section above says how): `enable_builds`, `enable_site_domains`,
`enable_long_runs`, `mail_from`, `public_rate_limit_per_5_minutes`, and `customer_kms_key_arn` for a new dedicated cell.

If the dev database stops (an organisation policy has stopped it before), every deploy fails at "Release to dev" until
it is started: `aws rds start-db-cluster --region us-east-2 --db-cluster-identifier sharable-dev`, then re-run the
deploy.
