param workspaceName string
param location string
param principalId string
@minValue(0)
@maxValue(730)
param retentionInDays int = 0
param tags object = {}

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: workspaceName
}

var schema = {
  TimeGenerated: 'datetime'
  EventId: 'string'
  SensorId: 'string'
  SourceIP: 'string'
  HttpMethod: 'string'
  EventType: 'string'
  IntentPresent: 'boolean'
  IntentSummary: 'string'
  IntentTruncated: 'boolean'
  IntentVerified: 'boolean'
  IntentHash: 'string'
  RequestPath: 'string'
  FormSubmitted: 'boolean'
  UserAgent: 'string'
  Campaign: 'string'
}

var columns = [for column in items(schema): {
  name: column.key
  type: column.value
}]

resource logs 'Microsoft.OperationalInsights/workspaces/tables@2023-09-01' = {
  parent: workspace
  name: 'WebCanary_CL'
  properties: {
    plan: 'Analytics'
    retentionInDays: retentionInDays > 0 ? retentionInDays : null
    schema: {
      name: 'WebCanary_CL'
      columns: columns
    }
  }
}

resource dcr 'Microsoft.Insights/dataCollectionRules@2024-03-11' = {
  name: 'artoff-${uniqueString(workspace.id)}'
  kind: 'Direct'
  location: location
  tags: tags
  properties: {
    streamDeclarations: {
      'Custom-WebCanary_CL': { columns: columns }
    }
    destinations: {
      logAnalytics: [
        {
          name: 'sentinel'
          workspaceResourceId: workspace.id
        }
      ]
    }
    dataFlows: [
      {
        streams: [ 'Custom-WebCanary_CL' ]
        destinations: [ 'sentinel' ]
        transformKql: 'source'
        outputStream: 'Custom-WebCanary_CL'
      }
    ]
  }
  dependsOn: [ logs ]
}

resource publisher 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(dcr.id, principalId, 'publisher')
  scope: dcr
  properties: {
    principalId: principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '3913510d-42f4-4e42-8a64-420c390055eb')
  }
}

output endpoint string = dcr.properties.endpoints.logsIngestion
output ruleId string = dcr.properties.immutableId
