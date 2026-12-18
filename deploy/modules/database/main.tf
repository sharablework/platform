# Aurora PostgreSQL Serverless v2 (spec §15.2). RDS keeps the owner password in Secrets Manager (only the migration
# task reads it); the API connects as the app role, whose password lives in its own secret. TLS is required, and
# point-in-time recovery covers the RPO in §3.4.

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
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_ids" {
  type = list(string)
}

variable "kms_key_arn" {
  type = string
}

variable "engine_major_version" {
  type    = string
  default = "17"
}

variable "min_capacity" {
  description = "Minimum Aurora capacity units. 0 lets an idle dev cell pause (the first request after a pause waits ~15 s)."
  type        = number
  default     = 0
}

variable "max_capacity" {
  type    = number
  default = 4
}

variable "seconds_until_auto_pause" {
  type    = number
  default = 1800
}

variable "instance_count" {
  description = "Writer plus readers. Use 2 or more in prod for a failover target in another zone."
  type        = number
  default     = 1
}

variable "backup_retention_days" {
  type    = number
  default = 7
}

variable "deletion_protection" {
  type    = bool
  default = true
}

variable "database_name" {
  type    = string
  default = "sharable"
}

data "aws_rds_engine_version" "postgres" {
  engine  = "aurora-postgresql"
  version = var.engine_major_version
  latest  = true
}

resource "aws_db_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.subnet_ids
}

# A security group description allows only a-zA-Z0-9, spaces and ._-:/()#,@[]+=&;{}!$* (no apostrophes).
resource "aws_security_group" "db" {
  name        = "${var.name}-db"
  description = "Aurora: Postgres from the API tasks of this cell only"
  vpc_id      = var.vpc_id
}

resource "aws_rds_cluster_parameter_group" "this" {
  name   = var.name
  family = "aurora-postgresql${var.engine_major_version}"
  parameter {
    name  = "rds.force_ssl"
    value = "1"
    # AWS records this as pending-reboot; saying so here stops every plan showing it as a change.
    apply_method = "pending-reboot"
  }
  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }
}

resource "aws_rds_cluster" "this" {
  cluster_identifier                  = var.name
  engine                              = "aurora-postgresql"
  engine_mode                         = "provisioned"
  engine_version                      = data.aws_rds_engine_version.postgres.version_actual
  database_name                       = var.database_name
  master_username                     = "sharable_owner"
  manage_master_user_password         = true
  master_user_secret_kms_key_id       = var.kms_key_arn
  db_subnet_group_name                = aws_db_subnet_group.this.name
  vpc_security_group_ids              = [aws_security_group.db.id]
  db_cluster_parameter_group_name     = aws_rds_cluster_parameter_group.this.name
  storage_encrypted                   = true
  kms_key_id                          = var.kms_key_arn
  backup_retention_period             = var.backup_retention_days
  preferred_backup_window             = "07:00-08:00"
  copy_tags_to_snapshot               = true
  deletion_protection                 = var.deletion_protection
  skip_final_snapshot                 = false
  final_snapshot_identifier           = "${var.name}-final"
  iam_database_authentication_enabled = false
  enabled_cloudwatch_logs_exports     = ["postgresql"]

  serverlessv2_scaling_configuration {
    min_capacity             = var.min_capacity
    max_capacity             = var.max_capacity
    seconds_until_auto_pause = var.min_capacity == 0 ? var.seconds_until_auto_pause : null
  }

  lifecycle {
    # Minor versions upgrade in the maintenance window; a major upgrade is a deliberate change made by a person.
    ignore_changes = [engine_version]
  }
}

resource "aws_rds_cluster_instance" "this" {
  count                        = var.instance_count
  identifier                   = "${var.name}-${count.index}"
  cluster_identifier           = aws_rds_cluster.this.id
  instance_class               = "db.serverless"
  engine                       = aws_rds_cluster.this.engine
  engine_version               = aws_rds_cluster.this.engine_version
  db_subnet_group_name         = aws_db_subnet_group.this.name
  auto_minor_version_upgrade   = true
  performance_insights_enabled = false
  lifecycle {
    ignore_changes = [engine_version]
  }
}

# The app role's password; the migration creates the role with it, the API connects with it.
resource "random_password" "app" {
  length  = 40
  special = false
}

resource "aws_secretsmanager_secret" "app_password" {
  name                    = "sharable/${trimprefix(var.name, "sharable-")}/db-app-password"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret_version" "app_password" {
  secret_id     = aws_secretsmanager_secret.app_password.id
  secret_string = random_password.app.result
}

output "cluster_identifier" {
  value = aws_rds_cluster.this.cluster_identifier
}

output "endpoint" {
  value = aws_rds_cluster.this.endpoint
}

output "port" {
  value = aws_rds_cluster.this.port
}

output "database_name" {
  value = aws_rds_cluster.this.database_name
}

output "security_group_id" {
  value = aws_security_group.db.id
}

output "master_secret_arn" {
  description = "RDS-managed secret with the owner's username and password (JSON keys `username`, `password`)."
  value       = aws_rds_cluster.this.master_user_secret[0].secret_arn
}

output "app_password_secret_arn" {
  value = aws_secretsmanager_secret.app_password.arn
}
