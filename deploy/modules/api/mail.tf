# Transactional email on Amazon SES (§11.6.4): sign-in links, 6-digit codes, invitations and access requests.
# Off until `mail_from` is set; without it, the cloud host falls back to the in-memory log-only outbox.
#
# When `mail_hosted_zone_id` is also given, OpenTofu verifies the sender's domain in SES with Easy DKIM and sets up a
# custom MAIL FROM subdomain (`mail.<domain>`) with MX and SPF records so DKIM and SPF both pass DMARC alignment without
# touching apex MX/SPF records on a parent domain.

variable "mail_from" {
  description = "Verified SES sender address (e.g. no-reply@app.example.com). Empty leaves SES off (log-only outbox)."
  type        = string
  default     = ""
  validation {
    condition     = var.mail_from == "" || can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", var.mail_from))
    error_message = "mail_from must be empty or an email address (user@domain)."
  }
}

variable "mail_hosted_zone_id" {
  description = "Route 53 hosted zone for the mail_from domain, to publish DKIM and MAIL FROM DNS records automatically. Leave null to verify DNS outside this stack."
  type        = string
  default     = null
}

locals {
  mail_enabled = var.mail_from != ""
  mail_domain  = local.mail_enabled ? split("@", var.mail_from)[1] : ""
  mail_dns     = local.mail_enabled && var.mail_hosted_zone_id != null && var.mail_hosted_zone_id != ""
}

resource "aws_sesv2_configuration_set" "mail" {
  count                  = local.mail_enabled ? 1 : 0
  configuration_set_name = var.name

  reputation_options {
    reputation_metrics_enabled = true
  }

  sending_options {
    sending_enabled = true
  }

  suppression_options {
    suppressed_reasons = ["BOUNCE", "COMPLAINT"]
  }
}

resource "aws_sesv2_email_identity" "mail" {
  count                  = local.mail_enabled ? 1 : 0
  email_identity         = local.mail_domain
  configuration_set_name = aws_sesv2_configuration_set.mail[0].configuration_set_name
}

# Easy DKIM publishes three CNAME records; `count = 3` keeps the plan determinable before the tokens exist.
resource "aws_route53_record" "mail_dkim" {
  count           = local.mail_dns ? 3 : 0
  zone_id         = var.mail_hosted_zone_id
  name            = "${aws_sesv2_email_identity.mail[0].dkim_signing_attributes[0].tokens[count.index]}._domainkey.${local.mail_domain}"
  type            = "CNAME"
  ttl             = 600
  records         = ["${aws_sesv2_email_identity.mail[0].dkim_signing_attributes[0].tokens[count.index]}.dkim.amazonses.com"]
  allow_overwrite = true
}

resource "aws_sesv2_email_identity_mail_from_attributes" "mail" {
  count                  = local.mail_dns ? 1 : 0
  email_identity         = aws_sesv2_email_identity.mail[0].email_identity
  mail_from_domain       = "mail.${local.mail_domain}"
  behavior_on_mx_failure = "USE_DEFAULT_VALUE"
}

resource "aws_route53_record" "mail_from_mx" {
  count           = local.mail_dns ? 1 : 0
  zone_id         = var.mail_hosted_zone_id
  name            = aws_sesv2_email_identity_mail_from_attributes.mail[0].mail_from_domain
  type            = "MX"
  ttl             = 600
  records         = ["10 feedback-smtp.${local.region}.amazonses.com"]
  allow_overwrite = true
}

resource "aws_route53_record" "mail_from_spf" {
  count           = local.mail_dns ? 1 : 0
  zone_id         = var.mail_hosted_zone_id
  name            = aws_sesv2_email_identity_mail_from_attributes.mail[0].mail_from_domain
  type            = "TXT"
  ttl             = 600
  records         = ["v=spf1 include:amazonses.com ~all"]
  allow_overwrite = true
}

locals {
  mail_environment = local.mail_enabled ? [
    { name = "SHARABLE_MAIL_FROM", value = var.mail_from },
    { name = "SHARABLE_MAIL_CONFIGURATION_SET", value = aws_sesv2_configuration_set.mail[0].configuration_set_name },
  ] : []
}

# Scoped to this cell's region and configuration set, and pinned to the single configured From address.
data "aws_iam_policy_document" "task_mail" {
  count = local.mail_enabled ? 1 : 0
  statement {
    sid     = "SendEmail"
    actions = ["ses:SendEmail"]
    resources = [
      "arn:${local.partition}:ses:${local.region}:${data.aws_caller_identity.current.account_id}:identity/*",
      aws_sesv2_configuration_set.mail[0].arn,
    ]
    condition {
      test     = "StringEquals"
      variable = "ses:FromAddress"
      values   = [var.mail_from]
    }
  }
}

resource "aws_iam_role_policy" "task_mail" {
  count  = local.mail_enabled ? 1 : 0
  name   = "mail"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task_mail[0].json
}

output "mail_from" {
  value = local.mail_enabled ? var.mail_from : null
}

output "mail_dkim_tokens" {
  value = local.mail_enabled ? aws_sesv2_email_identity.mail[0].dkim_signing_attributes[0].tokens : []
}
