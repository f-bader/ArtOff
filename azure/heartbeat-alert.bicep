param workspaceName string
@minValue(15)
@maxValue(1440)
param staleMinutes int = 30
param enabled bool = true

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: workspaceName
}

resource heartbeatAlert 'Microsoft.SecurityInsights/alertRules@2025-07-01-preview' = {
  scope: workspace
  name: guid(workspace.id, 'artoff-heartbeat-v1')
  kind: 'Scheduled'
  properties: {
    displayName: 'Web canary heartbeat missing'
    description: 'One or more ArtOff sensors have stopped sending heartbeat events.'
    enabled: enabled
    severity: 'Medium'
    tactics: [
      'DefenseEvasion'
    ]
    techniques: [
      'T1562'
    ]
    query: 'WebCanary_CL\n| where EventType == "Heartbeat"\n| summarize LastHeartbeat = max(TimeGenerated) by SensorId\n| where LastHeartbeat < ago(${staleMinutes}m)\n| extend MinutesSinceLast = datetime_diff("minute", now(), LastHeartbeat)'
    queryFrequency: 'PT15M'
    queryPeriod: 'P1D'
    triggerOperator: 'GreaterThan'
    triggerThreshold: 0
    suppressionEnabled: true
    suppressionDuration: 'PT1H'
    eventGroupingSettings: {
      aggregationKind: 'AlertPerResult'
    }
    incidentConfiguration: {
      createIncident: true
      groupingConfiguration: {
        enabled: true
        reopenClosedIncident: false
        lookbackDuration: 'PT6H'
        matchingMethod: 'Selected'
        groupByCustomDetails: [ 'SensorId' ]
      }
    }
    alertDetailsOverride: {
      alertDisplayNameFormat: 'Web canary offline: {{SensorId}}'
      alertDescriptionFormat: 'Sensor {{SensorId}} has not sent a heartbeat since {{LastHeartbeat}} ({{MinutesSinceLast}} minutes ago).'
    }
    customDetails: {
      SensorId: 'SensorId'
      LastHeartbeat: 'LastHeartbeat'
      MinutesSinceLast: 'MinutesSinceLast'
    }
  }
}
