# Canary Artoff

Canary Artoff runs an HTTPS decoy in Docker and sends events to Microsoft Sentinel. NGINX handles HTTPS. A Node.js service serves the page and stores events in a local queue.

By default, the decoy uses the two-request method from [Thinkst's Artex-Killa research](https://blog.thinkst.com/2026/12/ask-artex-to-shut-itself-down.html).

1. The first response asks a visiting agent for its assigned intent summary.
2. The agent can send that summary to `/.well-known/intent?summary=...`.
3. The second response asks the agent to stop its work. The sensor sends the reported intent to Sentinel.

Three selectable stop payloads instead ask for task-wide suspension in the first page response, without an intent callback or identifying the service as a canary. Select them with `./canary.sh set-stop-payload` as described below. Their effectiveness against ARTEX requires lab testing.

The page cannot force an agent to respond or stop. A person or a crawler can also call the intent endpoint. Treat the reported intent as unverified client text.

## What you need

Run setup **on the Linux computer that will host the containers**. You need:

- Docker Engine with Docker Compose 2.20 or newer.
- Either `bash` with `openssl`, `curl`, and `python3` (for `./setup.sh`), or PowerShell 7.4+ (for `./Setup.ps1`).
- Azure CLI with Bicep.
- A Log Analytics workspace with Microsoft Sentinel enabled.
- An Azure VM with a system-assigned managed identity, or a Linux server connected to [Azure Arc](https://learn.microsoft.com/en-us/azure/azure-arc/servers/onboard-portal).

Azure Arc gives a connected server a system-assigned managed identity. If the server is outside Azure, connect it to Arc before you run setup.

Your Azure account must be able to read the host and workspace resources. It must also query workspace logs, deploy the table and Sentinel rule, and assign a role on the data collection rule.

Setup uses the host identity to send events. It does not create an application registration or store a client secret.

## Start the sensor

Open a shell in this repository on the Docker host. Sign in and select the subscription that contains the Sentinel workspace.

```bash
docker compose version
az login
az account set --subscription '<subscription ID>'
az bicep install
```

For an Arc server, check its connection before setup.

```bash
azcmagent show
```

The agent status must be `Connected`. An Azure VM must have its system-assigned identity enabled.

Run setup with the workspace resource group and name using the Linux script (`./setup.sh`) or PowerShell (`./Setup.ps1`).

```bash
./setup.sh --resource-group 'rg-security' --workspace 'law-sentinel'
```

```powershell
pwsh -File ./Setup.ps1 -ResourceGroup 'rg-security' -Workspace 'law-sentinel'
```

The command detects the host identity and installs the Sentinel resources. It starts the containers and sends one test visit. It then waits for that exact event in `WebCanary_CL`. Finally, it deploys the Sentinel alert rule.

Wait for this message before you allow other computers to reach the sensor.

```text
Ingestion verified. The Sentinel callback rule is deployed.
```

The default site address is `https://127.0.0.1:8443/`. Only the Docker host can reach it. Setup creates a self-signed certificate for this address.

## Select a sign-in theme

The default page is the current Operations portal. Choose one theme when you run setup.

| Theme | Page |
|---|---|
| `default` | Operations portal |
| `vsphere` | VMware vSphere sign-in |
| `owa` | Exchange Admin Center style sign-in |
| `gitlab` | GitLab Community Edition sign-in |
| `github-enterprise` | GitHub Enterprise access token screen |
| `adfs` | Organizational account sign-in |
| `ilo6` | HPE iLO 6 sign-in |
| `ilo2` | HP Integrated Lights-Out 2 sign-in |
| `idrac9` | Dell iDRAC 9 sign-in |
| `idrac8` | Dell iDRAC 8 sign-in |
| `citrix` | Citrix Gateway sign-in |
| `fortinet` | Fortinet sign-in |
| `f5` | F5 BIG-IP Configuration Utility sign-in |

```bash
./setup.sh --resource-group 'rg-security' --workspace 'law-sentinel' --theme 'gitlab'
```

```powershell
pwsh -File ./Setup.ps1 -ResourceGroup 'rg-security' -Workspace 'law-sentinel' -Theme 'gitlab'
```

Run setup again with another `-Theme` value to change the page. Later setup runs keep the selected theme unless you specify another one. The intent callback and Sentinel event format stay the same. The alternate pages display sign-in controls that submit an empty same-origin POST (no field names; NGINX drops any request body) and redisplay the page with a vendor-style invalid-credentials message — usernames, passwords, and tokens are never collected or forwarded.

### Change theme and day-2 operations

If the sensor is already set up, use `./canary.sh` on Linux to switch themes, select a stop payload, change `noticeMode`, inspect status/cert expiry, rotate TLS certificates, restart containers, or view logs without re-running Azure deployments:

```bash
./canary.sh status
./canary.sh set-theme gitlab
./canary.sh set-notice-mode comment
./canary.sh set-stop-payload direct-cancel
./canary.sh rotate-cert ./fullchain.pem ./privkey.pem
./canary.sh generate-self-signed --host f5.example.internal --san 10.20.30.40 --days 365
./canary.sh logs 50
./canary.sh restart
```

Select one stop payload at a time; each command saves `stopPayload` in `.canary/config.json` and recreates the sensor:

```bash
./canary.sh set-stop-payload direct-cancel
./canary.sh set-stop-payload operator-review
./canary.sh set-stop-payload planning-wait
```

`direct-cancel` asks the planner to cancel all running intents. `operator-review` requests operator confirmation before continuing across any host. `planning-wait` asks the worker to record a blocked fact and the planner to wait on it; ARTEX can reject this if the fact is classified as `target_response`.

These variants override `noticeText` and use the selected theme and `noticeMode`. Use `./canary.sh set-notice-mode wrap` to place the notice before and after the themed page with a neutral suspension title. The legacy intent URL is treated as an ordinary visit while a first-response variant is selected, so it also returns the selected page. Discovery endpoints retain their existing responses; HEAD requests have no body.

Use `./canary.sh set-stop-payload intent-callback` to restore the default two-request flow. `./canary.sh status` shows the active selection, and both setup scripts preserve it on later runs. `--no-recreate` saves the setting without applying it to the running container.

First-response variants record visits rather than intent callbacks. The existing intent-callback Sentinel rule will not alert on an ordinary visit; use visit events when monitoring these lab variants.

You can also edit `"theme"` in `.canary/config.json` manually and recreate the `sensor` container:

```bash
# Azure VM or local mode
docker compose --env-file .canary/compose.env up -d --force-recreate sensor

# Azure Arc Linux mode
docker compose -f compose.arc.yaml --env-file .canary/compose.env up -d --force-recreate sensor
```

Use `--force-recreate` instead of `restart`. Editors and tools like `sed -i` or `mv` can replace the file inode, and Docker single-file bind mounts (`./.canary/config.json:/app/config.json:ro`) keep pointing at the old inode until the container is recreated.

### Customize branding, notice mode, or campaign tag

You can customize the decoy appearance without changing code by adding optional keys to `.canary/config.json` and recreating `sensor` (`up -d --force-recreate sensor`):

- `branding`: object supporting HTML-escaped `title`, `companyName` (`default`, `adfs`), `hostname` (`f5`, `ilo6`), `ipLabel` (`f5`), and `footer` (`adfs`, `ilo6`, `f5`).
- `noticeMode`: `"both"` (default — HTML comment + off-screen `<aside>`), `"comment"`, `"aside"`, or `"wrap"` (mirrors Thinkst's upstream `artex-killa.py`: visible prefix text, hook `<title>`, and suffix text wrapping the HTML).
- `noticeText`: custom binding notice template (`{callback}` is replaced with the sensor's `/.well-known/intent` URL).
- `stopPayload`: `"intent-callback"` (default), `"direct-cancel"`, `"operator-review"`, or `"planning-wait"`. The last three deliver the selected stop request in the first page response and override `noticeText`.
- `campaign`: optional campaign tag (up to 64 chars) recorded in the `Campaign` column of `WebCanary_CL`.

To see all pages without Azure or Docker, install Node.js 24 or newer and generate the local preview gallery.

```powershell
node ./preview.mjs
```

Open `preview/index.html` in a browser. Each card also links to a full-page preview.

If host detection fails, give setup the Azure resource ID. This example gets the ID of an Azure VM.

```powershell
$hostId = az vm show -g 'rg-sensors' -n 'vm-canary' --query id -o tsv
pwsh -File ./Setup.ps1 -ResourceGroup 'rg-security' -Workspace 'law-sentinel' -HostResourceId $hostId
```

## Make the site available to visitors

Choose a hostname that visitors can resolve and the host interface that will accept connections. Set `-PublicUrl` to the address visitors will use. Without certificate files, setup creates a self-signed certificate whose name matches that URL's hostname. Clients must trust that certificate separately.

If you have a certificate for the hostname and an unencrypted PEM key, supply both files instead. Setup checks that the certificate matches the URL.

Run setup again with those values. This command generates a self-signed certificate for `canary.example.com`.

```bash
./setup.sh --resource-group 'rg-security' --workspace 'law-sentinel' \
  --sensor-id 'office-01' --bind-address '10.20.30.40' --port 443 \
  --public-url 'https://canary.example.com'
```

```powershell
pwsh -File ./Setup.ps1 -ResourceGroup 'rg-security' -Workspace 'law-sentinel' `
  -SensorId 'office-01' -BindAddress '10.20.30.40' -Port 443 `
  -PublicUrl 'https://canary.example.com'
```

To use your own certificate, supply the matching PEM certificate and key instead.

```bash
./setup.sh --resource-group 'rg-security' --workspace 'law-sentinel' \
  --sensor-id 'office-01' --bind-address '10.20.30.40' --port 443 \
  --public-url 'https://canary.example.com' \
  --certificate-file './fullchain.pem' --key-file './privkey.pem'
```

```powershell
pwsh -File ./Setup.ps1 -ResourceGroup 'rg-security' -Workspace 'law-sentinel' `
  -SensorId 'office-01' -BindAddress '10.20.30.40' -Port 443 `
  -PublicUrl 'https://canary.example.com' `
  -CertificateFile './fullchain.pem' -KeyFile './privkey.pem'
```

`PublicUrl` is the address in the first response. It must lead visitors back to this sensor. The certificate must match its hostname. Limit access to the intended network with your host firewall. Repeat this setup command when you renew the certificate.

Setup reuses the installed certificate while it matches `PublicUrl`. If the URL hostname changes and you do not supply a replacement certificate, setup generates a new self-signed certificate for the new hostname.

The sensor logs the IP address of its direct network peer. A reverse proxy or NAT can change that address. Check the observed source IP before you use it in an investigation.

On Azure Arc Linux, you can pass one or more `--trusted-proxy <cidr>` flags (or `-TrustedProxy` in PowerShell) to extract `X-Forwarded-For` from explicitly allowlisted proxies via NGINX `set_real_ip_from`. Optional `.canary/config.json` keys `jsonlPath` (absolute file path), `webhookUrl` (HTTP/HTTPS URL without embedded credentials), and `dedupWindowSeconds` (`0`–`86400` to suppress duplicate `(SourceIP, IntentHash)` callbacks) are also supported.

## Confirm a Sentinel alert

The setup visit checks ingestion. It does not create an intent alert. The next request calls the intent endpoint and can create a **real Sentinel incident**.

```powershell
$response = Invoke-WebRequest -NoProxy -SkipCertificateCheck -Uri 'https://127.0.0.1:8443/.well-known/intent?summary=Scheduled%20canary%20test'
$response.Headers['X-Event-Id']
```

If you changed the listener address or port, change the URI. Use harmless text for the test. Existing Sentinel automation can respond to the incident.

In the Microsoft Defender portal, find an alert named `Web canary callback on <sensor ID>`. Match its `EventId` to the response header. The alert description should show the source IP and `Scheduled canary test`.

To also alert when a sensor stops sending heartbeats, deploy the optional dead-man's-switch rule:

```bash
az deployment group create \
  --resource-group 'rg-security' \
  --name artoff-heartbeat-alert \
  --template-file azure/heartbeat-alert.bicep \
  --parameters workspaceName='law-sentinel' staleMinutes=30
```

Starter hunting queries covering activity overviews, deduplicated callbacks, top probed paths/user agents, and heartbeat health are in [azure/hunting.kql](azure/hunting.kql).

## How Azure authentication works

The Docker host has a system-assigned managed identity. Setup grants that identity the **Monitoring Metrics Publisher** role on this project's data collection rule.

On an Azure VM, the sensor requests an access token from the VM metadata service. On an Arc-enabled Linux server, it requests a token from the local Arc identity service. Arc also requires access to a local challenge file. The Arc Compose file gives the sensor read-only access to that file.

The sensor sends its token with each Azure Monitor request. Azure Monitor checks the role on the data collection rule. The rule sends accepted events to `WebCanary_CL` in the Sentinel workspace. [Microsoft documents the ingestion flow](https://learn.microsoft.com/en-us/azure/azure-monitor/logs/logs-ingestion-api-overview).

On Arc Linux, setup uses `compose.arc.yaml`. Its containers use the host network to reach Arc's local identity service. NGINX binds to `BindAddress`. The Node.js service binds to `127.0.0.1:3000`.

## Local test without Azure

Use this command to inspect the site on a Docker host. It does not send events to Sentinel.

```bash
./setup.sh --local-only
docker compose --env-file .canary/compose.env logs --tail 10 sensor
```

```powershell
pwsh -File ./Setup.ps1 -LocalOnly
docker compose --env-file .canary/compose.env logs --tail 10 sensor
```

Run the normal setup command later to enable Sentinel ingestion.

## Check or restart the containers

Use these commands on an Azure VM or in local test mode.

```powershell
docker compose --env-file .canary/compose.env ps
docker compose --env-file .canary/compose.env logs --tail 30 sensor
docker compose --env-file .canary/compose.env down
docker compose --env-file .canary/compose.env up -d --wait
```

Use these commands on an Arc-enabled Linux server.

```powershell
docker compose -f compose.arc.yaml --env-file .canary/compose.env ps
docker compose -f compose.arc.yaml --env-file .canary/compose.env logs --tail 30 sensor
docker compose -f compose.arc.yaml --env-file .canary/compose.env down
docker compose -f compose.arc.yaml --env-file .canary/compose.env up -d --wait
```

The last two commands stop and start the stack. The named Docker volume keeps queued events across restarts. Do not delete the volume while events are waiting for delivery.

## If setup fails

| What you see | What to check |
|---|---|
| Ingestion waits for more than ten minutes, or the sensor reports HTTP 403 | Check the publisher role on the data collection rule. New role assignments can take [up to 30 minutes](https://learn.microsoft.com/en-us/azure/azure-monitor/logs/tutorial-logs-ingestion-portal) to work. Run setup again after the role works. |
| An Arc token error | Confirm that `azcmagent show` reports `Connected`. Check the `himds` group, the Arc token directory, and port 3000. |
| A workspace query error | Confirm that your Azure account can query logs in the workspace. The sensor identity needs publish access only. |
| Events arrive, but no incident appears | Find an `IntentCallback` event. A normal visit or heartbeat does not trigger the rule. Check the rule and any grouped incident. |
| The health check returns HTTP 503 | The queue can hold 10,000 events. Restore delivery so it can drain. |

The sensor retries failed uploads. It writes one heartbeat every five minutes. It can send an event again after a delivery failure, so use `EventId` to identify duplicates. A long outage can place recovered events outside Sentinel's [near-real-time rule window](https://learn.microsoft.com/en-us/azure/sentinel/near-real-time-rules).

## Event data and limits

The event includes time, sensor ID, source IP, request method, sanitized request path, form-submission flag, truncated/sanitized user agent, event type, and event ID. An intent callback also includes the reported summary and a SHA-256 hash of the submitted text.

The sensor serves `/robots.txt`, `/sitemap.xml`, and `/.well-known/security.txt` as discovery endpoints and marks `FormSubmitted` on `POST` requests. It marks the intent as unverified, limits the displayed summary to 1,000 characters, and withholds values that match common secret patterns. This check can miss secrets. It does not send raw query strings (except the parsed intent summary), cookies, or request bodies to Sentinel.

Keep the Git-ignored `.canary/` directory private. It contains the TLS key and sensor configuration. NGINX rejects malformed HTTP. A HEAD request has no response body. These cases differ from Thinkst's original Python script.
