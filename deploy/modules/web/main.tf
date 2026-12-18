# The cell's front door (spec §15.2, §15.3): one CloudFront distribution on one origin, so the Studio, App Runtime,
# APIs, MCP and OAuth share cookies and need no CORS.
#   - default        → S3 (the built web app); paths without a file extension get index.html (client routing)
#   - /api/*, /mcp*, /.well-known/* → the internal ALB through a CloudFront VPC origin, never cached
# A viewer-request function stamps the viewer's IP on API requests, overwriting anything the client sent.
# Without a domain the cell answers on its cloudfront.net name; with one, on app.<domain> with an ACM certificate.
# WAF (IP reputation, known bad inputs, a per-IP rate limit) guards both.

terraform {
  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = ">= 6.0, < 7.0"
      configuration_aliases = [aws.us_east_1]
    }
  }
}

variable "name" {
  type = string
}

variable "alb_arn" {
  type = string
}

variable "alb_dns_name" {
  type = string
}

variable "domain_name" {
  description = "Apex domain whose app.<domain> serves this cell, or null to use the cloudfront.net name."
  type        = string
  default     = null
}

variable "hosted_zone_id" {
  description = "Route 53 zone for domain_name (required when domain_name is set)."
  type        = string
  default     = null
}

variable "enable_waf" {
  type    = bool
  default = true
}

variable "rate_limit_per_5_minutes" {
  description = "Requests per client IP per 5 minutes before WAF blocks it."
  type        = number
  default     = 3000
}

variable "public_rate_limit_per_5_minutes" {
  description = "Requests per client IP per 5 minutes to public surfaces (app data, forms, web endpoints and app MCP called without signing in) before WAF blocks it; 0 leaves the rule out. The spec's 60 a minute is 300."
  type        = number
  default     = 0
}

variable "client_ip_header" {
  type    = string
  default = "x-sharable-client-ip"
}

variable "price_class" {
  type    = string
  default = "PriceClass_100"
}

variable "smoke_test_token" {
  description = "Optional shared token allowing CI smoke tests (`GET /api/health` and `GET /`) to bypass WAF IP reputation blocks on shared GitHub Actions runner IPs."
  type        = string
  default     = null
  sensitive   = true
}

data "aws_caller_identity" "current" {}

locals {
  host      = var.domain_name == null ? null : "app.${var.domain_name}"
  aliases   = local.host == null ? [] : [local.host]
  api_paths = ["/api/*", "/mcp*", "/.well-known/*"]
}

# ---------------------------------------------------------------------------------------------------------------------
# Static site bucket

resource "aws_s3_bucket" "web" {
  bucket = "${var.name}-web-${data.aws_caller_identity.current.account_id}"
}

