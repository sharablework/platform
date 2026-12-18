output "state_bucket" {
  description = "Set as the TF_STATE_BUCKET repository variable, and as `bucket` in backend.hcl files."
  value       = aws_s3_bucket.state.bucket
}

output "state_kms_key_arn" {
  value = aws_kms_key.state.arn
}

output "workload_boundary_arn" {
  description = "Every role a cell stack creates carries this boundary."
  value       = aws_iam_policy.workload_boundary.arn
}

output "github_variables" {
  description = "Repository variables for GitHub Actions (Settings → Secrets and variables → Actions → Variables)."
  value = {
    AWS_REGION       = var.region
    AWS_PLAN_ROLE    = aws_iam_role.plan.arn
    AWS_INFRA_ROLE   = aws_iam_role.infra.arn
    AWS_RELEASE_ROLE = aws_iam_role.release.arn
    TF_STATE_BUCKET  = aws_s3_bucket.state.bucket
    TF_STATE_KMS_KEY = aws_kms_key.state.arn
  }
}
