# The API service (spec §15.2, §15.6): Hono on Node in ECS Fargate, behind an internal load balancer that only
# CloudFront reaches (through a VPC origin). One image, two task definitions:
#   - `api` serves traffic as the app database role (RLS applies);
#   - `migrate` runs `node dist/api/migrate.mjs` as the owner; the release workflow runs it before each rollout.
# The release workflow swaps the image on the latest task definition revision, so this stack ignores the service's
# task definition after creation; it still owns the environment, secrets, sizes and roles.

terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.0, < 7.0"
    }
    random = {
      source  = "hashicorp/random"
      version = ">= 3.6, < 4.0"
    }
  }
}

variable "name" {
  description = "Cell name, e.g. sharable-dev. Role names start with it, and the infra role may only manage sharable-* roles."
  type        = string
  validation {
    condition     = startswith(var.name, "sharable-")
    error_message = "The cell name must start with sharable-."
  }
}

variable "vpc_id" {
  type = string
}

variable "subnet_ids" {
  type = list(string)
}

variable "image" {
  description = "Initial image (repository:tag). Releases replace it."
  type        = string
}

variable "public_url" {
  description = "The origin people and MCP clients use, e.g. https://d1234.cloudfront.net or https://app.example.com."
  type        = string
}

variable "kms_key_arn" {
  type = string
}

variable "blobs_bucket_arn" {
  type = string
}

variable "blobs_bucket" {
  type = string
}

variable "db_endpoint" {
  type = string
}

variable "db_port" {
  type = number
}

variable "db_name" {
  type = string
}

variable "db_security_group_id" {
  type = string
}

variable "db_master_secret_arn" {
  type = string
}

variable "db_app_password_secret_arn" {
  type = string
}

variable "permissions_boundary_arn" {
  description = "The bootstrap's workload boundary; the infra role may only create roles that carry it."
  type        = string
}

variable "cpu" {
  type    = number
  default = 512
}

variable "memory" {
  type    = number
  default = 1024
}

variable "desired_count" {
  description = "Number of API Fargate tasks to run."
  type        = number
  default     = 1
}

variable "enable_execute_command" {
  description = "Allow ECS Exec shell access into API containers (keep false in production)."
  type        = bool
  default     = false
}

variable "cpu_architecture" {
  type    = string
  default = "X86_64"
}

variable "model" {
  description = "Bedrock model id for the assistant; empty for the platform default (DeepSeek V3.2), `off` to disable."
  type        = string
  default     = ""
}

variable "vision_model" {
  description = "Bedrock Converse model id for image/PDF attachments; empty for the platform default (Amazon Nova Lite), `off` to use `model`."
  type        = string
  default     = ""
}

variable "enable_functions" {
  description = "Run app automations (customer code) on Lambda, in these private subnets, reaching only the API (spec §9.7)."
  type        = bool
  default     = true
}

variable "salesforce_client_id" {
  description = "Consumer key of the Salesforce Connected App (or External Client App). Empty: no Salesforce connector."
  type        = string
  default     = ""
}

variable "salesforce_login_url" {
  description = "Salesforce sign-in address: empty for login.salesforce.com, or a sandbox or My Domain URL."
  type        = string
  default     = ""
}

variable "google_client_id" {
  description = "OAuth client ID of the Google Cloud app for the Google Sheets connector. Empty: no Google Sheets."
  type        = string
  default     = ""
}

variable "airtable_client_id" {
  description = "Client ID of the Airtable OAuth integration for the Airtable connector. Empty: no Airtable."
  type        = string
  default     = ""
}

variable "github_app_id" {
  description = "ID of the Sharable GitHub App for GitHub sync (§8.6). Empty: no GitHub sync."
  type        = string
  default     = ""
}

variable "github_app_slug" {
  description = "The GitHub App's slug, as in https://github.com/apps/<slug>."
  type        = string
  default     = ""
}

