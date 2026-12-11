# Azure topology

## Chosen topology

```
Browser (PWA)
   │  HTTPS
   ▼
Azure Static Web Apps (Standard)
   │  linked backend (/api/*)
   ▼
Azure Functions v4, Node 20 (Flex Consumption)
   │  VNet integration (function-integration subnet)
   ▼
Azure SQL (serverless GP_S_Gen5_2, auto-pause 60 min)
   ▲
   │  private endpoint (private-endpoints subnet) + private DNS
```

Supporting resources:

- **Log Analytics + Application Insights** for request and dependency telemetry.
- **Key Vault (RBAC, soft delete, purge protection)** holding the SQL connection
  string; the Function reads it through its system-assigned managed identity with
  the `Key Vault Secrets User` role.
- **Storage account** for the Flex Consumption deployment package, accessed with
  `Storage Blob Data Contributor` via managed identity.
- **Consumption budget** with 80% actual / 100% forecasted alerts.

## Why these services

- **Static Web Apps Standard** is required for a linked backend (the Free tier
  only supports managed functions, not a separate Flex Consumption app).
- **Flex Consumption Functions** gives VNet integration, scale-to-zero, and
  Node 20, and replaces the legacy Consumption plan's networking limits.
- **Azure SQL serverless** keeps idle cost near zero while providing relational
  integrity and cascading deletes for the team/player/game hierarchy.
- **Private endpoint** removes public SQL exposure; the Function reaches SQL over
  the private DNS zone `privatelink.database.windows.net`.

## Linkage notes and constraints

- The Static Web App **linked backend** must be in a supported region relative to
  the Static Web App. Keep both resources in the same region where possible, and
  verify `az staticwebapp backends link` succeeds during the topology spike.
- Linking a backend turns on App Service Authentication on the function app and
  makes direct calls (migrations, smoke checks) return `401`. The Bicep module
  disables it after the link, because v1 has no user accounts (see
  `docs/security.md`).
- Flex Consumption requires a storage account for deployment; the Bicep module
  configures a blob container and system-assigned identity auth.
- SQL private endpoints require the `private-endpoints` subnet and the private
  DNS zone to be linked to the Function's VNet. A connection attempt from a
  developer machine outside the VNet must fail; use the in-VNet migration
  endpoint instead of a local `db:migrate` against Azure SQL.
- Serverless SQL cold start adds latency to the first request after idle. The
  health check may take several seconds on a cold database.

## Topology spike

Task 1.2 calls for a spike that deploys the minimum topology and records the
supported region. The infrastructure in `infra/` implements the full topology in
one deployment; use `az deployment group what-if` first and then a dev deploy to
confirm:

1. `az staticwebapp backends link` (or the Bicep `linkedBackends` resource)
   succeeds without a region error.
2. The Function can `SELECT 1` against SQL over the private endpoint.
3. A connection from a laptop to the SQL FQDN is refused.
4. `/api/health` through the Static Web App returns `{"status":"ok"}`.

Record the validated region and any linkage limitation here:

- _Pending dev deployment._
