# One-time account bootstrap (spec §15.4). A person applies this stack from a workstation with administrator
# credentials; GitHub Actions never does. It creates:
#   - the S3 bucket and KMS key that hold every stack's state (native S3 locking, no DynamoDB);
#   - the GitHub OIDC provider and one role per workflow, each limited to what that workflow does;
#   - the permission boundary that every role the infrastructure workflow creates must carry.
# See deploy/README.md for the first-run steps (local state first, then migrate into the bucket).

terraform {
  required_version = ">= 1.10.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.0, < 7.0"
    }
  }
  # Partial configuration: `tofu init -backend-config=backend.hcl` (see README). For the very first apply, before the
  # bucket exists, a `backend_override.tf` switches to local state.
  backend "s3" {}
}

provider "aws" {
  region = var.region
  default_tags {
    tags = {
      Project = "sharable"
      Stack   = "bootstrap"
    }
  }
}

data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

locals {
  account_id = data.aws_caller_identity.current.account_id
  partition  = data.aws_partition.current.partition
  # The repository as GitHub names it in the OIDC subject: owner/name, or owner@id/name@id (var.github_ids).
  repo = var.github_ids == null ? var.github_repository : format(
    "%s@%d/%s@%d",
    split("/", var.github_repository)[0], var.github_ids.owner,
    split("/", var.github_repository)[1], var.github_ids.repository,
  )
  # The state bucket name is fixed per account, so workflows can derive it.
  state_bucket = "sharable-tofu-state-${local.account_id}"
}

# ---------------------------------------------------------------------------------------------------------------------
# State

resource "aws_kms_key" "state" {
  description             = "Sharable OpenTofu state"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "state" {
  name          = "alias/sharable-tofu-state"
  target_key_id = aws_kms_key.state.key_id
}

resource "aws_s3_bucket" "state" {
  bucket = local.state_bucket
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_versioning" "state" {
  bucket = aws_s3_bucket.state.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.state.arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_public_access_block" "state" {
  bucket                  = aws_s3_bucket.state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "state" {
  bucket = aws_s3_bucket.state.id
  rule {
    id     = "expire-old-state-versions"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 90
    }
  }
}

data "aws_iam_policy_document" "state_bucket" {
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.state.arn, "${aws_s3_bucket.state.arn}/*"]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "state" {
  bucket = aws_s3_bucket.state.id
  policy = data.aws_iam_policy_document.state_bucket.json
}

# ---------------------------------------------------------------------------------------------------------------------
# GitHub OIDC

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

# Who may assume a role: this repository only, from the given subjects (pull requests, main, an environment).
data "aws_iam_policy_document" "github_trust" {
  for_each = {
    plan    = ["repo:${local.repo}:pull_request", "repo:${local.repo}:ref:refs/heads/main"]
    infra   = [for env in var.environments : "repo:${local.repo}:environment:${env}"]
    release = [for env in var.environments : "repo:${local.repo}:environment:${env}"]
  }
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values   = each.value
    }
  }
}

