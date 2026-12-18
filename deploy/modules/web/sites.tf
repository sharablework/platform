# Customer site domains (spec §15.2, "customer domains via ACM + CloudFront"), off unless enable_site_domains.
# One CloudFront multi-tenant distribution serves every customer domain: the same web app and /api/* as the cell's
# own distribution. The API adds a distribution tenant per domain, with a CloudFront-managed certificate that
# CloudFront validates once the customer's CNAME points at the connection group's routing endpoint.

variable "enable_site_domains" {
  description = "Serve public apps on customers' own domains (a CloudFront multi-tenant distribution). Off by default."
  type        = bool
  default     = false
}

resource "aws_cloudfront_connection_group" "sites" {
  count        = var.enable_site_domains ? 1 : 0
  name         = "${var.name}-sites"
  enabled      = true
  ipv6_enabled = true
}

resource "aws_cloudfront_multitenant_distribution" "sites" {
  count               = var.enable_site_domains ? 1 : 0
  comment             = "${var.name} customer site domains"
  enabled             = true
  http_version        = "http2and3"
  default_root_object = "index.html"
  web_acl_id          = var.enable_waf ? aws_wafv2_web_acl.this[0].arn : null

  origin {
    id                       = "web"
    domain_name              = aws_s3_bucket.web.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.web.id
  }

  origin {
    id          = "api"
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
    compress                   = true
    cache_policy_id            = data.aws_cloudfront_cache_policy.optimized.id
    response_headers_policy_id = data.aws_cloudfront_response_headers_policy.security.id
    allowed_methods {
      items          = ["GET", "HEAD", "OPTIONS"]
      cached_methods = ["GET", "HEAD"]
    }
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.spa.arn
    }
  }

  # Customer site domains only expose public site resolution, page files, and public app data/forms—never
  # /api/auth/*, /api/admin/*, /api/invites/*, /api/slack/*, or /mcp*.
  dynamic "cache_behavior" {
    for_each = ["/api/sites/resolve", "/api/w/*/page-files/*", "/api/w/*/apps/*/v1/*"]
    content {
      path_pattern               = cache_behavior.value
      target_origin_id           = "api"
      viewer_protocol_policy     = "redirect-to-https"
      compress                   = true
      cache_policy_id            = data.aws_cloudfront_cache_policy.disabled.id
      origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.all_viewer_except_host.id
      response_headers_policy_id = aws_cloudfront_response_headers_policy.api_security.id
      allowed_methods {
        items          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
        cached_methods = ["GET", "HEAD"]
      }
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
    cloudfront_default_certificate = true
  }

  # Tenants differ only by their domain: no per-tenant parameters.
  tenant_config {}
}

output "sites_distribution_id" {
  description = "The multi-tenant distribution customer domains are added to (null when site domains are off)."
  value       = var.enable_site_domains ? aws_cloudfront_multitenant_distribution.sites[0].id : null
}

output "sites_connection_group_id" {
  value = var.enable_site_domains ? aws_cloudfront_connection_group.sites[0].id : null
}

output "sites_cname_target" {
  description = "Where customers point their domain's CNAME."
  value       = var.enable_site_domains ? aws_cloudfront_connection_group.sites[0].routing_endpoint : null
}

output "sites_distribution_arn" {
  value = var.enable_site_domains ? aws_cloudfront_multitenant_distribution.sites[0].arn : null
}
