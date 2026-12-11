using '../main.bicep'

param environment = 'dev'
param namePrefix = 'subs'
// The default name (subs-kv-dev) is soft-deleted from a failed westus2
// deployment, and its purge protection reserves the name, so use a distinct one.
param keyVaultName = 'subs-kv-dev-cus'
param sqlAdminLogin = 'subsadmin'
param sqlAdminPassword = readEnvironmentVariable('SQL_ADMIN_PASSWORD')
param migrateKey = readEnvironmentVariable('MIGRATE_KEY')
param alertEmail = readEnvironmentVariable('ALERT_EMAIL', 'ops@example.com')
param budgetAmount = 25
