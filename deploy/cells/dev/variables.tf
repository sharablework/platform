variable "cell" {
  type    = string
  default = "dev"
}

variable "region" {
  type    = string
  default = "us-east-2"
}

variable "vpc_cidr" {
  type    = string
  default = "10.40.0.0/16"
}

variable "domain_name" {
  description = "Set to serve the cell on app.<domain> (needs hosted_zone_id); null uses the cloudfront.net name."
  type        = string
  default     = null
}

variable "hosted_zone_id" {
  type    = string
  default = null
}

variable "enable_waf" {
  type    = bool
  default = true
}

variable "enable_builds" {
  description = "Build customer code in CodeBuild (spec §9.8). Needs the bootstrap's Builds boundary statement first."
  type        = bool
  default     = false
}

variable "public_rate_limit_per_5_minutes" {
  description = "WAF limit per client IP on public surfaces; 0 is off, 300 is the spec's 60 a minute."
  type        = number
  default     = 300
}

variable "db_min_capacity" {
  type    = number
  default = 0
}

variable "db_max_capacity" {
  type    = number
  default = 4
}

variable "api_cpu" {
  type    = number
  default = 512
}

variable "api_memory" {
  type    = number
  default = 1024
}

variable "model" {
  description = "Bedrock model id; empty for DeepSeek V3.2, `off` to run without the assistant."
  type        = string
  default     = ""
}

variable "vision_model" {
  description = "Bedrock Converse model id for image/PDF attachments; empty for Amazon Nova Lite, `off` to use `model`."
  type        = string
  default     = ""
}

variable "enable_functions" {
  description = "Run app automations on Lambda (§9.7). Needs the bootstrap applied first (workload boundary); see deploy/README.md."
  type        = bool
  default     = false
}

variable "salesforce_client_id" {
  description = "Consumer key of the Salesforce app; its secret is in Secrets Manager (deploy/README.md)."
  type        = string
  default     = ""
}

variable "salesforce_login_url" {
  description = "Empty for login.salesforce.com; a sandbox or My Domain URL otherwise."
  type        = string
  default     = ""
}

variable "google_client_id" {
  description = "OAuth client ID for Google Sheets; its secret is in Secrets Manager (deploy/README.md)."
  type        = string
  default     = ""
}

variable "airtable_client_id" {
  description = "Client ID of the Airtable OAuth integration; its secret is in Secrets Manager (deploy/README.md)."
  type        = string
  default     = ""
}

variable "github_app_id" {
  description = "ID of the Sharable GitHub App; its private key is in Secrets Manager (deploy/README.md)."
  type        = string
  default     = ""
}

variable "github_app_slug" {
  description = "The GitHub App's slug, as in https://github.com/apps/<slug>."
  type        = string
  default     = ""
}

variable "slack_client_id" {
  description = "Client ID of the Sharable Slack App; its secrets are in Secrets Manager (deploy/README.md)."
  type        = string
  default     = ""
}

variable "customer_kms_key_arn" {
  description = "A customer-managed KMS key for a dedicated cell; null (the default) creates the cell's own key. Set only when creating a cell."
  type        = string
  default     = null
}

variable "enable_site_domains" {
  description = "Serve public apps on customers' own domains (spec §15.2). Needs the bootstrap's SiteDomains boundary statement first."
  type        = bool
  default     = false
}

variable "enable_long_runs" {
  description = "Run automations longer than 15 minutes on Fargate (spec §9.7). Needs enable_functions and the bootstrap's LongRuns boundary statement."
  type        = bool
  default     = false
}

variable "enable_stripe_billing" {
  description = "Enable Stripe platform subscription billing (reads SSM Parameter Store SecureString /sharable/<cell>/stripe-secret-key and /sharable/<cell>/stripe-webhook-secret)."
  type        = bool
  default     = false
}

variable "stripe_price_ids" {
  description = "Optional map of STRIPE_PRICE_* env vars to Stripe Price IDs produced by `pnpm stripe:bootstrap`."
  type        = map(string)
  default     = {}
}

variable "openai_apps_challenge" {
  description = "Optional OpenAI plugin directory domain verification token served at GET /.well-known/openai-apps-challenge."
  type        = string
  default     = ""
}

variable "operator_emails" {
  description = "Optional list of platform-operator email addresses allowed to access /api/ops/v1/feedback using their signed-in session (SHARABLE_OPERATOR_EMAILS)."
  type        = list(string)
  default     = []
}

variable "signup_notify_emails" {
  description = "Optional list of email addresses notified on new user signups (SHARABLE_SIGNUP_NOTIFY_EMAILS). Empty disables signup notifications."
  type        = list(string)
  default     = []
}

variable "mail_from" {
  description = "Verified SES sender address for sign-in links, codes and invitations (e.g. no-reply@app.sharable.work). Empty leaves SES off (log-only outbox). Needs the bootstrap's Mail boundary statement first."
  type        = string
  default     = ""
}

variable "mail_hosted_zone_id" {
  description = "Route 53 hosted zone for the mail_from domain; null defaults to hosted_zone_id."
  type        = string
  default     = null
}