variable "slack_client_id" {
  description = "Client ID of the Sharable Slack App; its client secret, signing secret, and token encryption secret live in Secrets Manager (deploy/README.md). Empty: no Slack extension."
  type        = string
  default     = ""
}

variable "enable_stripe_billing" {
  description = "Enable Stripe platform subscription billing. When true, reads SSM Parameter Store (SecureString) /sharable/<cell>/stripe-secret-key and /sharable/<cell>/stripe-webhook-secret."
  type        = bool
  default     = false
}

variable "stripe_price_ids" {
  description = "Optional map of STRIPE_PRICE_* env var names to Stripe Price IDs (e.g. STRIPE_PRICE_PRO_ANNUAL => price_...)."
  type        = map(string)
  default     = {}
}

variable "openai_apps_challenge" {
  description = "Optional OpenAI plugin directory domain verification token served at GET /.well-known/openai-apps-challenge."
  type        = string
  default     = ""
}

variable "operator_emails" {
  description = "Optional list of platform-operator email addresses allowed to call /api/ops/v1/feedback using their signed-in session (SHARABLE_OPERATOR_EMAILS)."
  type        = list(string)
  default     = []
}

variable "signup_notify_emails" {
  description = "Optional list of email addresses notified when a new user signs up (SHARABLE_SIGNUP_NOTIFY_EMAILS). Empty disables signup notifications (default for open-source/self-hosted installs)."
  type        = list(string)
  default     = []
}

variable "log_retention_days" {
  type    = number
  default = 30
}

variable "client_ip_header" {
  description = "Header CloudFront sets to the viewer's address (see the web module)."
  type        = string
  default     = "x-sharable-client-ip"
}

data "aws_region" "current" {}

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

# The Salesforce consumer secret is created by a person with the AWS CLI (deploy/README.md), so its value never
# passes through this stack or its state. The stack only reads its ARN, once a client id is set.
# The GitHub App's private key, created by a person with the AWS CLI (deploy/README.md), like the Salesforce secret.
data "aws_secretsmanager_secret" "github" {
  count = var.github_app_id == "" ? 0 : 1
  name  = "sharable/${trimprefix(var.name, "sharable-")}/github-app-private-key"
}

data "aws_secretsmanager_secret" "salesforce" {
  count = var.salesforce_client_id == "" ? 0 : 1
  name  = "sharable/${trimprefix(var.name, "sharable-")}/salesforce-client-secret"
}

# The Google and Airtable client secrets, created by a person with the AWS CLI (deploy/README.md), like Salesforce's.
data "aws_secretsmanager_secret" "google" {
  count = var.google_client_id == "" ? 0 : 1
  name  = "sharable/${trimprefix(var.name, "sharable-")}/google-client-secret"
}

data "aws_secretsmanager_secret" "airtable" {
  count = var.airtable_client_id == "" ? 0 : 1
  name  = "sharable/${trimprefix(var.name, "sharable-")}/airtable-client-secret"
}

# Slack extension secrets, created by a person in Secrets Manager (deploy/README.md).
data "aws_secretsmanager_secret" "slack_client_secret" {
  count = var.slack_client_id == "" ? 0 : 1
  name  = "sharable/${trimprefix(var.name, "sharable-")}/slack-client-secret"
}

data "aws_secretsmanager_secret" "slack_signing_secret" {
  count = var.slack_client_id == "" ? 0 : 1
  name  = "sharable/${trimprefix(var.name, "sharable-")}/slack-signing-secret"
}

data "aws_secretsmanager_secret" "slack_token_secret" {
  count = var.slack_client_id == "" ? 0 : 1
  name  = "sharable/${trimprefix(var.name, "sharable-")}/slack-token-secret"
}

data "aws_ssm_parameter" "stripe_secret_key" {
  count           = var.enable_stripe_billing ? 1 : 0
  name            = "/sharable/${trimprefix(var.name, "sharable-")}/stripe-secret-key"
  with_decryption = false
}

