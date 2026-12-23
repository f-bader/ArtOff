#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

usage() {
  cat <<'EOF'
Usage: ./setup.sh [options]

Azure / Sentinel mode:
  -g, --resource-group <name>     Azure resource group containing the workspace
  -w, --workspace <name>          Log Analytics workspace name
      --host-resource-id <id>     Azure VM or Arc machine resource ID override

Local test mode:
      --local-only                Run locally without Azure or Sentinel ingestion

Optional settings:
      --sensor-id <id>            Sensor identifier (default: host short name)
      --bind-address <ipv4>       IPv4 bind address (default: 127.0.0.1)
      --port <1-65535>            HTTPS port (default: 8443)
      --theme <name>              Sign-in theme (default: saved theme or default)
      --public-url <url>          Public HTTP(S) origin advertised in first response
      --trusted-proxy <cidr>      Allowlisted reverse-proxy CIDR for X-Forwarded-For (repeatable, Arc mode)
      --certificate-file <path>   PEM certificate file (must pair with --key-file)
      --key-file <path>           Unencrypted PEM private key file
  -h, --help                      Show this help message
EOF
}

die() {
  echo "Error: $*" >&2
  exit 1
}

warn() {
  echo "Warning: $*" >&2
}

for env_name in BIND_ADDRESS HTTPS_PORT PROBE_ADDRESS HIMDS_GID; do
  if printenv "$env_name" >/dev/null 2>&1; then
    die "Unset $env_name in your environment so it cannot override setup parameters."
  fi
done

