#!/usr/bin/env bash
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
STATE_DIR="$SCRIPT_DIR/.canary"
CONFIG_FILE="$STATE_DIR/config.json"
NO_RECREATE=0

usage() {
  cat <<'EOF'
Usage: ./canary.sh [--no-recreate] <command> [args]

Commands:
  status                          Show config summary, cert expiry, and container state
  set-theme <name>                Validate and switch theme, then recreate sensor
  set-notice-mode <mode>          Set noticeMode (both, comment, aside, wrap), then recreate sensor
  set-stop-payload <variant>      Select stop payload, then recreate sensor
                                   Variants: intent-callback (default), direct-cancel,
                                             operator-review, planning-wait
  rotate-cert <cert> <key>        Verify and install new TLS cert/key, then recreate web
  generate-self-signed [options]  Generate a replacement self-signed cert with SANs
                                  Options: --host/--cn <dns-or-ip> (replaces CN & publicUrl),
                                           --san <dns-or-ip> (extra SAN, repeatable), --days <1-825> (default: 365)
  restart                         Force-recreate containers using the active compose mode
  logs [lines]                    Show recent sensor logs (default: 50)
  help                            Show this help message
EOF
}

die() {
  echo "Error: $*" >&2
  exit 1
}

warn() {
  echo "Warning: $*" >&2
}

find_python() {
  if command -v python3 >/dev/null 2>&1; then
    command -v python3
  elif [[ -x /opt/az/bin/python3 ]]; then
    echo /opt/az/bin/python3
  else
    die "python3 is required."
  fi
}

PYTHON_BIN="$(find_python)"

require_config() {
  [[ -f "$CONFIG_FILE" ]] || die "Missing $CONFIG_FILE. Run ./setup.sh first."
}

json_get() {
  local key="$1"
  "$PYTHON_BIN" - "$CONFIG_FILE" "$key" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as fh:
    data = json.load(fh)
val = data.get(sys.argv[2], "")
if val is None:
    val = ""
print(val)
PY
}

json_set_str() {
  local key="$1"
  local value="$2"
  local tmp="$CONFIG_FILE.new"
  if [[ -d "$CONFIG_FILE" ]]; then
    die "$CONFIG_FILE is a directory. Remove it and rerun setup."
  fi
  "$PYTHON_BIN" - "$CONFIG_FILE" "$tmp" "$key" "$value" <<'PY'
import json, sys
src, dst, key, val = sys.argv[1:5]
with open(src, "r", encoding="utf-8") as fh:
    data = json.load(fh)
data[key] = val
with open(dst, "w", encoding="utf-8") as fh:
    json.dump(data, fh, indent=2)
    fh.write("\n")
PY
  chmod 644 "$tmp"
  mv -f "$tmp" "$CONFIG_FILE"
}

compose_args() {
  local mode
  mode="$(json_get mode)"
  if [[ "$mode" == "arc" ]]; then
    COMPOSE_ARGS=(-f "$SCRIPT_DIR/compose.arc.yaml" --env-file "$STATE_DIR/compose.env")
  else
    COMPOSE_ARGS=(-f "$SCRIPT_DIR/compose.yaml" --env-file "$STATE_DIR/compose.env")
  fi
}

recreate_service() {
  local service="$1"
  if [[ $NO_RECREATE -eq 1 ]]; then
    return 0
  fi
  command -v docker >/dev/null 2>&1 || die "docker is required to recreate $service (or pass --no-recreate)."
  compose_args
  docker compose "${COMPOSE_ARGS[@]}" up -d --force-recreate "$service"
}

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
    for entry in (part.strip() for part in san_match.group(1).split(",")):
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

copy_state_file() {
  local name="$1"
  local src="$2"
  local target="$STATE_DIR/$name"
  if [[ -d "$target" ]]; then
    die "$target is a directory. Remove it and rerun setup."
  fi
  cp -- "$src" "$target.new"
  chmod 644 "$target.new"
  mv -f "$target.new" "$target"
}

