param location string
param namePrefix string
param environment string
param functionAppId string
param functionAppName string
param tags object = {}

var staticSiteName = '${namePrefix}-web-${environment}'

resource staticSite 'Microsoft.Web/staticSites@2023-12-01' = {
  name: staticSiteName
  location: location
  tags: tags
  sku: {
    name: 'Standard'
    tier: 'Standard'
  }
  properties: {
    allowConfigFileUpdates: true
    stagingEnvironmentPolicy: 'Enabled'
  }
}

resource linkedBackend 'Microsoft.Web/staticSites/linkedBackends@2023-12-01' = {
  parent: staticSite
  name: 'api'
  properties: {
    backendResourceId: functionAppId
    region: location
  }
}

// Linking a backend configures App Service Authentication on the function app,
// which answers direct requests (migrations, smoke checks) with 401. Version 1
// has no user accounts (docs/security.md), so the API must stay anonymous.
resource functionAppAuth 'Microsoft.Web/sites/config@2024-04-01' = {
  name: '${functionAppName}/authsettingsV2'
  dependsOn: [linkedBackend]
  properties: {
    platform: {
      enabled: false
    }
    globalValidation: {
      requireAuthentication: false
      unauthenticatedClientAction: 'AllowAnonymous'
    }
  }
}

output name string = staticSite.name
output defaultHostname string = staticSite.properties.defaultHostname
