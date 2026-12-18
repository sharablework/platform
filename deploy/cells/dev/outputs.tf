output "public_url" {
  description = "Open this to use the cell: the Studio, and the MCP endpoints under /mcp."
  value       = module.web.public_url
}

output "ecr_repository" {
  value = module.registry.repository_url
}

output "database_endpoint" {
  value = module.database.endpoint
}

output "customer_key_policy" {
  description = "For a dedicated cell on a customer-managed key: the statements the customer adds to that key's policy."
  value       = module.storage.customer_managed_key ? module.storage.customer_key_policy : null
}

output "sites_cname_target" {
  description = "With site domains on: where customers point their domain's CNAME (also shown in the Studio)."
  value       = module.web.sites_cname_target
}