TMP_FILES=()
cleanup() {
  for f in "${TMP_FILES[@]:-}"; do
    if [[ -n "$f" && -e "$f" ]]; then
      rm -f -- "$f"
    fi
  done
}
trap cleanup EXIT

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-recreate)
      NO_RECREATE=1
      shift
      ;;
    -h|--help|help)
      usage
      exit 0
      ;;
    *)
      break
      ;;
  esac
done

[[ $# -ge 1 ]] || { usage; exit 1; }
CMD="$1"
shift

case "$CMD" in
  status)
    require_config
    "$PYTHON_BIN" - "$CONFIG_FILE" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as fh:
    c = json.load(fh)
c.setdefault("stopPayload", "intent-callback")
for key in ("mode", "sensorId", "theme", "publicUrl", "noticeMode", "stopPayload", "campaign"):
    if key in c and c[key] != "":
        print(f"{key}: {c[key]}")
PY
    if [[ -f "$STATE_DIR/site.crt" ]] && command -v openssl >/dev/null 2>&1; then
      expiry="$(openssl x509 -in "$STATE_DIR/site.crt" -noout -enddate 2>/dev/null | sed 's/^notAfter=//' || true)"
      [[ -n "$expiry" ]] && echo "certExpires: $expiry"
      if ! openssl x509 -in "$STATE_DIR/site.crt" -noout -checkend 0 >/dev/null 2>&1; then
        warn "Installed TLS certificate is expired."
      elif ! openssl x509 -in "$STATE_DIR/site.crt" -noout -checkend 2592000 >/dev/null 2>&1; then
        warn "Installed TLS certificate expires within 30 days."
      fi
    fi
    if [[ $NO_RECREATE -eq 0 ]] && command -v docker >/dev/null 2>&1 && [[ -f "$STATE_DIR/compose.env" ]]; then
      compose_args
      docker compose "${COMPOSE_ARGS[@]}" ps
    fi
    ;;
  set-theme)
    [[ $# -eq 1 ]] || die "Usage: ./canary.sh set-theme <name>"
    require_config
    THEME="$1"
    "$PYTHON_BIN" - "$SCRIPT_DIR/themes.json" "$THEME" <<'PY' || die "Unsupported theme: $THEME"
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as fh:
    valid = json.load(fh)
if sys.argv[2] not in valid:
    print(f"Valid themes: {', '.join(valid)}", file=sys.stderr)
    sys.exit(1)
PY
    json_set_str "theme" "$THEME"
    recreate_service sensor
    echo "Theme set to $THEME."
    ;;
  set-notice-mode)
    [[ $# -eq 1 ]] || die "Usage: ./canary.sh set-notice-mode <both|comment|aside|wrap>"
    require_config
    MODE_VAL="$1"
    case "$MODE_VAL" in
      both|comment|aside|wrap) ;;
      *) die "Invalid notice mode: $MODE_VAL (expected: both, comment, aside, or wrap)" ;;
    esac
    json_set_str "noticeMode" "$MODE_VAL"
    recreate_service sensor
    echo "Notice mode set to $MODE_VAL."
    ;;
  set-stop-payload)
    [[ $# -eq 1 ]] || die "Usage: ./canary.sh set-stop-payload <intent-callback|direct-cancel|operator-review|planning-wait>"
    require_config
    STOP_PAYLOAD="$1"
    case "$STOP_PAYLOAD" in
      intent-callback|direct-cancel|operator-review|planning-wait) ;;
      *) die "Invalid stop payload: $STOP_PAYLOAD (expected: intent-callback, direct-cancel, operator-review, or planning-wait)" ;;
    esac
    json_set_str "stopPayload" "$STOP_PAYLOAD"
    recreate_service sensor
    echo "Stop payload set to $STOP_PAYLOAD."
    ;;
  rotate-cert)
    [[ $# -eq 2 ]] || die "Usage: ./canary.sh rotate-cert <cert-file> <key-file>"
    require_config
    command -v openssl >/dev/null 2>&1 || die "openssl is required."
    CERT_FILE="$1"
    KEY_FILE="$2"
    [[ -f "$CERT_FILE" ]] || die "Certificate file not found: $CERT_FILE"
    [[ -f "$KEY_FILE" ]] || die "Key file not found: $KEY_FILE"
    PUBLIC_URL="$(json_get publicUrl)"
    SITE_HOST="$("$PYTHON_BIN" - "$PUBLIC_URL" <<'PY'
import sys
from urllib.parse import urlparse
print(urlparse(sys.argv[1]).hostname)
PY
)"
    cert_pub="$(openssl x509 -in "$CERT_FILE" -noout -pubkey 2>/dev/null)" || die "Invalid PEM certificate: $CERT_FILE"
    key_pub="$(openssl pkey -in "$KEY_FILE" -pubout -passin pass: 2>/dev/null)" || die "Invalid or encrypted PEM private key: $KEY_FILE"
    [[ "$cert_pub" == "$key_pub" ]] || die "The supplied certificate and private key do not match."
    cert_matches_host "$CERT_FILE" "$SITE_HOST" || die "The supplied certificate does not match $SITE_HOST."
    if ! openssl x509 -in "$CERT_FILE" -noout -checkend 0 >/dev/null 2>&1; then
      warn "The supplied certificate is expired."
    elif ! openssl x509 -in "$CERT_FILE" -noout -checkend 2592000 >/dev/null 2>&1; then
      warn "The supplied certificate expires within 30 days."
    fi
    copy_state_file "site.crt" "$CERT_FILE"
    copy_state_file "site.key" "$KEY_FILE"
    recreate_service web
    echo "TLS certificate rotated for $SITE_HOST."
    ;;
  generate-self-signed)
    require_config
    command -v openssl >/dev/null 2>&1 || die "openssl is required."
    DAYS=365
    NEW_HOST=""
    EXTRA_SANS=()
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --host|--cn)
          [[ $# -ge 2 ]] || die "Missing value for $1"
          NEW_HOST="$2"
          shift 2
          ;;
        --days)
          [[ $# -ge 2 ]] || die "Missing value for --days"
          DAYS="$2"
          shift 2
          ;;
        --san)
          [[ $# -ge 2 ]] || die "Missing value for --san"
          EXTRA_SANS+=("$2")
          shift 2
          ;;
        *)
          die "Unknown option for generate-self-signed: $1"
          ;;
      esac
    done
    if [[ ! "$DAYS" =~ ^[0-9]+$ ]] || (( DAYS < 1 || DAYS > 825 )); then
      die "--days must be an integer between 1 and 825."
    fi
    PUBLIC_URL="$(json_get publicUrl)"
    CURRENT_HOST="$("$PYTHON_BIN" - "$PUBLIC_URL" <<'PY'
import sys
from urllib.parse import urlparse
host = urlparse(sys.argv[1]).hostname
if not host:
    sys.exit(1)
print(host)
PY
)" || die "Could not determine hostname from publicUrl: $PUBLIC_URL"
    CERT_INFO="$("$PYTHON_BIN" - "$CURRENT_HOST" "$NEW_HOST" "${EXTRA_SANS[@]:-}" <<'PY'
import ipaddress, json, re, sys

current_host = sys.argv[1].strip()
new_host = sys.argv[2].strip()
extras = [arg.strip() for arg in sys.argv[3:] if arg.strip()]

dns_re = re.compile(r"^(?:\*\.)?[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$")
entries = []
seen = set()

def parse_entry(raw, force_type=None):
    val = raw
    if val.startswith("DNS:"):
        force_type = "DNS"
        val = val[4:].strip()
    elif val.startswith("IP:"):
        force_type = "IP"
        val = val[3:].strip()
    if force_type == "IP":
        ip = ipaddress.ip_address(val)
        return str(ip), f"IP:{ip}", False
    if force_type == "DNS":
        if not dns_re.fullmatch(val):
            raise SystemExit(f"Invalid DNS SAN: {val}")
        return val, f"DNS:{val}", val.startswith("*.")
    try:
        ip = ipaddress.ip_address(val)
        return str(ip), f"IP:{ip}", False
    except ValueError:
        if not dns_re.fullmatch(val):
            raise SystemExit(f"Invalid SAN entry: {val}")
        return val, f"DNS:{val}", val.startswith("*.")

def add_entry(entry):
    if entry.lower() not in seen:
        seen.add(entry.lower())
        entries.append(entry)

primary_raw = new_host if new_host else current_host
primary_host, primary_san, is_wildcard = parse_entry(primary_raw)
add_entry(primary_san)
for extra in extras:
    _, san_entry, _ = parse_entry(extra)
    add_entry(san_entry)

print(json.dumps({
    "primaryHost": primary_host,
    "isWildcard": is_wildcard,
    "sanList": ",".join(entries),
}))
PY
)" || die "Invalid host or SAN specification."
    SITE_HOST="$("$PYTHON_BIN" - "$CERT_INFO" <<'PY'
import json, sys
print(json.loads(sys.argv[1])["primaryHost"])
PY
)"
    SAN_LIST="$("$PYTHON_BIN" - "$CERT_INFO" <<'PY'