data "aws_ssm_parameter" "stripe_webhook_secret" {
  count           = var.enable_stripe_billing ? 1 : 0
  name            = "/sharable/${trimprefix(var.name, "sharable-")}/stripe-webhook-secret"
  with_decryption = false
}

data "aws_kms_alias" "ssm" {
  count = var.enable_stripe_billing ? 1 : 0
  name  = "alias/aws/ssm"
}

locals {
  region    = data.aws_region.current.region
  partition = data.aws_partition.current.partition
  port      = 8080
}

# ---------------------------------------------------------------------------------------------------------------------
# Secrets

resource "random_password" "auth_secret" {
  length  = 64
  special = false
}

resource "aws_secretsmanager_secret" "auth_secret" {
  name                    = "sharable/${trimprefix(var.name, "sharable-")}/better-auth-secret"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "auth_secret" {
  secret_id     = aws_secretsmanager_secret.auth_secret.id
  secret_string = random_password.auth_secret.result
}

resource "random_password" "ops_token" {
  length  = 64
  special = false
}

resource "aws_secretsmanager_secret" "ops_token" {
  name                    = "sharable/${trimprefix(var.name, "sharable-")}/ops-token"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "ops_token" {
  secret_id     = aws_secretsmanager_secret.ops_token.id
  secret_string = random_password.ops_token.result
}

# ---------------------------------------------------------------------------------------------------------------------
# Logs and cluster

resource "aws_cloudwatch_log_group" "api" {
  name              = "/sharable/${trimprefix(var.name, "sharable-")}/api"
  retention_in_days = var.log_retention_days
}

resource "aws_cloudwatch_log_group" "migrate" {
  name              = "/sharable/${trimprefix(var.name, "sharable-")}/migrate"
  retention_in_days = var.log_retention_days
}

resource "aws_ecs_cluster" "this" {
  name = var.name
  setting {
    name  = "containerInsights"
    value = "disabled"
  }
}

resource "aws_ecs_cluster_capacity_providers" "this" {
  cluster_name       = aws_ecs_cluster.this.name
  capacity_providers = ["FARGATE"]
  default_capacity_provider_strategy {
    capacity_provider = "FARGATE"
    weight            = 1
  }
}

# ---------------------------------------------------------------------------------------------------------------------
# IAM

data "aws_iam_policy_document" "ecs_tasks_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Execution roles: pull the image, write logs, read the secrets the container starts with.
resource "aws_iam_role" "execution" {
  for_each             = toset(["api", "migrate"])
  name                 = "${var.name}-${each.key}-exec"
  assume_role_policy   = data.aws_iam_policy_document.ecs_tasks_trust.json
  permissions_boundary = var.permissions_boundary_arn
}

data "aws_iam_policy_document" "execution" {
  for_each = {
    api     = concat([aws_secretsmanager_secret.auth_secret.arn, aws_secretsmanager_secret.ops_token.arn, var.db_app_password_secret_arn], data.aws_secretsmanager_secret.salesforce[*].arn, data.aws_secretsmanager_secret.github[*].arn, data.aws_secretsmanager_secret.google[*].arn, data.aws_secretsmanager_secret.airtable[*].arn, data.aws_secretsmanager_secret.slack_client_secret[*].arn, data.aws_secretsmanager_secret.slack_signing_secret[*].arn, data.aws_secretsmanager_secret.slack_token_secret[*].arn)
    migrate = [var.db_master_secret_arn, var.db_app_password_secret_arn]
  }
  statement {
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }
  statement {
    actions   = ["ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"]
    resources = [var.ecr_repository_arn]
  }
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.api.arn}:*", "${aws_cloudwatch_log_group.migrate.arn}:*"]
  }
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = each.value
  }
  statement {
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
  dynamic "statement" {
    for_each = each.key == "api" && var.enable_stripe_billing ? [1] : []
    content {
      actions = ["ssm:GetParameters", "ssm:GetParameter"]
      resources = [
        data.aws_ssm_parameter.stripe_secret_key[0].arn,
        data.aws_ssm_parameter.stripe_webhook_secret[0].arn,
      ]
    }
  }
  dynamic "statement" {
    for_each = each.key == "api" && var.enable_stripe_billing ? [1] : []
    content {
      actions   = ["kms:Decrypt"]
      resources = [data.aws_kms_alias.ssm[0].target_key_arn]
    }
  }
}

