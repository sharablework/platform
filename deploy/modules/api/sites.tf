# Customer site domains (§15.2): when the cell has a sites distribution, the API adds a CloudFront distribution
# tenant per customer domain, and may touch only that distribution's tenants.

variable "sites" {
  description = "The cell's sites distribution (from the web module), or null when site domains are off."
  type = object({
    distribution_id     = string
    distribution_arn    = string
    connection_group_id = string
    cname_target        = string
  })
  default = null
}

locals {
  sites_environment = var.sites == null ? [] : [
    { name = "SHARABLE_SITES_DISTRIBUTION_ID", value = var.sites.distribution_id },
    { name = "SHARABLE_SITES_CONNECTION_GROUP_ID", value = var.sites.connection_group_id },
    { name = "SHARABLE_SITES_CNAME_TARGET", value = var.sites.cname_target },
  ]
}

data "aws_iam_policy_document" "task_sites" {
  count = var.sites == null ? 0 : 1
  statement {
    sid = "DistributionTenants"
    actions = [
      "cloudfront:CreateDistributionTenant",
      "cloudfront:GetDistributionTenant",
      "cloudfront:GetDistributionTenantByDomain",
      "cloudfront:UpdateDistributionTenant",
      "cloudfront:DeleteDistributionTenant",
      "cloudfront:GetManagedCertificateDetails",
      "cloudfront:VerifyDnsConfiguration",
    ]
    resources = [
      var.sites.distribution_arn,
      "arn:${local.partition}:cloudfront::${data.aws_caller_identity.current.account_id}:distribution-tenant/*",
      "arn:${local.partition}:cloudfront::${data.aws_caller_identity.current.account_id}:connection-group/${var.sites.connection_group_id}",
    ]
  }
  statement {
    sid       = "ManagedCertificates"
    actions   = ["acm:RequestCertificate", "acm:DescribeCertificate"]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "task_sites" {
  count  = var.sites == null ? 0 : 1
  name   = "sites"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task_sites[0].json
}