RESOURCE_GROUP=""
WORKSPACE=""
HOST_RESOURCE_ID=""
LOCAL_ONLY=0
SENSOR_ID=""
SENSOR_ID_SET=0
BIND_ADDRESS="127.0.0.1"
PORT="8443"
THEME=""
THEME_SET=0
PUBLIC_URL=""
TRUSTED_PROXIES=()
CERT_FILE=""
KEY_FILE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    -g|--resource-group)
      [[ $# -ge 2 ]] || die "Missing value for $1"
      RESOURCE_GROUP="$2"
      shift 2
      ;;
    -w|--workspace)
      [[ $# -ge 2 ]] || die "Missing value for $1"
      WORKSPACE="$2"
      shift 2
      ;;
    --host-resource-id)
      [[ $# -ge 2 ]] || die "Missing value for $1"
      HOST_RESOURCE_ID="$2"
      shift 2
      ;;
    --local-only)
      LOCAL_ONLY=1
      shift
      ;;
    --sensor-id)
      [[ $# -ge 2 ]] || die "Missing value for $1"
      SENSOR_ID="$2"
      SENSOR_ID_SET=1
      shift 2
      ;;
    --bind-address)
      [[ $# -ge 2 ]] || die "Missing value for $1"
      BIND_ADDRESS="$2"
      shift 2
      ;;
    --port)
      [[ $# -ge 2 ]] || die "Missing value for $1"
      PORT="$2"
      shift 2
      ;;
    --theme)
      [[ $# -ge 2 ]] || die "Missing value for $1"
      THEME="$2"
      THEME_SET=1
      shift 2
      ;;
    --public-url)
      [[ $# -ge 2 ]] || die "Missing value for $1"
      PUBLIC_URL="$2"
      shift 2
      ;;
    --trusted-proxy)
      [[ $# -ge 2 ]] || die "Missing value for $1"
      TRUSTED_PROXIES+=("$2")
      shift 2
      ;;
    --certificate-file)
      [[ $# -ge 2 ]] || die "Missing value for $1"
      CERT_FILE="$2"
      shift 2
      ;;
    --key-file)
      [[ $# -ge 2 ]] || die "Missing value for $1"
      KEY_FILE="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "Unknown option: $1 (use --help for usage)"
      ;;
  esac
done

if [[ $LOCAL_ONLY -eq 1 ]]; then
  if [[ -n "$RESOURCE_GROUP" || -n "$WORKSPACE" || -n "$HOST_RESOURCE_ID" ]]; then
    die "--local-only cannot be combined with --resource-group, --workspace, or --host-resource-id."
  fi
else
  if [[ -z "$RESOURCE_GROUP" || -z "$WORKSPACE" ]]; then
    die "--resource-group and --workspace are required unless --local-only is set."
  fi
fi

if [[ $SENSOR_ID_SET -eq 1 && ! "$SENSOR_ID" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$ ]]; then
  die "SensorId must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$."
fi

if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  die "Port must be an integer between 1 and 65535."
fi

if [[ ( -n "$CERT_FILE" && -z "$KEY_FILE" ) || ( -z "$CERT_FILE" && -n "$KEY_FILE" ) ]]; then
  die "Supply both --certificate-file and --key-file together."
fi

PYTHON_BIN=""
if command -v python3 >/dev/null 2>&1; then
  PYTHON_BIN="$(command -v python3)"
elif [[ -x /opt/az/bin/python3 ]]; then
  PYTHON_BIN="/opt/az/bin/python3"
else
  die "python3 is required."
fi

if [[ $THEME_SET -eq 1 ]]; then
  if ! "$PYTHON_BIN" - "$SCRIPT_DIR/themes.json" "$THEME" <<'PY'; then
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as fh:
    valid = json.load(fh)
if sys.argv[2] not in valid:
    print(f"Valid themes: {', '.join(valid)}", file=sys.stderr)
    sys.exit(1)
PY
    die "Unsupported theme: $THEME"
  fi
fi

command -v docker >/dev/null 2>&1 || die "docker is required."
command -v openssl >/dev/null 2>&1 || die "openssl is required."
command -v curl >/dev/null 2>&1 || die "curl is required."
if [[ $LOCAL_ONLY -eq 0 ]]; then
  command -v az >/dev/null 2>&1 || die "Azure CLI (az) is required."
fi

"$PYTHON_BIN" - "$BIND_ADDRESS" <<'PY' || die "Specify an IPv4 bind address."
import ipaddress, sys
ip = ipaddress.ip_address(sys.argv[1])
if ip.version != 4:
    sys.exit(1)
PY

if [[ -n "$PUBLIC_URL" ]]; then
  PUBLIC_URL="$("$PYTHON_BIN" - "$PUBLIC_URL" <<'PY' || exit 1
import sys
from urllib.parse import urlparse

raw = sys.argv[1]
u = urlparse(raw)
if u.scheme not in ("http", "https") or not u.netloc:
    sys.exit(1)
if u.path not in ("", "/") or u.params or u.query or u.fragment or u.username is not None or u.password is not None:
    sys.exit(1)
print(f"{u.scheme}://{u.netloc}")
PY
)" || die "PublicUrl must be an absolute HTTP(S) origin with no path, query, credentials, or fragment."
fi

for proxy_cidr in "${TRUSTED_PROXIES[@]:-}"; do
  [[ -n "$proxy_cidr" ]] || continue
  "$PYTHON_BIN" - "$proxy_cidr" <<'PY' || die "Invalid --trusted-proxy CIDR: $proxy_cidr"
import ipaddress, sys
ipaddress.ip_network(sys.argv[1], strict=False)
PY
done

if [[ "$BIND_ADDRESS" == "0.0.0.0" && -z "$PUBLIC_URL" ]]; then
  die "--public-url is required when binding all interfaces (0.0.0.0)."
fi

if [[ -n "$CERT_FILE" ]]; then
  [[ -f "$CERT_FILE" ]] || die "Certificate file not found: $CERT_FILE"
  [[ -f "$KEY_FILE" ]] || die "Key file not found: $KEY_FILE"
  CERT_FILE="$(cd -- "$(dirname -- "$CERT_FILE")" && pwd)/$(basename -- "$CERT_FILE")"
  KEY_FILE="$(cd -- "$(dirname -- "$KEY_FILE")" && pwd)/$(basename -- "$KEY_FILE")"
fi

TMP_FILES=()
cleanup() {
  for f in "${TMP_FILES[@]:-}"; do
    [[ -n "$f" && -e "$f" ]] && rm -f -- "$f"
  done
}
trap cleanup EXIT

make_temp() {
  local tmp
  tmp="$(mktemp)"
  TMP_FILES+=("$tmp")
  printf '%s' "$tmp"
}

cd "$SCRIPT_DIR"

docker compose version >/dev/null
os_type="$(docker info --format '{{.OSType}}')"
[[ "$os_type" == "linux" ]] || die "Docker must be running Linux containers (got '$os_type')."

STATE_DIR="$SCRIPT_DIR/.canary"
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

write_sensor_file() {
  local name="$1"
  local content="$2"
  local target="$STATE_DIR/$name"
  if [[ -d "$target" ]]; then
    die "$target is a directory (likely created by an earlier Docker mount). Remove it and rerun setup."
  fi
  printf '%s' "$content" > "$target.new"
  chmod 644 "$target.new"
  mv -f "$target.new" "$target"
}

copy_sensor_file() {
  local name="$1"
  local src="$2"
  local target="$STATE_DIR/$name"
  if [[ -d "$target" ]]; then
    die "$target is a directory (likely created by an earlier Docker mount). Remove it and rerun setup."
  fi
  cp -- "$src" "$target.new"
  chmod 644 "$target.new"
  mv -f "$target.new" "$target"
}

json_get() {
  local json_payload="$1"
  local dotted_path="$2"
  JSON_PAYLOAD="$json_payload" "$PYTHON_BIN" - "$dotted_path" <<'PY'
import json, os, sys
raw = os.environ.get("JSON_PAYLOAD", "")
if not raw.strip():
    print("")
    sys.exit(0)
cur = json.loads(raw)
for part in sys.argv[1].split("."):
    if isinstance(cur, dict):
        cur = cur.get(part)
    else:
        cur = None
        break
if cur is None:
    print("")
elif isinstance(cur, bool):
    print("true" if cur else "false")
else:
    print(cur)
PY
}

SAVED_JSON=""
if [[ -f "$STATE_DIR/config.json" ]]; then
  SAVED_JSON="$(cat "$STATE_DIR/config.json")"
fi

SAVED_THEME="$(json_get "$SAVED_JSON" "theme")"
SAVED_STOP_PAYLOAD="$(json_get "$SAVED_JSON" "stopPayload")"
SAVED_SENSOR_ID="$(json_get "$SAVED_JSON" "sensorId")"
SAVED_PUBLIC_URL="$(json_get "$SAVED_JSON" "publicUrl")"
SAVED_MODE="$(json_get "$SAVED_JSON" "mode")"
SAVED_WORKSPACE_ID="$(json_get "$SAVED_JSON" "workspaceId")"

if [[ $SENSOR_ID_SET -eq 0 ]]; then
  if [[ -n "$SAVED_SENSOR_ID" ]]; then
    SENSOR_ID="$SAVED_SENSOR_ID"
  else
    SENSOR_ID="$(hostname -s 2>/dev/null || hostname)"
  fi
fi
if [[ ! "$SENSOR_ID" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$ ]]; then
  die "SensorId must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$."
fi

if [[ $THEME_SET -eq 1 ]]; then
  SELECTED_THEME="$THEME"
elif [[ -n "$SAVED_THEME" ]]; then
  SELECTED_THEME="$SAVED_THEME"
else
  SELECTED_THEME="default"
fi
if ! "$PYTHON_BIN" - "$SCRIPT_DIR/themes.json" "$SELECTED_THEME" <<'PY'; then
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as fh:
    valid = json.load(fh)
if sys.argv[2] not in valid:
    print(f"Valid themes: {', '.join(valid)}", file=sys.stderr)
    sys.exit(1)
PY
  die "Unsupported theme: $SELECTED_THEME"
fi

if [[ -n "$PUBLIC_URL" ]]; then
  ADVERTISED="$PUBLIC_URL"
elif [[ -n "$SAVED_PUBLIC_URL" ]]; then
  ADVERTISED="$SAVED_PUBLIC_URL"
else
  ADVERTISED="https://${BIND_ADDRESS}:${PORT}"
fi

SITE_HOST="$("$PYTHON_BIN" - "$ADVERTISED" <<'PY'
import sys
from urllib.parse import urlparse
print(urlparse(sys.argv[1]).hostname)
PY
)"

cert_matches_host() {
  local cert_path="$1"
  local host="$2"
  local cert_text
  cert_text="$(openssl x509 -in "$cert_path" -noout -text 2>/dev/null)" || return 1
  CERT_TEXT="$cert_text" "$PYTHON_BIN" - "$host" <<'PY'
import ipaddress, os, re, sys

host = sys.argv[1].lower()
text = os.environ["CERT_TEXT"]

host_ip = None
try:
    host_ip = ipaddress.ip_address(host)
except ValueError:
    pass

san_match = re.search(r"X509v3 Subject Alternative Name:(?:\s*critical)?\s*\n\s*(.+)", text)
if san_match:
    entries = [part.strip() for part in san_match.group(1).split(",")]
    for entry in entries:
        if entry.startswith("DNS:") and host_ip is None:
            pattern = entry[4:].strip().lower()
            if pattern == host or (pattern.startswith("*.") and "." in host and host.split(".", 1)[1] == pattern[2:] and "." not in host.split(".", 1)[0]):
                sys.exit(0)
        elif entry.startswith("IP Address:") and host_ip is not None:
            try:
                if ipaddress.ip_address(entry[11:].strip()) == host_ip:
                    sys.exit(0)
            except ValueError:
                pass
    sys.exit(1)

subj_match = re.search(r"Subject:.*?CN\s*=\s*([^\s,/]+)", text)
if subj_match and host_ip is None and subj_match.group(1).strip().lower() == host:
    sys.exit(0)
sys.exit(1)
PY
}

set_site_certificate() {
  if [[ -n "$CERT_FILE" ]]; then
    local cert_pub key_pub
    cert_pub="$(openssl x509 -in "$CERT_FILE" -noout -pubkey 2>/dev/null)" || die "Invalid PEM certificate: $CERT_FILE"
    key_pub="$(openssl pkey -in "$KEY_FILE" -pubout -passin pass: 2>/dev/null)" || die "Invalid or encrypted PEM private key: $KEY_FILE"
    [[ "$cert_pub" == "$key_pub" ]] || die "The supplied certificate and private key do not match."
    cert_matches_host "$CERT_FILE" "$SITE_HOST" || die "The supplied certificate does not match $SITE_HOST."
    if ! openssl x509 -in "$CERT_FILE" -noout -checkend 0 >/dev/null 2>&1; then
      warn "The supplied certificate is expired."
    elif ! openssl x509 -in "$CERT_FILE" -noout -checkend 2592000 >/dev/null 2>&1; then
      warn "The supplied certificate expires within 30 days."
    fi
    copy_sensor_file "site.crt" "$CERT_FILE"
    copy_sensor_file "site.key" "$KEY_FILE"
    return
  fi

  local installed_cert="$STATE_DIR/site.crt"
  local installed_key="$STATE_DIR/site.key"
  if [[ -f "$installed_cert" && -f "$installed_key" ]]; then
    if cert_matches_host "$installed_cert" "$SITE_HOST" && openssl x509 -in "$installed_cert" -noout -checkend 2592000 >/dev/null 2>&1; then
      local subj iss
      subj="$(openssl x509 -in "$installed_cert" -noout -subject -nameopt RFC2253 2>/dev/null | sed 's/^subject= *//' || true)"
      iss="$(openssl x509 -in "$installed_cert" -noout -issuer -nameopt RFC2253 2>/dev/null | sed 's/^issuer= *//' || true)"
      if [[ ! ( "$subj" == "CN=localhost" && "$iss" == "CN=localhost" && "$SITE_HOST" != "localhost" ) ]]; then
        return
      fi
    fi
  fi

  local san_list ext_cfg tmp_crt tmp_key
  san_list="$("$PYTHON_BIN" - "$SITE_HOST" "$BIND_ADDRESS" <<'PY'
import ipaddress, sys
site_host, bind_addr = sys.argv[1], sys.argv[2]
entries = []
site_ip = None
try:
    site_ip = ipaddress.ip_address(site_host)
    entries.append(f"IP:{site_ip}")
except ValueError:
    entries.append(f"DNS:{site_host}")
if site_host != "localhost":
    entries.append("DNS:localhost")
if site_host != "127.0.0.1":
    entries.append("IP:127.0.0.1")
bind_ip = ipaddress.ip_address(bind_addr)
if bind_addr not in ("0.0.0.0", "127.0.0.1") and bind_ip != site_ip:
    entries.append(f"IP:{bind_addr}")
print(",".join(entries))
PY
)"

  ext_cfg="$(make_temp)"
  tmp_crt="$(make_temp)"
  tmp_key="$(make_temp)"
  cat >"$ext_cfg" <<EOF
[req]
distinguished_name = dn
x509_extensions = v3_ext
prompt = no

[dn]
CN = $SITE_HOST

[v3_ext]
subjectAltName = $san_list
EOF

  openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 365 \
    -config "$ext_cfg" -keyout "$tmp_key" -out "$tmp_crt" >/dev/null 2>&1 \
    || die "Failed to generate self-signed TLS certificate."

  copy_sensor_file "site.crt" "$tmp_crt"
  copy_sensor_file "site.key" "$tmp_key"
}

set_site_certificate

invoke_az_json() {
  local out
  out="$(az "$@" --only-show-errors --output json)" || die "Azure CLI command failed: az $*"
  printf '%s' "$out"
}

HIMDS_GID=""
IDENTITY_MODE=""
PRINCIPAL_ID=""

get_host_identity() {
  local azcmagent_bin=""
  if command -v azcmagent >/dev/null 2>&1; then
    azcmagent_bin="$(command -v azcmagent)"
  elif [[ -x /opt/azcmagent/bin/azcmagent ]]; then
    azcmagent_bin="/opt/azcmagent/bin/azcmagent"
  fi

  local resource_id=""
  if [[ -n "$HOST_RESOURCE_ID" ]]; then
    resource_id="$HOST_RESOURCE_ID"
  elif [[ -n "$azcmagent_bin" ]]; then
    local agent_json status sub rg rname
    agent_json="$("$azcmagent_bin" show --json)" || die "Failed to query azcmagent status."
    status="$(json_get "$agent_json" "status")"
    [[ "$status" == "Connected" ]] || die "Connect this Linux host to Azure Arc before setup (status: ${status:-unknown})."
    resource_id="$(json_get "$agent_json" "resourceId")"
    if [[ -z "$resource_id" ]]; then
      sub="$(json_get "$agent_json" "subscriptionId")"
      rg="$(json_get "$agent_json" "resourceGroup")"
      rname="$(json_get "$agent_json" "resourceName")"
      resource_id="/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.HybridCompute/machines/${rname}"
    fi
  else
    local metadata
    metadata="$(curl -fsS --noproxy '*' --max-time 3 -H 'Metadata: true' \
      'http://169.254.169.254/metadata/instance/compute?api-version=2021-02-01' 2>/dev/null)" \
      || die "Run setup on an Azure VM or an Arc-enabled Linux server, or supply --host-resource-id."
    resource_id="$(json_get "$metadata" "resourceId")"
  fi

  if [[ "$resource_id" == */providers/Microsoft.HybridCompute/machines/* ]]; then
    [[ -d /var/opt/azcmagent/tokens ]] || die "Azure Arc identity challenge directory (/var/opt/azcmagent/tokens) is missing."
    local group_entry
    group_entry="$(getent group himds || true)"
    [[ -n "$group_entry" ]] || die "Azure Arc himds group is missing."
    # getent group format: name:passwd:gid:members -> third field
    IFS=':' read -r _ _ HIMDS_GID _ <<<"$group_entry"
    [[ -n "$HIMDS_GID" ]] || die "Could not determine himds GID."
    IDENTITY_MODE="arc"
  elif [[ "$resource_id" == */providers/Microsoft.Compute/virtualMachines/* ]]; then
    IDENTITY_MODE="vm"
  else
    die "HostResourceId must identify an Azure VM or Arc-enabled server."
  fi

  local host_json
  host_json="$(invoke_az_json resource show --ids "$resource_id")"
  PRINCIPAL_ID="$(json_get "$host_json" "identity.principalId")"
  [[ -n "$PRINCIPAL_ID" ]] || die "Enable the host system-assigned managed identity before setup."
}

if [[ $LOCAL_ONLY -eq 0 ]]; then
  account_json="$(invoke_az_json account show)"
  env_name="$(json_get "$account_json" "environmentName")"
  [[ "$env_name" == "AzureCloud" ]] || die "Only public Azure (AzureCloud) is supported."
  get_host_identity
  MODE="$IDENTITY_MODE"
else
  MODE="local"
fi

if [[ -n "$SAVED_MODE" && "$SAVED_MODE" != "local" && "$SAVED_MODE" != "$MODE" ]]; then
  die "The existing sensor uses another identity mode ($SAVED_MODE). Use a fresh checkout for this host."
fi

if [[ "$BIND_ADDRESS" == "0.0.0.0" ]]; then
  PROBE_ADDRESS="127.0.0.1"
else
  PROBE_ADDRESS="$BIND_ADDRESS"
fi

COMPOSE_ENV="BIND_ADDRESS=${BIND_ADDRESS}
HTTPS_PORT=${PORT}
PROBE_ADDRESS=${PROBE_ADDRESS}
HIMDS_GID=${HIMDS_GID}
"
write_sensor_file "compose.env" "$COMPOSE_ENV"

if [[ "$MODE" == "arc" ]]; then
  if [[ "$PORT" -eq 3000 ]]; then
    die "Port 3000 is reserved for the sensor."
  fi
  trusted_block=""
  if [[ ${#TRUSTED_PROXIES[@]} -gt 0 ]]; then
    trusted_block="$(printf 'set_real_ip_from %s;\n    ' "${TRUSTED_PROXIES[@]}")real_ip_header X-Forwarded-For;
    real_ip_recursive on;"
  fi
  arc_nginx="$("$PYTHON_BIN" - "$BIND_ADDRESS" "$PORT" "$PROBE_ADDRESS" "$trusted_block" nginx.arc.conf.template <<'PY'
import sys
bind_addr, port, probe_addr, trusted_block, tpl_path = sys.argv[1:6]
with open(tpl_path, "r", encoding="utf-8") as fh:
    conf = fh.read()
conf = (
    conf.replace("__BIND_ADDRESS__", bind_addr)
        .replace("__PORT__", port)
        .replace("__PROBE_ADDRESS__", probe_addr)
)
if trusted_block:
    conf = conf.replace("# __TRUSTED_PROXIES__", trusted_block)
sys.stdout.write(conf)
PY
)"
  write_sensor_file "nginx.arc.conf" "$arc_nginx"
  COMPOSE_ARGS=(-f compose.arc.yaml --env-file .canary/compose.env)
else
  COMPOSE_ARGS=(--env-file .canary/compose.env)
fi

docker compose "${COMPOSE_ARGS[@]}" config --quiet
docker compose "${COMPOSE_ARGS[@]}" pull

WS_ID=""
WS_CUSTOMER_ID=""
WS_LOCATION=""
ENDPOINT=""
RULE_ID=""

if [[ $LOCAL_ONLY -eq 0 ]]; then
  ws_json="$(invoke_az_json monitor log-analytics workspace show --resource-group "$RESOURCE_GROUP" --workspace-name "$WORKSPACE")"
  WS_ID="$(json_get "$ws_json" "id")"
  WS_CUSTOMER_ID="$(json_get "$ws_json" "customerId")"
  WS_LOCATION="$(json_get "$ws_json" "location")"
  if [[ -n "$SAVED_WORKSPACE_ID" && "$SAVED_WORKSPACE_ID" != "$WS_ID" ]]; then
    die "This directory is already associated with another workspace."
  fi
  echo "Configuring $WS_ID"
  invoke_az_json rest --method get --url "https://management.azure.com${WS_ID}/providers/Microsoft.SecurityInsights/onboardingStates/default?api-version=2024-03-01" >/dev/null
  deploy_json="$(invoke_az_json deployment group create \
    --resource-group "$RESOURCE_GROUP" \
    --name artoff-ingestion \
    --template-file azure/ingestion.bicep \
    --parameters "workspaceName=$WORKSPACE" "location=$WS_LOCATION" "principalId=$PRINCIPAL_ID")"
  ENDPOINT="$(json_get "$deploy_json" "properties.outputs.endpoint.value")"
  RULE_ID="$(json_get "$deploy_json" "properties.outputs.ruleId.value")"
  if [[ -z "$ENDPOINT" || -z "$RULE_ID" ]]; then
    die "The DCR did not return an ingestion endpoint and immutable ID."
  fi
fi

CONFIG_JSON="$("$PYTHON_BIN" - "$MODE" "$SENSOR_ID" "$ADVERTISED" "$SELECTED_THEME" "$WS_ID" "$ENDPOINT" "$RULE_ID" "$SAVED_STOP_PAYLOAD" <<'PY'
import json, sys
mode, sensor_id, public_url, theme, ws_id, endpoint, rule_id, stop_payload = sys.argv[1:9]
cfg = {
    "mode": mode,
    "sensorId": sensor_id,
    "publicUrl": public_url,
    "theme": theme,
}
if stop_payload:
    cfg["stopPayload"] = stop_payload
if mode != "local":
    cfg["workspaceId"] = ws_id
    cfg["endpoint"] = endpoint
    cfg["ruleId"] = rule_id
print(json.dumps(cfg, indent=2))
PY
)"
write_sensor_file "config.json" "$CONFIG_JSON"

if ! docker compose "${COMPOSE_ARGS[@]}" up -d --force-recreate --remove-orphans --wait --wait-timeout 90; then
  warn "Containers failed to become healthy. Inspect logs with: docker compose ${COMPOSE_ARGS[*]} logs"
  exit 1
fi

PROBE_URL="https://${PROBE_ADDRESS}:${PORT}/"
HDR_FILE="$(make_temp)"
curl -kfsS --noproxy '*' --max-time 10 -D "$HDR_FILE" -o /dev/null "$PROBE_URL" \
  || die "HTTPS probe to $PROBE_URL failed."
EVENT_ID="$(awk -F': *' 'tolower($1)=="x-event-id" {gsub(/\r/,"",$2); print $2; exit}' "$HDR_FILE")"
[[ -n "$EVENT_ID" ]] || die "HTTPS probe succeeded but X-Event-Id header was missing."
[[ "$EVENT_ID" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]] \
  || die "HTTPS probe returned an invalid X-Event-Id header: $EVENT_ID"
echo "HTTPS ready at $PROBE_URL (advertised PublicUrl: $ADVERTISED). Probe ID $EVENT_ID"

wait_for_ingestion() {
  local event_id="$1"
  local token_json token query_uri body_json deadline now resp http_status resp_body row_count err_code
  token_json="$(invoke_az_json account get-access-token --resource https://api.loganalytics.io)"
  token="$(json_get "$token_json" "accessToken")"
  query_uri="https://api.loganalytics.azure.com/v1/workspaces/${WS_CUSTOMER_ID}/query"
  body_json="$("$PYTHON_BIN" - "$event_id" <<'PY'
import json, sys
print(json.dumps({
    "query": f"WebCanary_CL | where EventId == '{sys.argv[1]}' | take 1",
    "timespan": "PT1H",
}))
PY
)"
  deadline=$(( $(date +%s) + 600 ))
  while true; do
    resp="$(curl -sS --max-time 30 -X POST "$query_uri" \
      -H "Authorization: Bearer $token" \
      -H "Content-Type: application/json" \
      -d "$body_json" \
      -w $'\n%{http_code}' || true)"
    http_status="${resp##*$'\n'}"
    resp_body="${resp%$'\n'*}"
    if [[ "$http_status" == "200" ]]; then
      row_count="$(RESP_BODY="$resp_body" "$PYTHON_BIN" - <<'PY' 2>/dev/null || echo 0
import json, os
data = json.loads(os.environ.get("RESP_BODY", "{}"))
tables = data.get("tables") or []
print(len(tables[0].get("rows", [])) if tables else 0)
PY
)"
      if (( row_count > 0 )); then
        return 0
      fi
    elif [[ "$http_status" == "401" || "$http_status" == "403" ]]; then
      die "Workspace query denied ($http_status). Check Logs read access."
    else
      err_code="$(json_get "$resp_body" "error.code" 2>/dev/null || true)"
      warn "Workspace query returned ${http_status:-error} ${err_code}"
    fi
    now="$(date +%s)"
    (( now >= deadline )) && break
    sleep 20
  done
  die "Event $event_id not found after 10 minutes. Check docker compose ${COMPOSE_ARGS[*]} logs sensor and rerun setup after RBAC propagation."
}

if [[ $LOCAL_ONLY -eq 0 ]]; then
  echo "Waiting up to 10 minutes for the visit in WebCanary_CL. The probe does not trigger an incident."
  wait_for_ingestion "$EVENT_ID"
  invoke_az_json deployment group create \
    --resource-group "$RESOURCE_GROUP" \
    --name artoff-alert \
    --template-file azure/alert.bicep \
    --parameters "workspaceName=$WORKSPACE" >/dev/null
  echo "Ingestion verified. The Sentinel callback rule is deployed."
fi