resource "aws_iam_role_policy" "execution" {
  # By name, not over the role objects: reading whole roles touches the deprecated managed_policy_arns.
  for_each = toset(keys(aws_iam_role.execution))
  name     = "start-task"
  role     = aws_iam_role.execution[each.key].id
  policy   = data.aws_iam_policy_document.execution[each.key].json
}

# Task role: what the running API may do.
resource "aws_iam_role" "task" {
  name                 = "${var.name}-api-task"
  assume_role_policy   = data.aws_iam_policy_document.ecs_tasks_trust.json
  permissions_boundary = var.permissions_boundary_arn
}

# The assistant's model on Amazon Bedrock (D32). DeepSeek V3.2 and the other models Bedrock runs itself are called
# through the Converse API, which needs the two invoke actions on that model. A Claude model id (`anthropic.*`) goes
# through the Mantle endpoint instead, which authorises inference with one action of its own.
locals {
  # Keep defaults in step with BEDROCK_DEFAULT_MODEL and BEDROCK_DEFAULT_VISION_MODEL in packages/platform-cloud.
  model_id        = var.model == "" ? "deepseek.v3.2" : var.model
  vision_model_id = var.vision_model == "" ? "amazon.nova-lite-v1:0" : var.vision_model
  claude_model    = startswith(local.model_id, "anthropic.")
  converse_models = local.claude_model || local.model_id == "off" ? [] : distinct(compact([
    local.model_id,
    local.vision_model_id == "off" ? "" : local.vision_model_id,
  ]))
  model_actions   = local.claude_model ? tolist(["bedrock-mantle:CreateInference"]) : tolist(["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"])
  model_resources = local.claude_model ? tolist(["*"]) : [for id in local.converse_models : "arn:${local.partition}:bedrock:${local.region}::foundation-model/${id}"]
}