resource "aws_s3_bucket_public_access_block" "web" {
  bucket                  = aws_s3_bucket.web.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "web" {
  bucket = aws_s3_bucket.web.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

# The built web app is public by nature (served to every visitor); SSE-S3 avoids a KMS grant for CloudFront.
#trivy:ignore:AVD-AWS-0132
resource "aws_s3_bucket_server_side_encryption_configuration" "web" {
  bucket = aws_s3_bucket.web.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_versioning" "web" {
  bucket = aws_s3_bucket.web.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "web" {
  bucket = aws_s3_bucket.web.id
  rule {
    id     = "expire-noncurrent"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 14
    }
  }
}

data "aws_iam_policy_document" "web" {
  statement {
    sid       = "CloudFrontRead"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.web.arn}/*"]
    principals {
      type        = "Service"
      identifiers = ["cloudfront.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "AWS:SourceArn"
      values = concat(
        [aws_cloudfront_distribution.this.arn],
        var.enable_site_domains ? [aws_cloudfront_multitenant_distribution.sites[0].arn] : [],
      )
    }
  }
  statement {
    sid       = "DenyInsecureTransport"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [aws_s3_bucket.web.arn, "${aws_s3_bucket.web.arn}/*"]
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

resource "aws_s3_bucket_policy" "web" {
  bucket     = aws_s3_bucket.web.id
  policy     = data.aws_iam_policy_document.web.json
  depends_on = [aws_s3_bucket_public_access_block.web]
}

resource "aws_cloudfront_origin_access_control" "web" {
  name                              = "${var.name}-web"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# ---------------------------------------------------------------------------------------------------------------------
# Edge functions

resource "aws_cloudfront_function" "spa" {
  name    = "${var.name}-spa"
  runtime = "cloudfront-js-2.0"
  publish = true
  comment = "Serve index.html for client-side routes"
  code    = <<-JS
    function handler(event) {
      var request = event.request;
      var last = request.uri.split('/').pop();
      if (last.indexOf('.') === -1) request.uri = '/index.html';
      return request;
    }
  JS
}

resource "aws_cloudfront_function" "client_ip" {
  name    = "${var.name}-client-ip"
  runtime = "cloudfront-js-2.0"
  publish = true
  comment = "Stamp the viewer IP on API requests"
  code    = <<-JS
    function handler(event) {
      var request = event.request;
      request.headers['${var.client_ip_header}'] = { value: event.viewer.ip };
      return request;
    }
  JS
}

# ---------------------------------------------------------------------------------------------------------------------
# Certificate and DNS (only with a domain)

resource "aws_acm_certificate" "app" {
  count             = local.host == null ? 0 : 1
  provider          = aws.us_east_1
  domain_name       = local.host
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "validation" {
  for_each = local.host == null ? {} : {
    for o in aws_acm_certificate.app[0].domain_validation_options : o.domain_name => o
  }
  zone_id         = var.hosted_zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "app" {
  count                   = local.host == null ? 0 : 1
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.app[0].arn
  validation_record_fqdns = [for r in aws_route53_record.validation : r.fqdn]
}

resource "aws_route53_record" "app" {
  for_each = local.host == null ? toset([]) : toset(["A", "AAAA"])
  zone_id  = var.hosted_zone_id
  name     = local.host
  type     = each.key
  alias {
    name                   = aws_cloudfront_distribution.this.domain_name
    zone_id                = aws_cloudfront_distribution.this.hosted_zone_id
    evaluate_target_health = false
  }
}

# ---------------------------------------------------------------------------------------------------------------------
# WAF

resource "aws_wafv2_web_acl" "this" {
  count    = var.enable_waf ? 1 : 0
  provider = aws.us_east_1
  name     = var.name
  scope    = "CLOUDFRONT"

  default_action {
    allow {}
  }

  # Allow CI smoke tests on `GET /api/health` and `GET /` when carrying the cell's smoke token so flagged shared
  # GitHub Actions runner IPs never fail a healthy deployment. Every other path stays behind full WAF protection.
  dynamic "rule" {
    for_each = var.smoke_test_token != null ? [1] : []
    content {
      name     = "ci-smoke-test"
      priority = 0
      action {
        allow {}
      }
      statement {
        and_statement {
          statement {
            byte_match_statement {
              search_string         = var.smoke_test_token
              positional_constraint = "EXACTLY"
              field_to_match {
                single_header {
                  name = "x-sharable-smoke-token"
                }
              }
              text_transformation {
                priority = 0
                type     = "NONE"
              }
            }
          }
          statement {
            byte_match_statement {
              search_string         = "GET"
              positional_constraint = "EXACTLY"
              field_to_match {
                method {}
              }
              text_transformation {
                priority = 0
                type     = "NONE"
              }
            }
          }
          statement {
            or_statement {
              statement {
                byte_match_statement {
                  search_string         = "/api/health"
                  positional_constraint = "EXACTLY"
                  field_to_match {
                    uri_path {}
                  }
                  text_transformation {
                    priority = 0
                    type     = "NONE"
                  }
                }
              }
              statement {
                byte_match_statement {
                  search_string         = "/"
                  positional_constraint = "EXACTLY"
                  field_to_match {
                    uri_path {}
                  }
                  text_transformation {
                    priority = 0
                    type     = "NONE"
                  }
                }
              }
            }
          }
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-ci-smoke-test"
        sampled_requests_enabled   = true
      }
    }
  }

  rule {
    name     = "ip-reputation"
    priority = 1
    override_action {
      none {}
    }
    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesAmazonIpReputationList"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name}-ip-reputation"
      sampled_requests_enabled   = true
    }
  }

  # Not the common rule set: its 8 KB body limit would block spreadsheet imports and package pushes.
  rule {
    name     = "known-bad-inputs"
    priority = 2
    override_action {
      none {}
    }
    statement {
      managed_rule_group_statement {
        vendor_name = "AWS"
        name        = "AWSManagedRulesKnownBadInputsRuleSet"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name}-known-bad-inputs"
      sampled_requests_enabled   = true
    }
  }

  rule {
    name     = "rate-per-ip"
    priority = 3
    action {
      block {}
    }
    statement {
      rate_based_statement {
        limit              = var.rate_limit_per_5_minutes
        aggregate_key_type = "IP"
      }
    }
    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "${var.name}-rate-per-ip"
      sampled_requests_enabled   = true
    }
  }

  # Public surfaces, called without a session or a token: a tighter limit per address (spec §10.7, §12).
  dynamic "rule" {
    for_each = var.public_rate_limit_per_5_minutes > 0 ? [1] : []
    content {
      name     = "rate-public-per-ip"
      priority = 4
      action {
        block {}
      }
      # Tighter limit on public app/MCP endpoints per client IP (never bypassed by unverified auth headers).
      statement {
        rate_based_statement {
          limit              = var.public_rate_limit_per_5_minutes
          aggregate_key_type = "IP"
          scope_down_statement {
            regex_match_statement {
              regex_string = "^/(api/w/[^/]+/apps/[^/]+/v1/|mcp/w/[^/]+/apps/)"
              field_to_match {
                uri_path {}
              }
              text_transformation {
                priority = 0
                type     = "NONE"
              }
            }
          }
        }
      }
      visibility_config {
        cloudwatch_metrics_enabled = true
        metric_name                = "${var.name}-rate-public-per-ip"
        sampled_requests_enabled   = true
      }
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = var.name
    sampled_requests_enabled   = true
  }
}

# ---------------------------------------------------------------------------------------------------------------------
# Distribution

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_cache_policy" "optimized" {
  name = "Managed-CachingOptimized"
}

data "aws_cloudfront_origin_request_policy" "all_viewer_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

data "aws_cloudfront_response_headers_policy" "security" {
  name = "Managed-SecurityHeadersPolicy"
}

resource "aws_cloudfront_vpc_origin" "api" {
  vpc_origin_endpoint_config {
    name                   = "${var.name}-api"
    arn                    = var.alb_arn
    http_port              = 80
    https_port             = 443
    origin_protocol_policy = "http-only"
    origin_ssl_protocols {
      items    = ["TLSv1.2"]
      quantity = 1
    }
  }
}

# On the default cloudfront.net certificate CloudFront fixes the minimum at TLSv1; with a domain it is TLSv1.2_2021.
#trivy:ignore:AVD-AWS-0013
resource "aws_cloudfront_distribution" "this" {
  enabled             = true
  is_ipv6_enabled     = true
  http_version        = "http2and3"
  comment             = var.name
  default_root_object = "index.html"
  price_class         = var.price_class
  aliases             = local.aliases
  web_acl_id          = var.enable_waf ? aws_wafv2_web_acl.this[0].arn : null

  origin {
    origin_id                = "web"
    domain_name              = aws_s3_bucket.web.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.web.id
  }

  origin {
    origin_id   = "api"
    domain_name = var.alb_dns_name
    vpc_origin_config {
      vpc_origin_id            = aws_cloudfront_vpc_origin.api.id
      origin_read_timeout      = 60
      origin_keepalive_timeout = 60
    }
  }

  default_cache_behavior {
    target_origin_id           = "web"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
    response_headers_policy_id = data.aws_cloudfront_response_headers_policy.security.id
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.spa.arn
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = local.api_paths
    content {
      path_pattern               = ordered_cache_behavior.value
      target_origin_id           = "api"
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = data.aws_cloudfront_cache_policy.disabled.id
      origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
      response_headers_policy_id = aws_cloudfront_response_headers_policy.api_security.id
      function_association {
        event_type   = "viewer-request"
        function_arn = aws_cloudfront_function.client_ip.arn
      }
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = local.host == null
    acm_certificate_arn            = local.host == null ? null : aws_acm_certificate_validation.app[0].certificate_arn
    ssl_support_method             = local.host == null ? null : "sni-only"
    minimum_protocol_version       = local.host == null ? "TLSv1" : "TLSv1.2_2021"
  }
}

resource "aws_cloudfront_response_headers_policy" "api_security" {
  name    = "${var.name}-api-security"
  comment = "Security headers for API responses (HSTS, nosniff, frame denial, referrer policy)"
  security_headers_config {
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "DENY"
      override     = true
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = true
    }
    strict_transport_security {
      access_control_max_age_sec = 31536000
      include_subdomains         = true
      override                   = true
    }
  }
}

output "public_url" {
  value = local.host == null ? "https://${aws_cloudfront_distribution.this.domain_name}" : "https://${local.host}"
}

output "distribution_id" {
  value = aws_cloudfront_distribution.this.id
}

output "web_bucket" {
  value = aws_s3_bucket.web.bucket
}
