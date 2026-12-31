# The dev cell (spec §15.1): one region, one account, the whole platform. Applied by the infra workflow on every
# merge to main (`.github/workflows/deploy-dev.yml`); planned on pull requests.

terraform {
  required_version = ">= 1.10.0"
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
  # Partial configuration; CI passes the bucket: -backend-config="bucket=$TF_STATE_BUCKET" (see deploy/README.md).
  backend "s3" {
    key          = "cells/dev.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}

locals {
  name = "sharable-${var.cell}"
  tags = {
    Project = "sharable"
    Stack   = "cell"
    Cell    = var.cell
  }
}

provider "aws" {
  region = var.region
  default_tags {
    tags = local.tags
  }
}

# CloudFront certificates and WAF live in us-east-1 whatever the cell's region.
provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
  default_tags {
    tags = local.tags
  }
}

data "aws_caller_identity" "current" {}

locals {
  workload_boundary_arn = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:policy/sharable-workload-boundary"
}

module "network" {
  source             = "../../modules/network"
  name               = local.name
  cidr               = var.vpc_cidr
  single_nat_gateway = true
}

module "storage" {
  source               = "../../modules/storage"
  name                 = local.name
  customer_kms_key_arn = var.customer_kms_key_arn
}

module "registry" {
  source = "../../modules/registry"
  name   = "sharable-api"
}

module "database" {
  source              = "../../modules/database"
  name                = local.name
  vpc_id              = module.network.vpc_id
  subnet_ids          = module.network.private_subnet_ids
  kms_key_arn         = module.storage.kms_key_arn
  min_capacity        = var.db_min_capacity
  max_capacity        = var.db_max_capacity
  deletion_protection = true
}

module "api" {
  source                     = "../../modules/api"
  name                       = local.name
  vpc_id                     = module.network.vpc_id
  subnet_ids                 = module.network.private_subnet_ids
  image                      = "${module.registry.repository_url}:initial"
  public_url                 = module.web.public_url
  kms_key_arn                = module.storage.kms_key_arn
  blobs_bucket               = module.storage.blobs_bucket
  blobs_bucket_arn           = module.storage.blobs_bucket_arn
  db_endpoint                = module.database.endpoint
  db_port                    = module.database.port
  db_name                    = module.database.database_name
  db_security_group_id       = module.database.security_group_id
  db_master_secret_arn       = module.database.master_secret_arn
  db_app_password_secret_arn = module.database.app_password_secret_arn
  permissions_boundary_arn   = local.workload_boundary_arn
  cpu                        = var.api_cpu
  memory                     = var.api_memory
  model                      = var.model
  vision_model               = var.vision_model
  enable_functions           = var.enable_functions
  enable_builds              = var.enable_builds
  enable_long_runs           = var.enable_long_runs
  sites = var.enable_site_domains ? {
    distribution_id     = module.web.sites_distribution_id
    distribution_arn    = module.web.sites_distribution_arn
    connection_group_id = module.web.sites_connection_group_id
    cname_target        = module.web.sites_cname_target
  } : null
  ecr_repository_arn    = module.registry.repository_arn
  salesforce_client_id  = var.salesforce_client_id
  salesforce_login_url  = var.salesforce_login_url
  google_client_id      = var.google_client_id
  airtable_client_id    = var.airtable_client_id
  github_app_id         = var.github_app_id
  github_app_slug       = var.github_app_slug
  slack_client_id       = var.slack_client_id
  enable_stripe_billing = var.enable_stripe_billing
  stripe_price_ids      = var.stripe_price_ids
  openai_apps_challenge = var.openai_apps_challenge
  operator_emails       = var.operator_emails
  signup_notify_emails  = var.signup_notify_emails
  mail_from             = var.mail_from
  mail_hosted_zone_id   = var.mail_hosted_zone_id != null ? var.mail_hosted_zone_id : var.hosted_zone_id
}

resource "random_password" "smoke_test_token" {
  length  = 32
  special = false
}

module "web" {
  source         = "../../modules/web"
  providers      = { aws = aws, aws.us_east_1 = aws.us_east_1 }
  name           = local.name
  alb_arn        = module.api.alb_arn
  alb_dns_name   = module.api.alb_dns_name
  domain_name    = var.domain_name
  hosted_zone_id = var.hosted_zone_id
  enable_waf     = var.enable_waf

  public_rate_limit_per_5_minutes = var.public_rate_limit_per_5_minutes
  enable_site_domains             = var.enable_site_domains
  smoke_test_token                = random_password.smoke_test_token.result
}

# What the release workflow needs, so it never parses state.
locals {
  release_parameters = {
    ecr_repository      = module.registry.repository_url
    cluster             = module.api.cluster_name
    service             = module.api.service_name
    api_task_family     = module.api.api_task_family
    migrate_task_family = module.api.migrate_task_family
    task_subnets        = join(",", module.api.task_subnet_ids)
    task_security_group = module.api.task_security_group_id
    migrate_log_group   = module.api.log_group_migrate
    database_cluster    = module.database.cluster_identifier
    web_bucket          = module.web.web_bucket
    distribution_id     = module.web.distribution_id
    public_url          = module.web.public_url
  }
}

resource "aws_ssm_parameter" "release" {
  # With long runs on, the release also registers the runner's task family with each new image.
  for_each = merge(
    local.release_parameters,
    module.api.long_run_task_family == "" ? {} : { long_run_task_family = module.api.long_run_task_family },
    module.web.sites_distribution_id == null ? {} : { sites_distribution_id = module.web.sites_distribution_id },
  )
  name  = "/sharable/${var.cell}/${each.key}"
  type  = "String"
  value = each.value
}

resource "aws_ssm_parameter" "smoke_test_token" {
  name  = "/sharable/${var.cell}/smoke_test_token"
  type  = "String"
  value = random_password.smoke_test_token.result
}