# Every workflow reads and writes state (writes include the lock file).
data "aws_iam_policy_document" "state_access" {
  statement {
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.state.arn]
  }
  statement {
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.state.arn}/*"]
  }
  statement {
    actions   = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey", "kms:DescribeKey"]
    resources = [aws_kms_key.state.arn]
  }
}

resource "aws_iam_policy" "state_access" {
  name   = "sharable-tofu-state-access"
  policy = data.aws_iam_policy_document.state_access.json
}

# --- plan: read-only, for pull requests ------------------------------------------------------------------------------

resource "aws_iam_role" "plan" {
  name                 = "sharable-github-plan"
  assume_role_policy   = data.aws_iam_policy_document.github_trust["plan"].json
  max_session_duration = 3600
}

resource "aws_iam_role_policy_attachment" "plan_readonly" {
  role       = aws_iam_role.plan.name
  policy_arn = "arn:${local.partition}:iam::aws:policy/ReadOnlyAccess"
}

resource "aws_iam_role_policy_attachment" "plan_state" {
  role       = aws_iam_role.plan.name
  policy_arn = aws_iam_policy.state_access.arn
}

# Note: the PR plan role deliberately has no secretsmanager:GetSecretValue or kms:Decrypt on cell secrets so pull
# requests can never read live credentials.

# --- workload boundary: the most any role created by the infrastructure workflow may do -------------------------------

data "aws_iam_policy_document" "workload_boundary" {
  statement {
    sid = "PlatformServices"
    actions = [
      "logs:*",
      "cloudwatch:PutMetricData",
      "xray:PutTraceSegments",
      "xray:PutTelemetryRecords",
      "ecr:GetAuthorizationToken",
      "ecr:BatchCheckLayerAvailability",
      "ecr:GetDownloadUrlForLayer",
      "ecr:BatchGetImage",
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:ListBucket",
      "s3:GetBucketLocation",
      "kms:Encrypt",
      "kms:Decrypt",
      "kms:GenerateDataKey",
      "kms:DescribeKey",
      "secretsmanager:GetSecretValue",
      "ssm:GetParameter",
      "ssm:GetParameters",
      "bedrock-mantle:CreateInference",
      "bedrock:InvokeModel",
      "bedrock:InvokeModelWithResponseStream",
      "ssmmessages:CreateControlChannel",
      "ssmmessages:CreateDataChannel",
      "ssmmessages:OpenControlChannel",
      "ssmmessages:OpenDataChannel",
    ]
    resources = ["*"]
  }
  # App automations on Lambda (§9.7): the API deploys and invokes them and passes their role; the functions' role
  # attaches them to the VPC. Each role's own policy narrows these to `sw-*` functions and the one role.
  statement {
    sid = "Functions"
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
      "iam:PassRole",
      "ec2:CreateNetworkInterface",
      "ec2:DescribeNetworkInterfaces",
      "ec2:DeleteNetworkInterface",
      "ec2:AssignPrivateIpAddresses",
      "ec2:UnassignPrivateIpAddresses",
      "ec2:DescribeSecurityGroups",
      "ec2:DescribeSubnets",
      "ec2:DescribeVpcs",
    ]
    resources = ["*"]
  }
  # Customer code builds (§9.8): the API starts CodeBuild builds; the build role reads the npm proxy. Each role's own
  # policy narrows these to the one project and domain.
  statement {
    sid = "Builds"
    actions = [
      "codebuild:StartBuild",
      "codebuild:BatchGetBuilds",
      "codeartifact:GetAuthorizationToken",
      "codeartifact:GetRepositoryEndpoint",
      "codeartifact:ReadFromRepository",
      "sts:GetServiceBearerToken",
    ]
    resources = ["*"]
  }
  # Long-running automations (§9.7): the API runs, watches and stops Fargate tasks of the runner family and reads
  # their logs. Its own policy narrows these to that family, the cell's cluster and the runner's log group.
  statement {
    sid       = "LongRuns"
    actions   = ["ecs:RunTask", "ecs:DescribeTasks", "ecs:StopTask", "logs:GetLogEvents", "s3:DeleteObject"]
    resources = ["*"]
  }
  # Customer site domains (§15.2): the API adds and removes CloudFront distribution tenants, each with a
  # CloudFront-managed certificate. Its own policy narrows these to the cell's sites distribution.
  statement {
    sid = "SiteDomains"
    actions = [
      "cloudfront:CreateDistributionTenant",
      "cloudfront:GetDistributionTenant",
      "cloudfront:GetDistributionTenantByDomain",
      "cloudfront:UpdateDistributionTenant",
      "cloudfront:DeleteDistributionTenant",
      "cloudfront:GetManagedCertificateDetails",
      "cloudfront:VerifyDnsConfiguration",
      "acm:RequestCertificate",
      "acm:DescribeCertificate",
    ]
    resources = ["*"]
  }
  # Transactional email on Amazon SES (§11.6.4): the API sends sign-in links, codes and invitations from the cell's
  # verified address. Its own policy pins ses:FromAddress to that address and this cell's region and configuration set.
  statement {
    sid       = "Mail"
    actions   = ["ses:SendEmail"]
    resources = ["*"]
  }
}

resource "aws_iam_policy" "workload_boundary" {
  name   = "sharable-workload-boundary"
  policy = data.aws_iam_policy_document.workload_boundary.json
}

# --- infra: applies the cell stacks -----------------------------------------------------------------------------------

resource "aws_iam_role" "infra" {
  name                 = "sharable-github-infra"
  assume_role_policy   = data.aws_iam_policy_document.github_trust["infra"].json
  max_session_duration = 7200
}

# Everything except IAM, Organizations and account settings.
resource "aws_iam_role_policy_attachment" "infra_poweruser" {
  role       = aws_iam_role.infra.name
  policy_arn = "arn:${local.partition}:iam::aws:policy/PowerUserAccess"
}

resource "aws_iam_role_policy_attachment" "infra_state" {
  role       = aws_iam_role.infra.name
  policy_arn = aws_iam_policy.state_access.arn
}

# IAM only for `sharable-*` roles and policies, and every role it creates carries the workload boundary.
data "aws_iam_policy_document" "infra_iam" {
  statement {
    sid = "ManageWorkloadRoles"
    actions = [
      "iam:CreateRole",
      "iam:PutRolePermissionsBoundary",
    ]
    resources = ["arn:${local.partition}:iam::${local.account_id}:role/sharable-*"]
    condition {
      test     = "StringEquals"
      variable = "iam:PermissionsBoundary"
      values   = [aws_iam_policy.workload_boundary.arn]
    }
  }
  statement {
    sid = "UpdateWorkloadRoles"
    actions = [
      "iam:GetRole",
      "iam:UpdateRole",
      "iam:UpdateAssumeRolePolicy",
      "iam:DeleteRole",
      "iam:TagRole",
      "iam:UntagRole",
      "iam:ListRoleTags",
      "iam:PutRolePolicy",
      "iam:GetRolePolicy",
      "iam:DeleteRolePolicy",
      "iam:ListRolePolicies",
      "iam:AttachRolePolicy",
      "iam:DetachRolePolicy",
      "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole",
      "iam:PassRole",
    ]
    resources = ["arn:${local.partition}:iam::${local.account_id}:role/sharable-*"]
  }
  statement {
    sid = "ManageWorkloadPolicies"
    actions = [
      "iam:CreatePolicy",
      "iam:DeletePolicy",
      "iam:GetPolicy",
      "iam:GetPolicyVersion",
      "iam:ListPolicyVersions",
      "iam:CreatePolicyVersion",
      "iam:DeletePolicyVersion",
      "iam:TagPolicy",
      "iam:UntagPolicy",
    ]
    resources = ["arn:${local.partition}:iam::${local.account_id}:policy/sharable-app-*"]
  }
  statement {
    sid       = "ServiceLinkedRoles"
    actions   = ["iam:CreateServiceLinkedRole"]
    resources = ["*"]
  }
  # The bootstrap's own roles and boundary are out of reach, so the workflow can't widen its own access.
  statement {
    sid    = "ProtectBootstrap"
    effect = "Deny"
    actions = [
      "iam:*",
    ]
    resources = [
      "arn:${local.partition}:iam::${local.account_id}:role/sharable-github-*",
      aws_iam_policy.workload_boundary.arn,
      aws_iam_policy.state_access.arn,
    ]
  }
  statement {
    sid       = "ProtectState"
    effect    = "Deny"
    actions   = ["s3:DeleteBucket", "s3:PutBucketPolicy", "s3:DeleteBucketPolicy", "s3:PutLifecycleConfiguration"]
    resources = [aws_s3_bucket.state.arn]
  }
}

resource "aws_iam_role_policy" "infra_iam" {
  name   = "workload-iam"
  role   = aws_iam_role.infra.id
  policy = data.aws_iam_policy_document.infra_iam.json
}

# --- release: ships a new build of the platform to a cell -------------------------------------------------------------

resource "aws_iam_role" "release" {
  name                 = "sharable-github-release"
  assume_role_policy   = data.aws_iam_policy_document.github_trust["release"].json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "release" {
  statement {
    sid       = "ReadCellParameters"
    actions   = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"]
    resources = ["arn:${local.partition}:ssm:${var.region}:${local.account_id}:parameter/sharable/*"]
  }
  statement {
    sid       = "PushImages"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }
  statement {
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:CompleteLayerUpload",
      "ecr:DescribeImages",
      "ecr:GetDownloadUrlForLayer",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
    ]
    resources = ["arn:${local.partition}:ecr:${var.region}:${local.account_id}:repository/sharable-*"]
  }
  statement {
    sid = "DeployService"
    actions = [
      "ecs:DescribeTaskDefinition",
      "ecs:RegisterTaskDefinition",
      "ecs:DescribeServices",
      "ecs:UpdateService",
      "ecs:RunTask",
      "ecs:DescribeTasks",
      "ecs:TagResource",
    ]
    resources = ["*"]
  }
  statement {
    actions   = ["iam:PassRole"]
    resources = ["arn:${local.partition}:iam::${local.account_id}:role/sharable-*"]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
  statement {
    sid       = "CheckDatabase"
    actions   = ["rds:DescribeDBClusters"]
    resources = ["arn:${local.partition}:rds:${var.region}:${local.account_id}:cluster:sharable-*"]
  }
  statement {
    sid       = "MigrationLogs"
    actions   = ["logs:GetLogEvents", "logs:FilterLogEvents"]
    resources = ["arn:${local.partition}:logs:${var.region}:${local.account_id}:log-group:/sharable/*"]
  }
  statement {
    sid       = "PublishWeb"
    actions   = ["s3:ListBucket", "s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["arn:${local.partition}:s3:::sharable-*-web-*", "arn:${local.partition}:s3:::sharable-*-web-*/*"]
  }
  statement {
    actions   = ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation"]
    resources = ["arn:${local.partition}:cloudfront::${local.account_id}:distribution/*"]
    condition {
      test     = "StringEquals"
      variable = "aws:ResourceTag/Project"
      values   = ["sharable"]
    }
  }
}

resource "aws_iam_role_policy" "release" {
  name   = "release"
  role   = aws_iam_role.release.id
  policy = data.aws_iam_policy_document.release.json
}