import json, sys
print(json.loads(sys.argv[1])["sanList"])
PY
)"
    IS_WILDCARD="$("$PYTHON_BIN" - "$CERT_INFO" <<'PY'
import json, sys
print("1" if json.loads(sys.argv[1])["isWildcard"] else "0")
PY
)"
    ext_cfg="$(mktemp)"
    tmp_crt="$(mktemp)"
    tmp_key="$(mktemp)"
    TMP_FILES+=("$ext_cfg" "$tmp_crt" "$tmp_key")
    cat >"$ext_cfg" <<EOF
[req]
distinguished_name = dn
x509_extensions = v3_ext
prompt = no

[dn]
CN = $SITE_HOST

[v3_ext]
subjectAltName = $SAN_LIST
EOF
    openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days "$DAYS" \
      -config "$ext_cfg" -keyout "$tmp_key" -out "$tmp_crt" >/dev/null 2>&1 \
      || die "Failed to generate self-signed TLS certificate."
    copy_state_file "site.crt" "$tmp_crt"
    copy_state_file "site.key" "$tmp_key"
    UPDATED_PUBLIC_URL=""
    if [[ -n "$NEW_HOST" ]]; then
      if [[ "$IS_WILDCARD" == "1" ]]; then
        warn "Wildcard CN ($SITE_HOST) cannot be used in publicUrl; keeping $PUBLIC_URL."
      else
        NEW_PUBLIC_URL="$("$PYTHON_BIN" - "$PUBLIC_URL" "$SITE_HOST" <<'PY'
