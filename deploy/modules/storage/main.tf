# The cell's KMS key and its blob bucket (spec §15.2): content-addressed files, imports and snapshots, versioned,
# encrypted with the cell key, reachable only over TLS. Per-workspace keys come with multi-tenant cells at scale.
# A dedicated cell can use a customer-managed key instead of its own (customer_kms_key_arn).

terraform {
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = ">= 6.0, < 7.0"
    }
  }
}

variable "name" {
  type = string
}

variable "force_destroy" {
  description = "Allow deleting the bucket with objects in it. Leave false outside throwaway cells."
  type        = bool
  default     = false
}

variable "customer_kms_key_arn" {
  description = <<-EOT
    A customer-managed KMS key for this cell (spec §15.1, dedicated cells), in the customer's account or this one.
    When set, the cell creates no key of its own and encrypts blobs, the database, secrets and stored credentials
    with this one; its key policy must allow this account (see the output customer_key_policy). Set it only when
    creating a cell: the database's key can't change afterwards.
  EOT
  type        = string
  default     = null
}

data "aws_caller_identity" "current" {}

locals {
  own_key = var.customer_kms_key_arn == null
  key_arn = local.own_key ? aws_kms_key.cell[0].arn : var.customer_kms_key_arn
}

resource "aws_kms_key" "cell" {
  count                   = local.own_key ? 1 : 0
  description             = "${var.name} cell key (blobs, secrets, database)"
  enable_key_rotation     = true
  deletion_window_in_days = 30
}

resource "aws_kms_alias" "cell" {
  count         = local.own_key ? 1 : 0
  name          = "alias/${var.name}"
  target_key_id = aws_kms_key.cell[0].key_id
}

# The key was created before it became optional: keep it where it is.
moved {
  from = aws_kms_key.cell
  to   = aws_kms_key.cell[0]
}

moved {
  from = aws_kms_alias.cell
  to   = aws_kms_alias.cell[0]
}

# What the customer adds to their key's policy so this cell can use it: the account's roles (narrowed further by
# their own IAM policies) encrypt and decrypt, and AWS services the cell uses (RDS, Secrets Manager, S3) get grants.
data "aws_iam_policy_document" "customer_key" {
  statement {
    sid = "SharableCellUse"
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
    actions   = ["kms:Encrypt", "kms:Decrypt", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:DescribeKey"]
    resources = ["*"]
  }
  statement {
    sid = "SharableCellServiceGrants"
    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"]
    }
    actions   = ["kms:CreateGrant", "kms:ListGrants", "kms:RevokeGrant"]
    resources = ["*"]
    condition {
      test     = "Bool"
      variable = "kms:GrantIsForAWSResource"
      values   = ["true"]
    }
  }
}

resource "aws_s3_bucket" "blobs" {
  bucket        = "${var.name}-blobs-${data.aws_caller_identity.current.account_id}"
  force_destroy = var.force_destroy
}

resource "aws_s3_bucket_versioning" "blobs" {
  bucket = aws_s3_bucket.blobs.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "blobs" {
  bucket = aws_s3_bucket.blobs.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = local.key_arn
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_public_access_block" "blobs" {
  bucket                  = aws_s3_bucket.blobs.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "blobs" {
  bucket = aws_s3_bucket.blobs.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "blobs" {
  bucket = aws_s3_bucket.blobs.id
  rule {
    id     = "expire-noncurrent"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 30
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
  rule {
    id     = "expire-ephemeral-builds"
    status = "Enabled"
    filter {
      prefix = "builds/"
    }
    expiration {
      days = 1
    }
    noncurrent_version_expiration {
      noncurrent_days = 1
    }
  }
  rule {
    id     = "expire-ephemeral-long-runs"
    status = "Enabled"
    filter {
      prefix = "long-runs/"
    }
    expiration {
      days = 1
    }
    noncurrent_version_expiration {
      noncurrent_days = 1
    }
  }
}

data "aws_iam_policy_document" "blobs" {
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.blobs.arn, "${aws_s3_bucket.blobs.arn}/*"]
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

resource "aws_s3_bucket_policy" "blobs" {
  bucket     = aws_s3_bucket.blobs.id
  policy     = data.aws_iam_policy_document.blobs.json
  depends_on = [aws_s3_bucket_public_access_block.blobs]
}

output "kms_key_arn" {
  value = local.key_arn
}

output "customer_managed_key" {
  value = !local.own_key
}

output "customer_key_policy" {
  description = "Statements to add to the customer-managed key's policy (JSON), for this cell's account."
  value       = data.aws_iam_policy_document.customer_key.json
}

output "blobs_bucket" {
  value = aws_s3_bucket.blobs.bucket
}

output "blobs_bucket_arn" {
  value = aws_s3_bucket.blobs.arn
}
