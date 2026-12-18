# Long-running automations (§9.7, over 15 minutes): ECS Fargate tasks of the API's image running
# `node dist/api/long-runner.mjs`, in the functions' private subnets and security group, with no task role (no AWS
# permissions). Their code and payload arrive by signed links; their result is read from their log.
# Off until `enable_long_runs` (and `enable_functions`) are set.

variable "enable_long_runs" {
  description = "Run automations longer than 15 minutes on Fargate (spec §9.7). Needs enable_functions."
  type        = bool
  default     = false
}

locals {
  long_runs = var.enable_long_runs && var.enable_functions
}

resource "aws_cloudwatch_log_group" "long_runs" {
  count             = local.long_runs ? 1 : 0
  name              = "/sharable/${trimprefix(var.name, "sharable-")}/long-runs"
  retention_in_days = var.log_retention_days
}

# Pull the image and write the log: nothing else.
resource "aws_iam_role" "long_run_exec" {
  count                = local.long_runs ? 1 : 0
  name                 = "${var.name}-long-run-exec"
  assume_role_policy   = data.aws_iam_policy_document.ecs_tasks_trust.json
  permissions_boundary = var.permissions_boundary_arn
}

data "aws_iam_policy_document" "long_run_exec" {
  count = local.long_runs ? 1 : 0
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
    resources = ["${aws_cloudwatch_log_group.long_runs[0].arn}:*"]
  }
}

resource "aws_iam_role_policy" "long_run_exec" {
  count  = local.long_runs ? 1 : 0
  name   = "long-run-exec"
  role   = aws_iam_role.long_run_exec[0].id
  policy = data.aws_iam_policy_document.long_run_exec[0].json
}

resource "aws_ecs_task_definition" "long_run" {
  count                    = local.long_runs ? 1 : 0
  family                   = "${var.name}-long-run"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 1024
  memory                   = 4096
  execution_role_arn       = aws_iam_role.long_run_exec[0].arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = var.cpu_architecture
  }
  container_definitions = jsonencode([
    {
      name      = "runner"
      image     = var.image
      essential = true
      command   = ["node", "dist/api/long-runner.mjs"]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.long_runs[0].name
          awslogs-region        = local.region
          awslogs-stream-prefix = "run"
        }
      }
    }
  ])
  # The release workflow registers new revisions with each new image.
  lifecycle {
    ignore_changes = [container_definitions]
  }
}

locals {
  long_runs_environment = local.long_runs ? [
    { name = "SHARABLE_LONG_RUN_TASK_FAMILY", value = aws_ecs_task_definition.long_run[0].family },
    { name = "SHARABLE_LONG_RUN_CLUSTER", value = aws_ecs_cluster.this.name },
    { name = "SHARABLE_LONG_RUN_LOG_GROUP", value = aws_cloudwatch_log_group.long_runs[0].name },
  ] : []
}

# The API starts, watches and stops these tasks, reads their logs, and keeps their inputs under long-runs/.
data "aws_iam_policy_document" "task_long_runs" {
  count = local.long_runs ? 1 : 0
  statement {
    sid       = "RunTasks"
    actions   = ["ecs:RunTask"]
    resources = ["arn:${local.partition}:ecs:${local.region}:${data.aws_caller_identity.current.account_id}:task-definition/${var.name}-long-run:*"]
  }
  statement {
    sid       = "WatchTasks"
    actions   = ["ecs:DescribeTasks", "ecs:StopTask"]
    resources = ["arn:${local.partition}:ecs:${local.region}:${data.aws_caller_identity.current.account_id}:task/${aws_ecs_cluster.this.name}/*"]
  }
  statement {
    sid       = "PassExecutionRole"
    actions   = ["iam:PassRole"]
    resources = [aws_iam_role.long_run_exec[0].arn]
  }
  statement {
    sid       = "ReadLogs"
    actions   = ["logs:GetLogEvents"]
    resources = ["${aws_cloudwatch_log_group.long_runs[0].arn}:*"]
  }
  statement {
    sid       = "Inputs"
    actions   = ["s3:DeleteObject"]
    resources = ["${var.blobs_bucket_arn}/long-runs/*"]
  }
}

resource "aws_iam_role_policy" "task_long_runs" {
  count  = local.long_runs ? 1 : 0
  name   = "long-runs"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task_long_runs[0].json
}

output "long_run_task_family" {
  value = local.long_runs ? aws_ecs_task_definition.long_run[0].family : ""
}