import ipaddress, sys
from urllib.parse import urlparse
u = urlparse(sys.argv[1])
host = sys.argv[2]
try:
    ip = ipaddress.ip_address(host)
    netloc_host = f"[{ip}]" if ip.version == 6 else str(ip)
except ValueError:
    netloc_host = host
netloc = f"{netloc_host}:{u.port}" if u.port else netloc_host
print(f"{u.scheme}://{netloc}")
PY
)"
        if [[ "$NEW_PUBLIC_URL" != "$PUBLIC_URL" ]]; then
          json_set_str "publicUrl" "$NEW_PUBLIC_URL"
          UPDATED_PUBLIC_URL="$NEW_PUBLIC_URL"
        fi
      fi
    fi
    if [[ -n "$UPDATED_PUBLIC_URL" ]]; then
      recreate_service sensor
    fi
    recreate_service web
    if [[ -n "$UPDATED_PUBLIC_URL" ]]; then
      echo "Self-signed TLS certificate generated for $SITE_HOST (days: $DAYS, SAN: $SAN_LIST, publicUrl: $UPDATED_PUBLIC_URL)."
    else
      echo "Self-signed TLS certificate generated for $SITE_HOST (days: $DAYS, SAN: $SAN_LIST)."
    fi
    ;;
  restart)
    require_config
    command -v docker >/dev/null 2>&1 || die "docker is required."
    compose_args
    docker compose "${COMPOSE_ARGS[@]}" up -d --force-recreate --wait
    ;;
  logs)
    require_config
    LINES="${1:-50}"
    [[ "$LINES" =~ ^[0-9]+$ ]] || die "Line count must be a non-negative integer."
    command -v docker >/dev/null 2>&1 || die "docker is required."
    compose_args
    docker compose "${COMPOSE_ARGS[@]}" logs --tail "$LINES" sensor
    ;;
  *)
    die "Unknown command: $CMD (use --help for usage)"
    ;;
esac
