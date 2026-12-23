#requires -Version 7.4
[CmdletBinding(DefaultParameterSetName='Azure')]
param(
    [Parameter(Mandatory, ParameterSetName='Azure')][string]$ResourceGroup,
    [Parameter(Mandatory, ParameterSetName='Azure')][string]$Workspace,
    [Parameter(ParameterSetName='Azure')][string]$HostResourceId,
    [Parameter(Mandatory, ParameterSetName='Local')][switch]$LocalOnly,
    [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$')][string]$SensorId = [Environment]::MachineName,
    [ipaddress]$BindAddress = '127.0.0.1',
    [ValidateRange(1,65535)][int]$Port = 8443,
    [string]$Theme,
    [uri]$PublicUrl,
    [string[]]$TrustedProxy = @(),
    [string]$CertificateFile,
    [string]$KeyFile
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
if ($env:BIND_ADDRESS -or $env:HTTPS_PORT -or $env:PROBE_ADDRESS -or $env:HIMDS_GID) {
    throw 'Unset BIND_ADDRESS, HTTPS_PORT, PROBE_ADDRESS, and HIMDS_GID so they cannot override the setup parameters.'
}
$validThemes = Get-Content (Join-Path $PSScriptRoot 'themes.json') -Raw | ConvertFrom-Json
if ($PSBoundParameters.ContainsKey('Theme') -and $Theme -notin $validThemes) {
    throw "Unsupported theme '$Theme'. Valid themes: $($validThemes -join ', ')."
}
if ($BindAddress.AddressFamily -ne 'InterNetwork') { throw 'Specify an IPv4 bind address.' }
if ([bool]$CertificateFile -ne [bool]$KeyFile) { throw 'Supply both PEM files together.' }
if ($PublicUrl -and ($PublicUrl.Scheme -notin @('https','http') -or !$PublicUrl.IsAbsoluteUri -or $PublicUrl.AbsolutePath -ne '/' -or $PublicUrl.Query -or $PublicUrl.Fragment -or $PublicUrl.UserInfo)) {
    throw 'PublicUrl must be an absolute HTTP(S) origin with no path, query, credentials, or fragment.'
}
if ($BindAddress.Equals([ipaddress]::Any) -and !$PublicUrl) { throw 'PublicUrl is required when binding all interfaces.' }
foreach ($cidr in $TrustedProxy) {
    $null = [System.Net.IPNetwork]::Parse($cidr)
}
if ($CertificateFile) {
    $CertificateFile = (Resolve-Path -LiteralPath $CertificateFile).Path
    $KeyFile = (Resolve-Path -LiteralPath $KeyFile).Path
}

function Invoke-AzureJson {
    $result = & az @args --only-show-errors --output json
    if ($LASTEXITCODE) { throw 'Azure CLI command failed.' }
    ($result -join "`n") | ConvertFrom-Json
}

function Get-HostIdentity {
    $azcmagent = (Get-Command azcmagent -ErrorAction SilentlyContinue)?.Source
    if (!$azcmagent -and !$IsWindows -and (Test-Path /opt/azcmagent/bin/azcmagent)) {
        $azcmagent = '/opt/azcmagent/bin/azcmagent'
    }
    if ($HostResourceId) {
        $resourceId = $HostResourceId
    } elseif ($azcmagent) {
        if ($IsWindows) { throw 'Azure Arc container identity is supported on Linux hosts only.' }
        $agent = (& $azcmagent show --json | ConvertFrom-Json)
        if ($agent.status -ne 'Connected') { throw 'Connect this Linux host to Azure Arc before setup.' }
        $resourceId = $agent.resourceId
        if (!$resourceId) {
            $resourceId = "/subscriptions/$($agent.subscriptionId)/resourceGroups/$($agent.resourceGroup)/providers/Microsoft.HybridCompute/machines/$($agent.resourceName)"
        }
    } else {
        try {
            $metadata = Invoke-RestMethod -Uri 'http://169.254.169.254/metadata/instance/compute?api-version=2021-02-01' -Headers @{Metadata='true'} -NoProxy -TimeoutSec 3
            $resourceId = $metadata.resourceId
        } catch { throw 'Run setup on an Azure VM or an Arc-enabled Linux server, or supply HostResourceId.' }
    }
    if ($resourceId -match '/providers/Microsoft.HybridCompute/machines/') {
        if ($IsWindows) { throw 'Azure Arc container identity is supported on Linux hosts only.' }
        if (!(Test-Path /var/opt/azcmagent/tokens)) { throw 'Azure Arc identity challenge directory is missing.' }
        $group = & getent group himds
        if (!$group) { throw 'Azure Arc himds group is missing.' }
        $script:himdsGid = ($group -split ':')[2]
        $script:identityMode = 'arc'
    } elseif ($resourceId -match '/providers/Microsoft.Compute/virtualMachines/') {
        $script:identityMode = 'vm'
    } else { throw 'HostResourceId must identify an Azure VM or Arc-enabled server.' }
    $hostResource = Invoke-AzureJson resource show --ids $resourceId
    if (!$hostResource.identity.principalId) { throw 'Enable the host system-assigned managed identity before setup.' }
    return $hostResource.identity.principalId
}

function Write-SensorFile([string]$Name, [string]$Value) {
    $path = Join-Path $state $Name
    if (Test-Path -LiteralPath $path -PathType Container) {
        throw "$path is a directory (likely created by an earlier Docker mount). Remove it and rerun setup."
    }
    [IO.File]::WriteAllText("$path.new", $Value)
    if (!$IsWindows) { chmod 644 "$path.new" }
    [IO.File]::Move("$path.new", $path, $true)
}

function Set-SiteCertificate {
    $siteHost = ([uri]$advertised).IdnHost
    if ($CertificateFile) {
        $pair = [Security.Cryptography.X509Certificates.X509Certificate2]::CreateFromPemFile($CertificateFile, $KeyFile)
        try {
            if (!$pair.MatchesHostname($siteHost)) { throw "The supplied certificate does not match $siteHost." }
            $notAfterUtc = $pair.NotAfter.ToUniversalTime()
            if ($notAfterUtc -le [DateTime]::UtcNow) {
                Write-Warning 'The supplied certificate is expired.'
            } elseif ($notAfterUtc -le [DateTime]::UtcNow.AddDays(30)) {
                Write-Warning 'The supplied certificate expires within 30 days.'
            }
        } finally { $pair.Dispose() }
        Write-SensorFile site.crt ([IO.File]::ReadAllText($CertificateFile))
        Write-SensorFile site.key ([IO.File]::ReadAllText($KeyFile))
        return
    }
    $installedCert = Join-Path $state 'site.crt'
    $installedKey = Join-Path $state 'site.key'
    if ((Test-Path -LiteralPath $installedCert) -and (Test-Path -LiteralPath $installedKey)) {
        $existing = [Security.Cryptography.X509Certificates.X509Certificate2]::CreateFromPemFile($installedCert, $installedKey)
        $matches = $existing.MatchesHostname($siteHost)
        $notExpiringSoon = $existing.NotAfter.ToUniversalTime() -gt [DateTime]::UtcNow.AddDays(30)
        $oldLocalCertificate = $existing.Subject -eq 'CN=localhost' -and $existing.Issuer -eq $existing.Subject -and $siteHost -ne 'localhost'
        $existing.Dispose()
        if ($matches -and $notExpiringSoon -and !$oldLocalCertificate) { return }
    }
    $rsa = [Security.Cryptography.RSA]::Create(2048)
    $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
        "CN=$siteHost", $rsa, [Security.Cryptography.HashAlgorithmName]::SHA256,
        [Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $names = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
    $siteAddress = $null
    if ([ipaddress]::TryParse($siteHost, [ref]$siteAddress)) { $names.AddIpAddress($siteAddress) }
    else { $names.AddDnsName($siteHost) }
    if ($siteHost -ne 'localhost') { $names.AddDnsName('localhost') }
    if ($siteHost -ne '127.0.0.1') { $names.AddIpAddress([ipaddress]::Loopback) }
    if (!$BindAddress.Equals([ipaddress]::Any) -and !$BindAddress.Equals([ipaddress]::Loopback) -and !$BindAddress.Equals($siteAddress)) {
        $names.AddIpAddress($BindAddress)
    }
    $request.CertificateExtensions.Add($names.Build())
    $cert = $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), [DateTimeOffset]::UtcNow.AddYears(1))
    Write-SensorFile site.crt $cert.ExportCertificatePem()
    Write-SensorFile site.key $rsa.ExportPkcs8PrivateKeyPem()
    $cert.Dispose()
    $rsa.Dispose()
}

function Wait-ForIngestion([guid]$EventId) {
    $token = Invoke-AzureJson account get-access-token --resource https://api.loganalytics.io
    $uri = "https://api.loganalytics.azure.com/v1/workspaces/$($ws.customerId)/query"
    $body = @{ query = "WebCanary_CL | where EventId == '$EventId' | take 1"; timespan = 'PT1H' } | ConvertTo-Json
    $deadline = [DateTime]::UtcNow.AddMinutes(10)
    do {
        $result = Invoke-RestMethod -Uri $uri -Method Post -ContentType application/json -Body $body -Headers @{
            Authorization = "Bearer $($token.accessToken)"
        } -TimeoutSec 30 -SkipHttpErrorCheck -StatusCodeVariable status
        if ($status -eq 200 -and $result.tables[0].rows.Count -gt 0) { return }
        if ($status -in 401,403) { throw "Workspace query denied ($status). Check Logs read access." }
        if ($status -ne 200) { Write-Warning "Workspace query returned $status $($result.error.code)" }
        Start-Sleep -Seconds 20
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Event $EventId not found after 10 minutes. Check docker compose logs sensor and rerun setup after RBAC propagation."
}

Push-Location $PSScriptRoot
try {
    docker compose version
    if ((docker info --format '{{.OSType}}') -ne 'linux') { throw 'Docker must be running Linux containers.' }
    $state = Join-Path $PSScriptRoot .canary
    [void][IO.Directory]::CreateDirectory($state)
    if ($IsWindows) {
        $userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        icacls.exe $state /inheritance:r /grant:r "*${userSid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
    } else { chmod 700 $state }
    $saved = if (Test-Path .canary/config.json) { Get-Content .canary/config.json -Raw | ConvertFrom-Json }
    $selectedSensorId = if ($PSBoundParameters.ContainsKey('SensorId')) { $SensorId } elseif ($saved.sensorId) { $saved.sensorId } else { $SensorId }
    if ($selectedSensorId -notmatch '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$') {
        throw "SensorId must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$."
    }
    $selectedTheme = if ($PSBoundParameters.ContainsKey('Theme')) { $Theme } elseif ($saved.theme) { $saved.theme } else { 'default' }
    if ($selectedTheme -notin $validThemes) {
        throw "Unsupported theme '$selectedTheme'. Valid themes: $($validThemes -join ', ')."
    }
    $advertised = if ($PublicUrl) { $PublicUrl.AbsoluteUri.TrimEnd('/') } elseif ($saved.publicUrl) { $saved.publicUrl } else { "https://${BindAddress}:$Port" }
    Set-SiteCertificate
    $account = if (!$LocalOnly) { Invoke-AzureJson account show }
    if ($account -and $account.environmentName -ne 'AzureCloud') { throw 'Only public Azure is supported.' }
    $principal = if (!$LocalOnly) { Get-HostIdentity }
    $mode = if ($LocalOnly) { 'local' } else { $script:identityMode }
    if ($saved -and $saved.mode -ne 'local' -and $saved.mode -ne $mode) {
        throw 'The existing sensor uses another identity mode. Use a fresh checkout for this host.'
    }
    $probeAddress = if ($BindAddress.Equals([ipaddress]::Any)) { '127.0.0.1' } else { $BindAddress.ToString() }
    Write-SensorFile compose.env "BIND_ADDRESS=$BindAddress`nHTTPS_PORT=$Port`nPROBE_ADDRESS=$probeAddress`nHIMDS_GID=$script:himdsGid`n"
    if ($mode -eq 'arc') {
        if ($Port -eq 3000) { throw 'Port 3000 is reserved for the sensor.' }
        $trustedBlock = if ($TrustedProxy.Count -gt 0) {
            (($TrustedProxy | ForEach-Object { "set_real_ip_from $_;" }) -join "`n    ") + "`n    real_ip_header X-Forwarded-For;`n    real_ip_recursive on;"
        } else { '' }
        $arcNginx = (Get-Content nginx.arc.conf.template -Raw).Replace('__BIND_ADDRESS__', $BindAddress.ToString()).Replace('__PORT__', $Port.ToString()).Replace('__PROBE_ADDRESS__', $probeAddress)
        if ($trustedBlock) { $arcNginx = $arcNginx.Replace('# __TRUSTED_PROXIES__', $trustedBlock) }
        Write-SensorFile nginx.arc.conf $arcNginx
        $compose = @('compose','-f','compose.arc.yaml','--env-file','.canary/compose.env')
    } else {
        $compose = @('compose','--env-file','.canary/compose.env')
    }
    docker @compose config --quiet
    docker @compose pull
    $config = @{ mode = $mode; sensorId = $selectedSensorId; publicUrl = $advertised; theme = $selectedTheme }
    if ($saved.stopPayload) { $config.stopPayload = $saved.stopPayload }
    if (!$LocalOnly) {
        $ws = Invoke-AzureJson monitor log-analytics workspace show --resource-group $ResourceGroup --workspace-name $Workspace
        if ($saved.workspaceId -and $saved.workspaceId -ne $ws.id) { throw 'This directory is already associated with another workspace.' }
        $config.workspaceId = $ws.id
        Write-Host "Configuring $($ws.id)"
        $null = Invoke-AzureJson rest --method get --url "https://management.azure.com$($ws.id)/providers/Microsoft.SecurityInsights/onboardingStates/default?api-version=2024-03-01"
        $deployment = Invoke-AzureJson deployment group create --resource-group $ResourceGroup --name artoff-ingestion --template-file azure/ingestion.bicep --parameters "workspaceName=$Workspace" "location=$($ws.location)" "principalId=$principal"
        $config.endpoint = $deployment.properties.outputs.endpoint.value
        $config.ruleId = $deployment.properties.outputs.ruleId.value
        if (!$config.endpoint -or !$config.ruleId) { throw 'The DCR did not return an ingestion endpoint and immutable ID.' }
    }
    Write-SensorFile config.json ($config | ConvertTo-Json)
    try {
        docker @compose up -d --force-recreate --remove-orphans --wait --wait-timeout 90
    } catch {
        Write-Warning "Containers failed to become healthy. Inspect logs with: docker $($compose -join ' ') logs"
        throw
    }
    $url = "https://${probeAddress}:$Port/"
    $probe = Invoke-WebRequest $url -SkipCertificateCheck -NoProxy -TimeoutSec 10
    $id = [guid]$probe.Headers['X-Event-Id'][0]
    Write-Host "HTTPS ready at $url (advertised PublicUrl: $advertised). Probe ID $id"
    if (!$LocalOnly) {
        Write-Host 'Waiting up to 10 minutes for the visit in WebCanary_CL. The probe does not trigger an incident.'
        Wait-ForIngestion $id
        $null = Invoke-AzureJson deployment group create --resource-group $ResourceGroup --name artoff-alert --template-file azure/alert.bicep --parameters "workspaceName=$Workspace"
        Write-Host 'Ingestion verified. The Sentinel callback rule is deployed.'
    }
} finally {
    Pop-Location
}