data "aws_iam_policy_document" "task" {
  statement {
    sid       = "Blobs"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${var.blobs_bucket_arn}/*"]
  }
  statement {
    sid       = "CellKey"
    actions   = ["kms:Encrypt", "kms:Decrypt", "kms:GenerateDataKey", "kms:DescribeKey"]
    resources = [var.kms_key_arn]
  }
  dynamic "statement" {
    for_each = length(local.model_resources) > 0 ? [1] : []
    content {
      sid       = "Models"
      actions   = local.model_actions
      resources = local.model_resources
    }
  }
  # `aws ecs execute-command` for operators.
  statement {
    sid = "ExecCommand"
    actions = [
      "ssmmessages:CreateControlChannel",
      "ssmmessages:CreateDataChannel",
      "ssmmessages:OpenControlChannel",
      "ssmmessages:OpenDataChannel",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "task" {
  name   = "api"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task.json
}

# ---------------------------------------------------------------------------------------------------------------------
# Functions (§9.7): the API deploys and invokes app automations on Lambda. Each runs with a shared execution role that
# may only write its logs and attach to the VPC; its security group reaches the API's data port and nothing else (no
# internet). The data token arrives in the invocation payload; there are no environment variables.

locals {
  function_prefix = "sw-"
}

data "aws_iam_policy_document" "lambda_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "function" {
  count                = var.enable_functions ? 1 : 0
  name                 = "${var.name}-function"
  assume_role_policy   = data.aws_iam_policy_document.lambda_trust.json
  permissions_boundary = var.permissions_boundary_arn
}

data "aws_iam_policy_document" "function" {
  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["arn:${local.partition}:logs:${local.region}:${data.aws_caller_identity.current.account_id}:log-group:/aws/lambda/${local.function_prefix}*"]
  }
  # Lambda attaches each function to the VPC through network interfaces it manages with this role.
  statement {
    sid = "VpcNetworking"
    actions = [
      "ec2:CreateNetworkInterface",
      "ec2:DescribeNetworkInterfaces",
      "ec2:DescribeSubnets",
      "ec2:DeleteNetworkInterface",
      "ec2:AssignPrivateIpAddresses",
      "ec2:UnassignPrivateIpAddresses",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "function" {
  count  = var.enable_functions ? 1 : 0
  name   = "logs-and-vpc"
  role   = aws_iam_role.function[0].id
  policy = data.aws_iam_policy_document.function.json
}

data "aws_iam_policy_document" "task_functions" {
  count = var.enable_functions ? 1 : 0
  statement {
    sid = "DeployAndInvoke"
    actions = [
      "lambda:CreateFunction",
      "lambda:GetFunction",
      "lambda:GetFunctionConfiguration",
      "lambda:UpdateFunctionCode",
      "lambda:UpdateFunctionConfiguration",
      "lambda:PublishVersion",
      "lambda:ListVersionsByFunction",
      "lambda:InvokeFunction",
      "lambda:TagResource",
    ]
    resources = [
      "arn:${local.partition}:lambda:${local.region}:${data.aws_caller_identity.current.account_id}:function:${local.function_prefix}*",
    ]
  }
  statement {
    sid       = "PassFunctionRole"
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.function[0].arn]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com"]
    }
  }
  # Lambda checks the VPC settings of a new function with the caller's permissions.
  statement {
    sid       = "DescribeVpc"
    actions   = ["ec2:DescribeSecurityGroups", "ec2:DescribeSubnets", "ec2:DescribeVpcs"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "task_functions" {
  count  = var.enable_functions ? 1 : 0
  name   = "functions"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task_functions[0].json
}

resource "aws_security_group" "functions" {
  count       = var.enable_functions ? 1 : 0
  name        = "${var.name}-functions"
  description = "App automations on Lambda: out to the API data port only"
  vpc_id      = var.vpc_id
}

resource "aws_vpc_security_group_egress_rule" "functions_to_api" {
  count                        = var.enable_functions ? 1 : 0
  security_group_id            = aws_security_group.functions[0].id
  referenced_security_group_id = aws_security_group.tasks.id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
}

resource "aws_vpc_security_group_ingress_rule" "tasks_from_functions" {
  count                        = var.enable_functions ? 1 : 0
  security_group_id            = aws_security_group.tasks.id
  referenced_security_group_id = aws_security_group.functions[0].id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
}

resource "aws_service_discovery_private_dns_namespace" "internal" {
  count       = var.enable_functions ? 1 : 0
  name        = "${var.name}.internal"
  description = "Private names inside the cell's VPC"
  vpc         = var.vpc_id
}

resource "aws_service_discovery_service" "api" {
  count = var.enable_functions ? 1 : 0
  name  = "api"
  dns_config {
    namespace_id   = aws_service_discovery_private_dns_namespace.internal[0].id
    routing_policy = "MULTIVALUE"
    dns_records {
      type = "A"
      ttl  = 10
    }
  }
  # No health check block: ECS registers and deregisters the API's tasks itself. (An empty
  # health_check_custom_config isn't stored by AWS, so it would force a replacement on every plan.)
}

# ---------------------------------------------------------------------------------------------------------------------
# Network

data "aws_ec2_managed_prefix_list" "cloudfront" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

resource "aws_security_group" "alb" {
  name        = "${var.name}-alb"
  description = "Internal ALB: HTTP from CloudFront VPC origins only"
  vpc_id      = var.vpc_id
}

resource "aws_vpc_security_group_ingress_rule" "alb_from_cloudfront" {
  security_group_id = aws_security_group.alb.id
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront.id
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
}

resource "aws_vpc_security_group_egress_rule" "alb_to_tasks" {
  security_group_id            = aws_security_group.alb.id
  referenced_security_group_id = aws_security_group.tasks.id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
}

resource "aws_security_group" "tasks" {
  name        = "${var.name}-api-tasks"
  description = "API tasks: traffic from the ALB; out to Aurora and AWS APIs"
  vpc_id      = var.vpc_id
}

resource "aws_vpc_security_group_ingress_rule" "tasks_from_alb" {
  security_group_id            = aws_security_group.tasks.id
  referenced_security_group_id = aws_security_group.alb.id
  ip_protocol                  = "tcp"
  from_port                    = local.port
  to_port                      = local.port
}

# Bedrock, S3, KMS, Secrets Manager and ECR over HTTPS through NAT. Narrows to VPC endpoints and the egress proxy (§9.7).
#trivy:ignore:AVD-AWS-0104
resource "aws_vpc_security_group_egress_rule" "tasks_https" {
  security_group_id = aws_security_group.tasks.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_vpc_security_group_egress_rule" "tasks_db" {
  security_group_id            = aws_security_group.tasks.id
  referenced_security_group_id = var.db_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = var.db_port
  to_port                      = var.db_port
}

resource "aws_vpc_security_group_ingress_rule" "db_from_tasks" {
  security_group_id            = var.db_security_group_id
  referenced_security_group_id = aws_security_group.tasks.id
  ip_protocol                  = "tcp"
  from_port                    = var.db_port
  to_port                      = var.db_port
}

resource "aws_lb" "this" {
  name                       = var.name
  internal                   = true
  load_balancer_type         = "application"
  subnets                    = var.subnet_ids
  security_groups            = [aws_security_group.alb.id]
  idle_timeout               = 300
  drop_invalid_header_fields = true
  enable_deletion_protection = false
}

resource "aws_lb_target_group" "api" {
  name                 = "${var.name}-api"
  port                 = local.port
  protocol             = "HTTP"
  target_type          = "ip"
  vpc_id               = var.vpc_id
  deregistration_delay = 30
  health_check {
    path                = "/api/health"
    matcher             = "200"
    interval            = 15
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

# Internal ALB: only CloudFront's VPC origin reaches it, over the AWS network. TLS terminates at CloudFront; an
# HTTPS listener comes with a cell domain and its certificate.
#trivy:ignore:AVD-AWS-0054
resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.this.arn
  port              = 80
  protocol          = "HTTP"
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api.arn
  }
}

# ---------------------------------------------------------------------------------------------------------------------
# Task definitions and service

locals {
  environment = [
    { name = "NODE_ENV", value = "production" },
    { name = "SHARABLE_HOST", value = "cloud" },
    { name = "AWS_REGION", value = local.region },
    { name = "SHARABLE_BLOBS_BUCKET", value = var.blobs_bucket },
    { name = "SHARABLE_KMS_KEY_ID", value = var.kms_key_arn },
    { name = "SHARABLE_DB_HOST", value = var.db_endpoint },
    { name = "SHARABLE_DB_PORT", value = tostring(var.db_port) },
    { name = "SHARABLE_DB_NAME", value = var.db_name },
    { name = "SHARABLE_DB_SSLMODE", value = "verify-full" },
    { name = "BETTER_AUTH_URL", value = var.public_url },
    { name = "SHARABLE_WEB_URL", value = var.public_url },
    { name = "SHARABLE_CLIENT_IP_HEADER", value = var.client_ip_header },
  ]
  model_environment = concat(
    var.model == "" ? [] : [{ name = "SHARABLE_MODEL", value = var.model }],
    var.vision_model == "" ? [] : [{ name = "SHARABLE_VISION_MODEL", value = var.vision_model }],
  )
  builds_environment = var.enable_builds ? [{ name = "SHARABLE_BUILDS_PROJECT", value = local.builds_project }] : []
  functions_environment = var.enable_functions ? [
    { name = "SHARABLE_FUNCTION_ROLE_ARN", value = aws_iam_role.function[0].arn },
    { name = "SHARABLE_FUNCTION_SUBNETS", value = join(",", var.subnet_ids) },
    { name = "SHARABLE_FUNCTION_SECURITY_GROUP", value = aws_security_group.functions[0].id },
    { name = "SHARABLE_FUNCTIONS_API_URL", value = "http://api.${aws_service_discovery_private_dns_namespace.internal[0].name}:${local.port}" },
  ] : []
  salesforce_environment = var.salesforce_client_id == "" ? [] : concat(
    [{ name = "SALESFORCE_CLIENT_ID", value = var.salesforce_client_id }],
    var.salesforce_login_url == "" ? [] : [{ name = "SALESFORCE_LOGIN_URL", value = var.salesforce_login_url }],
  )
  salesforce_secrets = [for s in data.aws_secretsmanager_secret.salesforce : { name = "SALESFORCE_CLIENT_SECRET", valueFrom = s.arn }]
  github_environment = var.github_app_id == "" ? [] : [
    { name = "GITHUB_APP_ID", value = var.github_app_id },
    { name = "GITHUB_APP_SLUG", value = var.github_app_slug },
  ]
  github_secrets = [for s in data.aws_secretsmanager_secret.github : { name = "GITHUB_APP_PRIVATE_KEY", valueFrom = s.arn }]
  sheets_environment = concat(
    var.google_client_id == "" ? [] : [{ name = "GOOGLE_CLIENT_ID", value = var.google_client_id }],
    var.airtable_client_id == "" ? [] : [{ name = "AIRTABLE_CLIENT_ID", value = var.airtable_client_id }],
  )
  sheets_secrets = concat(
    [for s in data.aws_secretsmanager_secret.google : { name = "GOOGLE_CLIENT_SECRET", valueFrom = s.arn }],
    [for s in data.aws_secretsmanager_secret.airtable : { name = "AIRTABLE_CLIENT_SECRET", valueFrom = s.arn }],
  )
  stripe_environment = [for k, v in var.stripe_price_ids : { name = k, value = v } if v != ""]
  openai_environment = var.openai_apps_challenge == "" ? [] : [{ name = "OPENAI_APPS_CHALLENGE", value = var.openai_apps_challenge }]
  stripe_secrets = concat(
    [for s in data.aws_ssm_parameter.stripe_secret_key : { name = "STRIPE_SECRET_KEY", valueFrom = s.arn }],
    [for s in data.aws_ssm_parameter.stripe_webhook_secret : { name = "STRIPE_WEBHOOK_SECRET", valueFrom = s.arn }],
  )
  slack_environment = var.slack_client_id == "" ? [] : [{ name = "SLACK_CLIENT_ID", value = var.slack_client_id }]
  slack_secrets = concat(
    [for s in data.aws_secretsmanager_secret.slack_client_secret : { name = "SLACK_CLIENT_SECRET", valueFrom = s.arn }],
    [for s in data.aws_secretsmanager_secret.slack_signing_secret : { name = "SLACK_SIGNING_SECRET", valueFrom = s.arn }],
    [for s in data.aws_secretsmanager_secret.slack_token_secret : { name = "SLACK_TOKEN_SECRET", valueFrom = s.arn }],
  )
  operator_environment      = length(var.operator_emails) == 0 ? [] : [{ name = "SHARABLE_OPERATOR_EMAILS", value = join(",", var.operator_emails) }]
  signup_notify_environment = length(var.signup_notify_emails) == 0 ? [] : [{ name = "SHARABLE_SIGNUP_NOTIFY_EMAILS", value = join(",", var.signup_notify_emails) }]
}

resource "aws_ecs_task_definition" "api" {
  family                   = "${var.name}-api"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.cpu
  memory                   = var.memory
  execution_role_arn       = aws_iam_role.execution["api"].arn
  task_role_arn            = aws_iam_role.task.arn
  skip_destroy             = true
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = var.cpu_architecture
  }
  container_definitions = jsonencode([
    {
      name         = "api"
      image        = var.image
      essential    = true
      portMappings = [{ containerPort = local.port, protocol = "tcp" }]
      environment  = concat(local.environment, local.model_environment, local.functions_environment, local.builds_environment, local.sites_environment, local.long_runs_environment, local.mail_environment, local.salesforce_environment, local.github_environment, local.sheets_environment, local.stripe_environment, local.openai_environment, local.slack_environment, local.operator_environment, local.signup_notify_environment)
      secrets = concat([
        { name = "BETTER_AUTH_SECRET", valueFrom = aws_secretsmanager_secret.auth_secret.arn },
        { name = "SHARABLE_OPS_TOKEN", valueFrom = aws_secretsmanager_secret.ops_token.arn },
        { name = "SHARABLE_APP_DB_PASSWORD", valueFrom = var.db_app_password_secret_arn },
      ], local.salesforce_secrets, local.github_secrets, local.sheets_secrets, local.stripe_secrets, local.slack_secrets)
      stopTimeout = 30
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.api.name
          awslogs-region        = local.region
          awslogs-stream-prefix = "api"
        }
      }
    }
  ])
}

resource "aws_ecs_task_definition" "migrate" {
  family                   = "${var.name}-migrate"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution["migrate"].arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = var.cpu_architecture
  }
  container_definitions = jsonencode([
    {
      name        = "migrate"
      image       = var.image
      essential   = true
      command     = ["node", "--enable-source-maps", "dist/api/migrate.mjs"]
      environment = local.environment
      secrets = [
        { name = "SHARABLE_DB_OWNER_USER", valueFrom = "${var.db_master_secret_arn}:username::" },
        { name = "SHARABLE_DB_OWNER_PASSWORD", valueFrom = "${var.db_master_secret_arn}:password::" },
        { name = "SHARABLE_APP_DB_PASSWORD", valueFrom = var.db_app_password_secret_arn },
      ]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.migrate.name
          awslogs-region        = local.region
          awslogs-stream-prefix = "migrate"
        }
      }
    }
  ])
}

resource "aws_ecs_service" "api" {
  name                               = "api"
  cluster                            = aws_ecs_cluster.this.id
  task_definition                    = aws_ecs_task_definition.api.arn
  desired_count                      = var.desired_count
  launch_type                        = "FARGATE"
  enable_execute_command             = var.enable_execute_command
  health_check_grace_period_seconds  = 60
  deployment_minimum_healthy_percent = 100
  deployment_maximum_percent         = 200
  propagate_tags                     = "SERVICE"

  network_configuration {
    subnets          = var.subnet_ids
    security_groups  = [aws_security_group.tasks.id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.api.arn
    container_name   = "api"
    container_port   = local.port
  }

  # Functions reach the API by name inside the VPC (§9.7): api.<name>.internal.
  dynamic "service_registries" {
    for_each = var.enable_functions ? [1] : []
    content {
      registry_arn = aws_service_discovery_service.api[0].arn
    }
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  lifecycle {
    # Releases register new revisions (new image) and roll the service; see the header comment.
    ignore_changes = [task_definition]
  }

  depends_on = [aws_lb_listener.http]
}

output "alb_arn" {
  value = aws_lb.this.arn
}

output "alb_dns_name" {
  value = aws_lb.this.dns_name
}

output "cluster_name" {
  value = aws_ecs_cluster.this.name
}

output "service_name" {
  value = aws_ecs_service.api.name
}

output "api_task_family" {
  value = aws_ecs_task_definition.api.family
}

output "migrate_task_family" {
  value = aws_ecs_task_definition.migrate.family
}

output "task_subnet_ids" {
  value = var.subnet_ids
}

output "task_security_group_id" {
  value = aws_security_group.tasks.id
}

output "log_group_migrate" {
  value = aws_cloudwatch_log_group.migrate.name
}
