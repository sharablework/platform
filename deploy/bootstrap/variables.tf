variable "region" {
  description = "Region of the state bucket and the first cell."
  type        = string
  default     = "us-east-2"
}

variable "github_repository" {
  description = "The platform repository on GitHub, as owner/name. Only workflows in it can assume the roles."
  type        = string
  validation {
    condition     = can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.github_repository))
    error_message = "Use owner/name, for example sharablework/platform."
  }
}

variable "github_ids" {
  description = <<-EOT
    Numeric ids of the repository's owner and of the repository, for a repository whose OIDC tokens name them
    (subject `repo:owner@123/name@456:…`, the form newer repositories get). Leave unset for the plain `repo:owner/name:…`.
    Ids never change, so a renamed, deleted or recreated repository of the same name can't deploy.
  EOT
  type = object({
    owner      = number
    repository = number
  })
  default = null
}

variable "environments" {
  description = "GitHub environments whose deployments may assume the infra and release roles (one per cell)."
  type        = list(string)
  default     = ["dev"]
}
