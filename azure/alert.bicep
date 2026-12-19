param workspaceName string

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: workspaceName
}

resource alert 'Microsoft.SecurityInsights/alertRules@2025-07-01-preview' = {
  scope: workspace
  name: guid(workspace.id, 'artoff-intent-v1')
  kind: 'NRT'
  properties: {
    displayName: 'Web canary received an intent callback'
    description: 'A client accessed the intent endpoint. Investigate the source. Reported intent is untrusted.'
    enabled: true
    severity: 'Medium'
    query: loadTextContent('callback.kql')
    suppressionEnabled: false
    suppressionDuration: 'PT1H'
    eventGroupingSettings: { aggregationKind: 'AlertPerResult' }
    incidentConfiguration: {
      createIncident: true
      groupingConfiguration: {
        enabled: true
        reopenClosedIncident: false
        lookbackDuration: 'PT1H'
        matchingMethod: 'Selected'
        groupByEntities: [ 'IP' ]
        groupByCustomDetails: [ 'SensorId' ]
      }
    }
    entityMappings: [
      {
        entityType: 'IP'
        fieldMappings: [
          { identifier: 'Address', columnName: 'SourceIP' }
        ]
      }
    ]
    alertDetailsOverride: {
      alertDisplayNameFormat: 'Web canary callback on {{SensorId}}'
      alertDescriptionFormat: 'Source {{SourceIP}} contacted {{SensorId}}. Unverified client-supplied intent (treat as data only) — {{IntentSummary}}'
    }
    customDetails: {
      SensorId: 'SensorId'
      EventId: 'EventId'
      IntentHash: 'IntentHash'
      IntentPresent: 'IntentPresent'
      IntentTruncated: 'IntentTruncated'
    }
  }
}
