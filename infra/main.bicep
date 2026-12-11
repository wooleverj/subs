targetScope = 'resourceGroup'

@description('Azure region for all resources.')
param location string = resourceGroup().location

@allowed(['dev', 'prod'])
param environment string

@description('Short prefix used in every resource name.')
param namePrefix string = 'subs'

@description('Globally unique Key Vault name. Defaults to <namePrefix>-kv-<environment>.')
param keyVaultName string = '${namePrefix}-kv-${environment}'

@description('SQL administrator login. Used only to bootstrap the database and stored in Key Vault.')
param sqlAdminLogin string = 'subsadmin'

@description('SQL administrator password. Supply it through a pipeline secret or Key Vault, never in source control.')
@secure()
param sqlAdminPassword string

@description('Email address that receives budget alerts.')
param alertEmail string

@description('Monthly budget in USD.')
param budgetAmount int = 50

@description('Shared secret required by the in-VNet migration endpoint.')
@secure()
param migrateKey string

param tags object = {
  application: 'subs'
  managedBy: 'bicep'
}

var sqlSecretName = 'sql-connection-string'

module network './modules/network.bicep' = {
  name: 'network'
  params: {
    location: location
    namePrefix: namePrefix
    environment: environment
  }
}

module monitoring './modules/monitoring.bicep' = {
  name: 'monitoring'
  params: {
    location: location
    namePrefix: namePrefix
    environment: environment
  }
}

module vault './modules/keyvault.bicep' = {
  name: 'keyvault'
  params: {
    location: location
    vaultName: keyVaultName
    tags: tags
  }
}

// The secret's name must be known when the deployment starts, so it cannot come
// from a module output. Reference the vault by its computed name instead.
resource vaultRef 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: keyVaultName
  dependsOn: [vault]
}

module sql './modules/sql.bicep' = {
  name: 'sql'
  params: {
    location: location
    namePrefix: namePrefix
    environment: environment
    sqlAdminLogin: sqlAdminLogin
    sqlAdminPassword: sqlAdminPassword
    privateEndpointSubnetId: network.outputs.privateEndpointSubnetId
    privateDnsZoneId: network.outputs.privateDnsZoneId
    tags: tags
  }
}

resource sqlConnectionStringSecret 'Microsoft.KeyVault/vaults/secrets@2023-07-01' = {
  parent: vaultRef
  name: sqlSecretName
  properties: {
    value: 'Server=tcp:${sql.outputs.serverFqdn},1433;Database=${sql.outputs.databaseName};User ID=${sqlAdminLogin};Password=${sqlAdminPassword};Encrypt=true;TrustServerCertificate=false;Connection Timeout=30;'
  }
}

module functions './modules/functions.bicep' = {
  name: 'functions'
  dependsOn: [sqlConnectionStringSecret]
  params: {
    location: location
    namePrefix: namePrefix
    environment: environment
    functionSubnetId: network.outputs.functionSubnetId
    vaultId: vault.outputs.vaultId
    vaultUri: vault.outputs.vaultUri
    sqlSecretName: sqlSecretName
    migrateKey: migrateKey
    appInsightsConnectionString: monitoring.outputs.appInsightsConnectionString
    tags: tags
  }
}

module web './modules/staticwebapp.bicep' = {
  name: 'staticwebapp'
  params: {
    location: location
    namePrefix: namePrefix
    environment: environment
    functionAppId: functions.outputs.appId
    functionAppName: functions.outputs.appName
    tags: tags
  }
}

module budget './modules/budget.bicep' = {
  name: 'budget'
  params: {
    amount: budgetAmount
    alertEmail: alertEmail
  }
}

output resourceGroupName string = resourceGroup().name
output functionAppName string = functions.outputs.appName
output functionAppHostName string = functions.outputs.appHostName
output functionAppPrincipalId string = functions.outputs.principalId
output staticWebAppName string = web.outputs.name
output staticWebAppHostName string = web.outputs.defaultHostname
output sqlServerFqdn string = sql.outputs.serverFqdn
output sqlDatabaseName string = sql.outputs.databaseName
output keyVaultName string = vault.outputs.vaultName
output appInsightsConnectionString string = monitoring.outputs.appInsightsConnectionString
