# Deploying Sharable on AWS

This guide explains how to deploy, configure, and operate the Sharable platform on your own AWS account using the OpenTofu stacks in `deploy/`.

---

## 1. Architecture Overview

Sharable deploys as a self-contained **cell** in a single AWS region and account. Every cell serves the web app, APIs, OAuth, and MCP endpoints from **one origin** so browser cookies, OAuth redirects, and MCP discovery work without CORS configuration.

```text
                         ┌─────────────────────────────────────────┐
                         │  CloudFront (+ optional WAFv2 & ACM)    │
                         └──────────────┬──────────────┬───────────┘
                                        │              │
                  /* (SPA fallback)     │              │ /api/*, /mcp*, /.well-known/*
                                        ▼              ▼ (CloudFront VPC Origin)
                              ┌──────────────────┐   ┌───────────────────────┐
                              │  S3 Web Bucket   │   │ Internal ALB (port 80)│
                              │  (OAC, SigV4)    │   └───────────┬───────────┘
                              └──────────────────┘               │ :8080
                                                                 ▼
                         ┌───────────────────────────────────────────────────┐
                         │ Private Subnets (2 AZs, NAT GW + S3 VPC Endpoint) │
                         │                                                   │
                         │  ┌──────────────────────┐   ┌──────────────────┐  │
                         │  │ ECS Fargate: api     │──▶│ Aurora Postgres  │  │
                         │  │ (API + pg-boss jobs) │   │ 17 Serverless v2 │  │
                         │  └────┬───────┬─────────┘   │ (SSL forced)     │  │
                         │       │       │             └──────────────────┘  │
                         │       │       ▼                                   │
                         │       │  Optional:                                │
                         │       │  • AWS Lambda (app automations, no egress)│
                         │       │  • ECS Fargate long-runner (up to 4h)     │
                         │       │  • AWS CodeBuild + CodeArtifact (builds)  │
                         └───────┼───────────────────────────────────────────┘
                                 ▼
              AWS Services: S3 Blobs (KMS) · Secrets Manager · KMS · Bedrock
```

### Core AWS Services Provisioned

| Component | AWS Service | Notes |
| --- | --- | --- |
| Studio & App Runtime | S3 + CloudFront (OAC) | Extensionless routes rewrite to `/index.html` via a CloudFront Function |
| API, Data API, MCP, OAuth | ECS Fargate + Internal ALB | Reached exclusively via CloudFront VPC Origin; CloudFront stamps viewer IP header |
| Database | Aurora PostgreSQL 17 Serverless v2 | Private subnets, KMS-encrypted, `rds.force_ssl = 1`, separate owner & `NOBYPASSRLS` app roles |
| Background Jobs | `pg-boss` in Aurora (`pgboss` schema) | Worked by every API Fargate task; installed by the migration task |
| File & Blob Storage | S3 + KMS | Content-addressed (`blobs/<sha256>`), versioned, KMS-encrypted |
| AI Assistant | Amazon Bedrock | Default `deepseek.v3.2` (Converse API); supports `anthropic.*` (Bedrock Mantle) or `"off"` |
| Secrets | Secrets Manager + KMS | Auto-generated `better-auth-secret` and app DB password; RDS-managed master password; KMS encrypts workspace connector credentials |
| Container Registry | ECR | Immutable tags, `scan_on_push = true`, keeps newest 30 tagged images |
| Edge Security | AWS WAFv2 (CloudFront scope) | IP reputation, Known Bad Inputs, per-IP rate limit (optional tighter public-surface limit) |

---

## 2. Prerequisites

Install and configure the following tools on your workstation:

- **AWS Account** with administrator credentials configured locally (`aws sts get-caller-identity` succeeds)
- **AWS CLI v2** (`aws`)
- **OpenTofu >= 1.10** (`brew install opentofu` or see [opentofu.org](https://opentofu.org/))
- **Node.js 24+** and **pnpm 12+** (only required for manual deployments or local builds)
- **Docker** (with Buildx; required for building the API container image manually)
- **Optional:** A GitHub repository (if deploying via GitHub Actions OIDC) and a Route 53 hosted zone (if using a custom domain instead of `*.cloudfront.net`)

---

## 3. Step 1: Verify Amazon Bedrock Access (Optional)

The built-in Studio AI assistant defaults to **DeepSeek V3.2** (`deepseek.v3.2`) on Amazon Bedrock in your cell's AWS region. Test that your account can invoke it with tool calling:

```sh
aws bedrock-runtime converse \
  --region us-east-2 \
  --model-id deepseek.v3.2 \
  --messages '[{"role":"user","content":[{"text":"What is the weather in Columbus, Ohio? Use the tool."}]}]' \
  --tool-config '{"tools":[{"toolSpec":{"name":"get_weather","description":"Get the current weather for a city.","inputSchema":{"json":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}}}]}'
```

You should receive a response containing a `toolUse` block.

- To use a different Bedrock model (for example a Claude model `anthropic.*` available in your region), set `model = "<model-id>"` in your cell `.tfvars`.
- To run the platform without the AI assistant, set `model = "off"` in your cell `.tfvars`.

---

## 4. Step 2: Bootstrap the AWS Account (One-Time)

The `deploy/bootstrap` stack creates the OpenTofu remote state S3 bucket (with KMS encryption and native S3 lockfile support), the workload IAM permissions boundary (`sharable-workload-boundary`), and (optionally) the GitHub Actions OIDC provider and three scoped IAM roles (`plan`, `infra`, `release`).

> **Note:** Bootstrap is always applied manually by an administrator. Never let CI apply bootstrap.

1. Copy the example variables file and edit it:

   ```sh
   cd deploy/bootstrap
   cp terraform.tfvars.example terraform.tfvars
   ```

   Edit `terraform.tfvars`:

   ```hcl
   region            = "us-east-2"            # Choose your target AWS region
   github_repository = "your-org/your-repo"   # Required by schema even for manual deploys
   environments      = ["dev"]                # GitHub environments allowed to deploy
   ```

   If using GitHub Actions on a newer repository whose OIDC `sub` claim includes numeric IDs (`repo:owner@123/name@456:...`), also add `github_ids`:

   ```sh
   gh api repos/<your-org>/<your-repo> --jq '{owner: .owner.id, repository: .id}'
   ```

   ```hcl
   github_ids = {
     owner      = 12345678
     repository = 987654321
   }
   ```

2. Bootstrap using temporary local state, then migrate state into the newly created S3 bucket:

   ```sh
   printf 'terraform {\n  backend "local" {}\n}\n' > backend_override.tf
   tofu init
   tofu plan -out=bootstrap.tfplan
   tofu apply bootstrap.tfplan
   ```

3. Move the bootstrap state to S3:

   ```sh
   STATE_BUCKET=$(tofu output -raw state_bucket)
   rm backend_override.tf
   cat > backend.hcl <<EOF
   bucket  = "${STATE_BUCKET}"
   key     = "bootstrap.tfstate"
   region  = "us-east-2"
   encrypt = true
   EOF

   tofu init -migrate-state -backend-config=backend.hcl
   rm -f terraform.tfstate terraform.tfstate.backup bootstrap.tfplan
   ```

4. Save the bootstrap outputs for the next steps:

   ```sh
   tofu output github_variables
   ```

---

## 5. Step 3: Configure Your Cell Variables

Create a `.tfvars` file for your cell under `deploy/cells/dev/` (for example, `deploy/cells/dev/mycell.tfvars`). **Do not reuse the repository's sample `dev.tfvars` values** (its domain, Route 53 zone ID, and Salesforce client ID belong to the original dev environment).

### Minimal Configuration (Serves on `https://<id>.cloudfront.net`)

```hcl
cell            = "dev"        # Prefix for resources: sharable-<cell>
region          = "us-east-2"  # Must match the region you bootstrapped
db_min_capacity = 0.5          # Recommended minimum (pg-boss polls every 2s)
db_max_capacity = 4
```

### Custom Domain & Recommended Settings

If you have a Route 53 hosted zone (for example, `example.com` or a delegated subdomain zone `app.example.com`):

```hcl
cell            = "prod"
region          = "us-east-2"

# Serves the platform at https://app.example.com with ACM TLS 1.2+
domain_name     = "example.com"
hosted_zone_id  = "Z0123456789ABCDEFGH"

# Database & API sizing
db_min_capacity = 0.5
db_max_capacity = 8
api_cpu         = 1024
api_memory      = 2048

# Edge protection
enable_waf                      = true
public_rate_limit_per_5_minutes = 300   # Tighter WAF rate limit on public apps/forms/MCP

# AI assistant ("" = deepseek.v3.2, "off" = disabled, or any Bedrock model ID)
model = ""

# Optional platform capabilities (all false by default)
enable_functions    = true   # App automations on AWS Lambda
enable_builds       = false  # Customer code builds on AWS CodeBuild
enable_long_runs    = false  # Automations >15m on ECS Fargate (requires enable_functions)
enable_site_domains = false  # Customer custom domains via CloudFront multi-tenant
```

> **Important:** The backend block in `deploy/cells/dev/main.tf` defaults `region = "us-east-2"`. If you deploy in a different region, pass `-backend-config="region=<your-region>"` to `tofu init` (or update `backend "s3"` in `deploy/cells/dev/main.tf`).

---

## 6. Step 4: Provision & Deploy

Choose **Path A** (GitHub Actions CI/CD) or **Path B** (direct workstation deployment without GitHub Actions).

### Path A: Automated Deployment via GitHub Actions

1. In your GitHub repository, go to **Settings → Secrets and variables → Actions → Variables** and add the six outputs from `tofu output github_variables`:
   - `AWS_REGION`
   - `AWS_PLAN_ROLE`
   - `AWS_INFRA_ROLE`
   - `AWS_RELEASE_ROLE`
   - `TF_STATE_BUCKET`
   - `TF_STATE_KMS_KEY`
2. Go to **Settings → Environments** and create an environment named `dev` (matching `environments` in bootstrap). For production environments, enable required reviewers.
3. Set the **`DEV_TFVARS`** GitHub repository variable (containing your cell `.tfvars` settings, keeping secrets in Secrets Manager) so `.github/workflows/deploy-dev.yml` and `.github/workflows/infra-plan.yml` load it automatically, then push to `main`.
4. The `Deploy dev` workflow (`.github/workflows/deploy-dev.yml`) will:
   1. Run CI (`lint`, `typecheck`, `test`, web build, budget check, image build, `tofu validate`).
   2. Plan and apply `deploy/cells/dev` (it **refuses destructive plans** that delete/replace resources so a human must review and apply those manually).
   3. Build and push the API Docker image to ECR, run the Fargate migration task, roll the ECS `api` service, sync the built web app to S3, invalidate CloudFront, and smoke-test `/api/health` (passing a scoped CI smoke-test header past CloudFront WAF).

> First-time infrastructure provisioning takes **15–25 minutes** (primarily Aurora Serverless v2 and CloudFront). During the initial apply, the ECS `api` service starts before an image exists in ECR; this resolves automatically once the release step pushes the first image.

---

### Path B: Manual Deployment from a Workstation

Use this path if you are self-hosting without GitHub Actions or deploying a custom cell name.

#### 1. Provision AWS Infrastructure

```sh
cd deploy/cells/dev

export AWS_REGION="us-east-2"
export CELL="dev"
export STATE_BUCKET="<your-state-bucket-from-bootstrap>"

tofu init \
  -backend-config="bucket=${STATE_BUCKET}" \
  -backend-config="key=cells/${CELL}.tfstate" \
  -backend-config="region=${AWS_REGION}"

tofu plan -var-file=mycell.tfvars -out=cell.tfplan
tofu apply cell.tfplan
```

#### 2. Load Cell Outputs from SSM Parameter Store

The cell automatically publishes its resource identifiers under `/sharable/<cell>/`:

```sh
cd ../../..  # Back to repository root

get_param() {
  aws ssm get-parameter --region "$AWS_REGION" \
    --name "/sharable/${CELL}/$1" --query 'Parameter.Value' --output text
}

ECR_REPO=$(get_param ecr_repository)
CLUSTER=$(get_param cluster)
SERVICE=$(get_param service)
API_FAMILY=$(get_param api_task_family)
MIGRATE_FAMILY=$(get_param migrate_task_family)
SUBNETS=$(get_param task_subnets)
SG=$(get_param task_security_group)
MIGRATE_LOGS=$(get_param migrate_log_group)
WEB_BUCKET=$(get_param web_bucket)
DIST_ID=$(get_param distribution_id)
PUBLIC_URL=$(get_param public_url)
```

#### 3. Build and Push the API Container Image

The `Dockerfile` builds a single `linux/amd64` Node 24 container that bundles all four runtime entry points (`main.mjs`, `migrate.mjs`, `build-runner.mjs`, `long-runner.mjs`) along with the AWS RDS global CA certificate bundle.

```sh
IMAGE_TAG=$(git rev-parse --short HEAD)
IMAGE_URI="${ECR_REPO}:${IMAGE_TAG}"
ECR_REGISTRY="${ECR_REPO%%/*}"

aws ecr get-login-password --region "$AWS_REGION" \
  | docker login --username AWS --password-stdin "$ECR_REGISTRY"

docker buildx build --platform linux/amd64 -t "$IMAGE_URI" --push .
```

#### 4. Register Updated Task Definitions

Register new revisions of the `migrate` and `api` task definitions pointing at the new image (also repeat for `long_run_task_family` if `enable_long_runs = true`):

```sh
register_with_image() {
  local family="$1"
  aws ecs describe-task-definition --region "$AWS_REGION" \
    --task-definition "$family" --query 'taskDefinition' \
    | jq --arg img "$IMAGE_URI" '
        del(.taskDefinitionArn, .revision, .status, .requiresAttributes,
            .compatibilities, .registeredAt, .registeredBy)
        | .containerDefinitions[0].image = $img
      ' > /tmp/td.json

  aws ecs register-task-definition --region "$AWS_REGION" \
    --cli-input-json file:///tmp/td.json \
    --query 'taskDefinition.taskDefinitionArn' --output text
}

MIGRATE_TD=$(register_with_image "$MIGRATE_FAMILY")
API_TD=$(register_with_image "$API_FAMILY")
rm -f /tmp/td.json
```

#### 5. Run Database Migrations on ECS Fargate

The migration task connects using the RDS-managed owner credentials (`sharable_owner`), runs all schema & RLS migrations (`0001`–`0037`), creates the non-superuser `sharable_app` role, migrates Better Auth tables, and installs `pg-boss`.

```sh
TASK_ARN=$(aws ecs run-task --region "$AWS_REGION" \
  --cluster "$CLUSTER" \
  --task-definition "$MIGRATE_TD" \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[${SUBNETS}],securityGroups=[${SG}],assignPublicIp=DISABLED}" \
  --query 'tasks[0].taskArn' --output text)

echo "Waiting for migration task: ${TASK_ARN}"
aws ecs wait tasks-stopped --region "$AWS_REGION" --cluster "$CLUSTER" --tasks "$TASK_ARN"

EXIT_CODE=$(aws ecs describe-tasks --region "$AWS_REGION" \
  --cluster "$CLUSTER" --tasks "$TASK_ARN" \
  --query 'tasks[0].containers[0].exitCode' --output text)

TASK_ID="${TASK_ARN##*/}"
aws logs get-log-events --region "$AWS_REGION" \
  --log-group-name "$MIGRATE_LOGS" \
  --log-stream-name "migrate/migrate/${TASK_ID}" \
  --query 'events[].message' --output text

test "$EXIT_CODE" = "0" || { echo "Migration failed with exit code ${EXIT_CODE}"; exit 1; }
```

#### 6. Roll Out the API Service

```sh
aws ecs update-service --region "$AWS_REGION" \
  --cluster "$CLUSTER" \
  --service "$SERVICE" \
  --task-definition "$API_TD" \
  --force-new-deployment > /dev/null

aws ecs wait services-stable --region "$AWS_REGION" \
  --cluster "$CLUSTER" --services "$SERVICE"
```

#### 7. Build and Publish the Web App to S3 & CloudFront

```sh
pnpm install --frozen-lockfile
pnpm --filter @sharablework/web build

# 1. Immutable hashed assets (long cache)
aws s3 sync packages/web/dist "s3://${WEB_BUCKET}" \
  --region "$AWS_REGION" \
  --delete \
  --exclude "index.html" \
  --exclude "favicon.ico" \
  --exclude "component-runtime/*" \
  --cache-control "public, max-age=31536000, immutable"

# 2. Unhashed entrypoints (revalidate on every load)
aws s3 sync packages/web/dist/component-runtime "s3://${WEB_BUCKET}/component-runtime" \
  --region "$AWS_REGION" \
  --delete \
  --cache-control "no-cache"

aws s3 cp packages/web/dist/favicon.ico "s3://${WEB_BUCKET}/favicon.ico" \
  --region "$AWS_REGION" \
  --content-type "image/x-icon" \
  --cache-control "public, max-age=86400"

aws s3 cp packages/web/dist/index.html "s3://${WEB_BUCKET}/index.html" \
  --region "$AWS_REGION" \
  --cache-control "no-cache"

# 3. Invalidate CloudFront entrypoints
aws cloudfront create-invalidation \
  --distribution-id "$DIST_ID" \
  --paths "/index.html" "/favicon.ico" "/component-runtime/*"
```

*(If `enable_site_domains = true`, also invalidate the customer sites CloudFront distribution.)*

#### 8. Verify Health

```sh
curl -fsS "${PUBLIC_URL}/api/health"
echo ""
echo "Platform live at: ${PUBLIC_URL}"
```

---

## 7. Step 5: First Sign-In & Connecting Claude (MCP)

1. Open `${PUBLIC_URL}` in your browser and **create an account**. On AWS there is no seed user; every new user automatically receives their own workspace.
2. **Connect Claude via MCP:**
   - **Builder MCP:** `${PUBLIC_URL}/mcp/builder`
   - **Per-App MCP:** `${PUBLIC_URL}/mcp/w/<workspace-slug>/apps/<app-slug>`
   - To build the Claude Code plugin pointing at your deployed cell:
     ```sh
     SHARABLE_URL="${PUBLIC_URL}" pnpm plugin:build
     claude plugin marketplace add ./dist/marketplace
     claude plugin install sharable@sharable
     ```

---

## 8. Optional Capabilities & External Integrations

Whenever you toggle a feature flag or add an OAuth client ID in `.tfvars`, the API ECS task definition is replaced. Plan and apply manually with `tofu`, then run a release so the ECS service adopts the new task definition.

### Lambda Automations (`enable_functions = true`)
Runs customer app automations on AWS Lambda (`nodejs22.x`, `arm64`) inside private subnets with a dedicated security group (`<name>-functions`) whose only egress is port `8080` to the API service via AWS Cloud Map (`http://api.<name>.internal:8080`). Functions have no direct internet access.

### CodeBuild Customer Builds (`enable_builds = true`)
Moves customer code type-checking and esbuild bundling out of the API container into an isolated AWS CodeBuild project (`BUILD_GENERAL1_MEDIUM`, 15-minute timeout) using the API's own ECR image (`node dist/api/build-runner.mjs`). Also provisions a CodeArtifact repository (`npm-store` / `npm`) for future npm dependency support.

### Long-Running Automations (`enable_long_runs = true`)
Requires `enable_functions = true`. Runs automations up to 4 hours on one-off ECS Fargate tasks (`1 vCPU / 4 GB`, no task IAM role) using `node dist/api/long-runner.mjs`.

> **Current networking caveat:** In the current `deploy/modules/api/main.tf`, the `<name>-functions` security group only allows egress on TCP `8080` to the API tasks. Before using `enable_long_runs = true` in production, add TCP `443` egress (or VPC endpoints for ECR, S3, and CloudWatch Logs) for the long-runner security group so Fargate can pull the container image, fetch pre-signed S3 input URLs, and stream logs.

### Customer Custom Domains (`enable_site_domains = true`)
Creates a CloudFront multi-tenant distribution and connection group (`tofu output sites_cname_target`). Public apps can attach custom domains by pointing a `CNAME` record at that target; CloudFront automatically requests and validates ACM certificates.

### Customer-Managed KMS Key / BYOK (`customer_kms_key_arn`)
For dedicated single-tenant cells, set `customer_kms_key_arn` **at initial cell creation** (Aurora's KMS key cannot be changed after creation). Run `tofu plan`, copy the JSON policy statements from `tofu output customer_key_policy` onto your KMS key policy, and then run `tofu apply`.

### External OAuth Connectors & GitHub Sync

Store every third-party client secret directly in **AWS Secrets Manager** (never in git or `.tfvars`), then add the corresponding client ID to your `.tfvars` and apply:

| Integration | Secrets Manager Secret Name | `.tfvars` Variable(s) | Callback / Setup URL |
| --- | --- | --- | --- |
| **Salesforce** | `sharable/<cell>/salesforce-client-secret` | `salesforce_client_id` (optional: `salesforce_login_url`) | `${PUBLIC_URL}/api/connections/callback` (scopes: `api`, `refresh_token, offline_access`; PKCE off; Web Server Flow secret on) |
| **Google Sheets** | `sharable/<cell>/google-client-secret` | `google_client_id` | `${PUBLIC_URL}/api/connections/callback` (enable Sheets + Drive APIs; scopes: `auth/spreadsheets`, `auth/drive.metadata.readonly`) |
| **Airtable** | `sharable/<cell>/airtable-client-secret` | `airtable_client_id` | `${PUBLIC_URL}/api/connections/callback` (scopes: `data.records:read`, `data.records:write`, `schema.bases:read`, `user.email:read`) |
| **GitHub Sync** | `sharable/<cell>/github-app-private-key` (PEM file) | `github_app_id`, `github_app_slug` | Setup URL: `${PUBLIC_URL}/api/github/callback` (Redirect on update ON; Webhook OFF; Contents R/W, Pull requests R/W, Metadata R/O) |
| **Snowflake / Supabase** | None required | Enabled automatically | Users enter their own credentials in the Studio |

Example command to create a secret:

```sh
aws secretsmanager create-secret \
  --region "$AWS_REGION" \
  --name "sharable/${CELL}/salesforce-client-secret" \
  --secret-string '<your-consumer-secret>'
```

### Email Delivery (Amazon SES)
The cloud host (`packages/platform-cloud/src/mail.ts`) sends transactional email via **SESv2** when `SHARABLE_MAIL_FROM` (and optional `SHARABLE_MAIL_CONFIGURATION_SET`) is set. Without `mail_from`, the cloud host falls back to an in-memory logging outbox (`/api/dev/outbox` is disabled in cloud).
- To enable SES on a cell: apply `deploy/bootstrap` first (adds `ses:SendEmail` to `sharable-workload-boundary`), then set `mail_from` (for example `no-reply@app.sharable.work`) in `<cell>.tfvars`. `deploy/modules/api/mail.tf` creates the SESv2 domain identity, configuration set (with bounce/complaint suppression), Route 53 Easy DKIM + custom MAIL FROM MX/SPF records, scoped task IAM policy (`ses:FromAddress` pinned to `mail_from`), and API container env vars.
- While an AWS account is in the SES sandbox, verify recipient email addresses in SES or request SES production access in the cell's region.

### Slack Extension
The Slack integration (`packages/slack`) mounts embedded at `/api/slack/*` when `slack_client_id` is set in `<cell>.tfvars` (or `DEV_TFVARS`) and its three secrets exist in AWS Secrets Manager (`sharable/<cell>/slack-client-secret`, `sharable/<cell>/slack-signing-secret`, and `sharable/<cell>/slack-token-secret`). Its `slack_ext_*` tables (with bypass-only RLS) are created automatically by database migration `0036_slack.ts`. It can also be run standalone via `packages/slack/src/standalone.ts`.

---

## 9. Environment Variables Reference

### Core Runtime (Injected by `deploy/modules/api/main.tf`)

| Variable | Source | Purpose |
| --- | --- | --- |
| `NODE_ENV` | Static (`production`) | Enforces required secrets, `Secure` cookies, DB-backed auth rate limits |
| `PORT` | Dockerfile (`8080`) | HTTP listen port |
| `NODE_EXTRA_CA_CERTS` | Dockerfile (`/app/certs/rds-global-bundle.pem`) | Trust store for Aurora `sslmode=verify-full` |
| `SHARABLE_HOST` | Static (`cloud`) | Activates `packages/platform-cloud` (disables fakes and `/api/dev/outbox`) |
| `AWS_REGION` | Cell region | Target region for Bedrock, S3, KMS, Lambda, ECS, CodeBuild, SES |
| `SHARABLE_BLOBS_BUCKET` | Storage module | S3 bucket for blobs, CodeBuild artifacts, and Fargate long-run inputs |
| `SHARABLE_KMS_KEY_ID` | Storage module | KMS key ARN for credential/secret encryption |
| `BETTER_AUTH_SECRET` | Secrets Manager | 64-char auth signing secret (required in production) |
| `BETTER_AUTH_URL` | Web module (`public_url`) | Canonical API/OAuth/MCP origin |
| `SHARABLE_WEB_URL` | Web module (`public_url`) | Web origin for OAuth consent & trusted origins |
| `SHARABLE_CLIENT_IP_HEADER` | Static (`x-sharable-client-ip`) | Trusted CloudFront viewer IP header |
| `SHARABLE_DB_HOST` / `_PORT` / `_NAME` | Database module | Aurora PostgreSQL writer connection details |
| `SHARABLE_DB_SSLMODE` | Static (`verify-full`) | Enforces full TLS certificate verification against Aurora |
| `SHARABLE_APP_DB_PASSWORD` | Secrets Manager | Password for the `NOBYPASSRLS` `sharable_app` role |
| `SHARABLE_DB_OWNER_USER` / `_PASSWORD` | Secrets Manager (migrate task only) | RDS-managed master credentials for schema migrations |

### Optional & Tuning Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `SHARABLE_MODEL` | `deepseek.v3.2` | Bedrock model ID (`anthropic.*` uses Mantle SDK; `off` disables assistant) |
| `SHARABLE_VISION_MODEL` | `amazon.nova-lite-v1:0` | Multimodal Bedrock Converse model ID for image/PDF attachments (`off` uses `SHARABLE_MODEL`) |
| `SHARABLE_JOBS` | Postgres (`pg-boss`) | Set `memory` to disable Postgres job queue (not recommended in multi-task cloud) |
| `SHARABLE_RATE_LIMIT_PER_MINUTE` | `600` | Per-task signed-in rate limit |
| `SHARABLE_ANONYMOUS_RATE_LIMIT_PER_MINUTE` | `60` | Per-task unauthenticated per-IP rate limit |
| `SHARABLE_MAIL_FROM` | *(unset)* | Verified SES sender address (enables real email sending) |
| `SHARABLE_MAIL_CONFIGURATION_SET` | *(unset)* | Optional SES configuration set |
| `SHARABLE_FUNCTION_*` / `SHARABLE_FUNCTIONS_API_URL` | *(set when `enable_functions=true`)* | Lambda role, subnets, SG, and internal Cloud Map API URL |
| `SHARABLE_BUILDS_PROJECT` | *(set when `enable_builds=true`)* | CodeBuild project name |
| `SHARABLE_LONG_RUN_*` | *(set when `enable_long_runs=true`)* | Fargate long-runner cluster, task family, and log group |
| `SHARABLE_SITES_*` | *(set when `enable_site_domains=true`)* | CloudFront multi-tenant distribution, connection group, CNAME target |
| `SCANNER_HANDOFF_SECRET` | *(must set if using migrator)* | HMAC signing secret for migration scanner handoff tokens |

---

## 10. Operations & Troubleshooting

### Common Operational Commands

| Task | Command |
| --- | --- |
| Tail API logs | `aws logs tail /sharable/${CELL}/api --follow --region ${AWS_REGION}` |
| View migration logs | `aws logs tail /sharable/${CELL}/migrate --region ${AWS_REGION}` |
| View CodeBuild logs | `aws logs tail /sharable/${CELL}/builds --region ${AWS_REGION}` |
| Shell into running API task | `aws ecs execute-command --region ${AWS_REGION} --cluster sharable-${CELL} --task <task-id> --container api --interactive --command sh` |
| Roll back API service | `aws ecs update-service --region ${AWS_REGION} --cluster sharable-${CELL} --service api --task-definition sharable-${CELL}-api:<prev-revision>` |
| Inspect failed `pg-boss` jobs | Run `SELECT name, data, output FROM pgboss.job WHERE name LIKE '%.failed' ORDER BY created_on DESC;` via `psql` |

### Troubleshooting

- **Aurora cluster stopped by an AWS Organization policy:** Deploys fail when checking DB status. Restart it and re-run the deploy:
  ```sh
  aws rds start-db-cluster --region "$AWS_REGION" --db-cluster-identifier "sharable-${CELL}"
  ```
- **GitHub OIDC `Not authorized to perform sts:AssumeRoleWithWebIdentity`:** Your repository likely sends numeric IDs in its OIDC `sub` claim. Check CloudTrail for `AssumeRoleWithWebIdentity` (`userIdentity.userName`) and add `github_ids` to `deploy/bootstrap/terraform.tfvars`, then re-apply bootstrap.
- **Rotating `sharable_app` DB password:** Migration `0001_foundation` only creates the `sharable_app` role if it does not already exist; changing the secret in Secrets Manager will not automatically run `ALTER ROLE sharable_app PASSWORD ...` on an existing database. Update the Postgres role password first when rotating.
- **Changing `domain_name` / public URL:** Moving between `*.cloudfront.net` and a custom domain invalidates existing browser sessions and requires MCP clients to re-authenticate.

---

## 11. Cost Estimate & Production Hardening Checklist

### Approximate Idle Cost (Single Dev Cell)

| Service | Approx. Monthly Cost (USD) |
| --- | --- |
| Aurora Serverless v2 (0.5 ACU min, 1 instance) | ~$44 |
| NAT Gateway (1 AZ) + data | ~$33+ |
| ECS Fargate API task (0.5 vCPU / 1 GB, 1 task) | ~$18 |
| Internal Application Load Balancer | ~$17 |
| AWS WAFv2 (Web ACL + 3 rules) | ~$8 (+ ~$1 with public rate-limit rule) |
| CloudFront (`PriceClass_100`), S3, KMS, Secrets Manager, Logs | ~$3–10 |
| **Baseline Total (excluding Bedrock token usage)** | **~$125 / month** |

### Production Hardening Checklist

The included `deploy/cells/dev` cell is sized for development. Before running a multi-tenant production workload, apply the following hardening steps:

1. **High Availability:**
   - Set `single_nat_gateway = false` in the `network` module (one NAT Gateway per AZ).
   - Set `instance_count = 2` (writer + reader across AZs) and increase `backup_retention_days` in the `database` module.
   - Increase ECS `desired_count >= 2` with autoscaling, and place **Amazon RDS Proxy** in front of Aurora before scaling beyond a few API tasks (each API task holds up to 14 connections: 10 main pool + 4 `pg-boss` pool).
2. **Security & Isolation:**
   - Enable `public_rate_limit_per_5_minutes = 300` (or stricter) on WAFv2.
   - Attach a strict `response_headers_policy_id` (including `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, and HSTS) to `/api/*` behaviors in `deploy/modules/web/main.tf` and `sites.tf`.
   - Disable `enable_execute_command` on production ECS services unless actively debugging.
   - Scope ECR pull policies to the specific repository ARN (`var.ecr_repository_arn`) and remove `secretsmanager:GetSecretValue` from the PR `plan` role.
   - Separate untrusted customer code execution (Lambda, CodeBuild, Fargate long runs) into dedicated runtime/build AWS accounts with an explicit VPC egress proxy (see `docs/SPEC.md` §15).
3. **Email & Observability:**
   - Wire Amazon SES (`SHARABLE_MAIL_FROM`) so sign-in links, invitations, and access requests send real emails.
   - Enable ECS Container Insights, RDS Performance Insights, CloudWatch alarms (5xx rate, DB CPU/ACU/connections, `pg-boss` failed jobs), and cross-region backup replication.
