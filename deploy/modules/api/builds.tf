# Customer code builds (spec §9.8): a CodeBuild project the API starts for each publish of an app with code. The build
# runs the API's own image (`node dist/api/build-runner.mjs`), so it type checks and bundles exactly as the API does.
# Its role reaches only `builds/` in the blobs bucket and its own logs. It has no database access, no secrets and
# runs in no VPC. CodeArtifact is its npm proxy, for when customer code may use npm packages: nothing installs
# packages yet.
#
# Off until `enable_builds` is set. Without it, the API builds in its own process; the build never runs the code.

variable "enable_builds" {
  description = "Build customer code in CodeBuild instead of in the API's process (spec §9.8)."
  type        = bool
  default     = false
}

variable "ecr_repository_arn" {
  description = "The API image's repository, which builds pull from."
  type        = string
  default     = ""
}

locals {
  builds_project = "${var.name}-builds"
}

resource "aws_cloudwatch_log_group" "builds" {
  count             = var.enable_builds ? 1 : 0
  name              = "/sharable/${trimprefix(var.name, "sharable-")}/builds"
  retention_in_days = var.log_retention_days
}

resource "aws_codeartifact_domain" "this" {
  count  = var.enable_builds ? 1 : 0
  domain = var.name
}

resource "aws_codeartifact_repository" "npm_store" {
  count      = var.enable_builds ? 1 : 0
  repository = "npm-store"
  domain     = aws_codeartifact_domain.this[0].domain
  external_connections {
    external_connection_name = "public:npmjs"
  }
}

resource "aws_codeartifact_repository" "npm" {
  count       = var.enable_builds ? 1 : 0
  repository  = "npm"
  description = "The npm proxy customer builds use."
  domain      = aws_codeartifact_domain.this[0].domain
  upstream {
    repository_name = aws_codeartifact_repository.npm_store[0].repository
  }
}

data "aws_iam_policy_document" "codebuild_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["codebuild.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "builds" {
  count                = var.enable_builds ? 1 : 0
  name                 = "${var.name}-builds"
  assume_role_policy   = data.aws_iam_policy_document.codebuild_trust.json
  permissions_boundary = var.permissions_boundary_arn
}

data "aws_iam_policy_document" "builds" {
  count = var.enable_builds ? 1 : 0
  statement {
    sid       = "BuildFiles"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${var.blobs_bucket_arn}/builds/*"]
  }
  statement {
    sid       = "BucketKey"
    actions   = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"]
    resources = [var.kms_key_arn]
  }
  statement {
    sid       = "Logs"
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.builds[0].arn}:*"]
  }
  statement {
    sid       = "PullImage"
    actions   = ["ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"]
    resources = [var.ecr_repository_arn]
  }
  statement {
    sid       = "EcrToken"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }
  statement {
    sid       = "NpmProxy"
    actions   = ["codeartifact:GetAuthorizationToken", "codeartifact:GetRepositoryEndpoint", "codeartifact:ReadFromRepository"]
    resources = ["*"]
  }
  statement {
    sid       = "NpmProxyToken"
    actions   = ["sts:GetServiceBearerToken"]
    resources = ["*"]
    condition {
      test     = "StringEquals"
      variable = "sts:AWSServiceName"
      values   = ["codeartifact.amazonaws.com"]
    }
  }
}

resource "aws_iam_role_policy" "builds" {
  count  = var.enable_builds ? 1 : 0
  name   = "builds"
  role   = aws_iam_role.builds[0].id
  policy = data.aws_iam_policy_document.builds[0].json
}

resource "aws_codebuild_project" "builds" {
  count         = var.enable_builds ? 1 : 0
  name          = local.builds_project
  description   = "Type checks and bundles customer code (spec §9.8)."
  service_role  = aws_iam_role.builds[0].arn
  build_timeout = 15

  source {
    type      = "NO_SOURCE"
    buildspec = <<-YAML
      version: 0.2
      phases:
        build:
          commands:
            - cd /app && node --enable-source-maps dist/api/build-runner.mjs
    YAML
  }

  artifacts {
    type = "NO_ARTIFACTS"
  }

  environment {
    compute_type                = "BUILD_GENERAL1_MEDIUM"
    type                        = var.cpu_architecture == "ARM64" ? "ARM_CONTAINER" : "LINUX_CONTAINER"
    image                       = var.image
    image_pull_credentials_type = "SERVICE_ROLE"
    environment_variable {
      name  = "SHARABLE_BLOBS_BUCKET"
      value = var.blobs_bucket
    }
    environment_variable {
      name  = "NODE_ENV"
      value = "production"
    }
  }

  logs_config {
    cloudwatch_logs {
      group_name = aws_cloudwatch_log_group.builds[0].name
    }
  }
}

# The API starts builds and reads their status.
data "aws_iam_policy_document" "task_builds" {
  count = var.enable_builds ? 1 : 0
  statement {
    sid       = "StartBuilds"
    actions   = ["codebuild:StartBuild", "codebuild:BatchGetBuilds"]
    resources = [aws_codebuild_project.builds[0].arn]
  }
}

resource "aws_iam_role_policy" "task_builds" {
  count  = var.enable_builds ? 1 : 0
  name   = "builds"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task_builds[0].json
}

output "builds_project" {
  value = var.enable_builds ? local.builds_project : null
}
