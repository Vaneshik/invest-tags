#!/usr/bin/env bash
# Manual DNS-01 for a private LAN site. No DNS provider credentials.
set -euo pipefail
set +x
umask 077
cd -- "$(dirname -- "$0")/.."
fail() { printf '%s\n' "$*" >&2; exit 1; }
(( EUID == 0 )) || fail 'Run from a trusted checkout as root.'
[[ $# == 2 ]] || fail 'Usage: bash scripts/lan-cert.sh request|status|finish|install HOSTNAME'
action="$1"
domain="$2"
[[ "$domain" =~ ^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9][a-z0-9-]*$ ]] || fail 'Expected a DNS name.'
[[ ! -L acme && ! -L tls ]] || fail 'Expected local directories.'
image=certbot/certbot:v5.11.0@sha256:4f127fb6dd85678252f90895a50ff724508d0623f159c8c846fb4203a012b430
certdir="$PWD/acme/config/live/$domain"

request_cert() {
  install -d -m 700 acme acme/config acme/requests
  if [[ -s acme/latest ]]; then
    last=$(<acme/latest)
    if [[ -f "$last/name" ]] && [[ "$(docker inspect -f '{{.State.Running}}' "$(<"$last/name")" 2>/dev/null || true)" == true ]]; then
      fail 'A DNS validation is already pending. Use status or finish.'
    fi
  fi
  local dir job
  dir=$(mktemp -d "$PWD/acme/requests/dns-XXXXXXXX")
  job=invest-tags-acme-$(basename "$dir" | tr '[:upper:]' '[:lower:]')
  printf '%s\n' "$domain" > "$dir/domain"
  printf '%s\n' "$job" > "$dir/name"
  cat > "$dir/prepare.sh" <<'HOOK'
#!/bin/sh
set -eu
umask 077
test "$CERTBOT_DOMAIN" = "$(cat /request/domain)"
printf '%s\n' "$CERTBOT_VALIDATION" > /request/record.txt
i=0
while test "$i" -lt 43200; do
  test ! -f /request/verified || exit 0
  sleep 2
  i=$((i+1))
done
exit 1
HOOK
  chmod 700 "$dir/prepare.sh"
  printf '%s\n' "$dir" > acme/latest
  docker run --name "$job" --label invest-tags-acme=yes -d \
    --cap-drop ALL --security-opt no-new-privileges --read-only --ulimit core=0 \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 \
    --tmpfs /var/log/letsencrypt:rw,noexec,nosuid,nodev,size=16m \
    --tmpfs /var/lib/letsencrypt:rw,noexec,nosuid,nodev,size=16m \
    -v "$PWD/acme/config:/etc/letsencrypt" -v "$dir:/request" "$image" \
    certonly --server https://acme-v02.api.letsencrypt.org/directory \
    -n --agree-tos --no-eff-email --manual --preferred-challenges dns \
    --manual-auth-hook /request/prepare.sh --key-type ecdsa \
    --keep-until-expiring --cert-name "$domain" -d "$domain" >/dev/null
}

install_cert() {
  local ssl chain key certpub keypub
  ssl="${OPENSSL:-openssl}"
  chain="$certdir/fullchain.pem"
  key="$certdir/privkey.pem"
  [[ -s "$chain" && -s "$key" ]] || fail 'Certificate or key not found.'
  "$ssl" verify -purpose sslserver -verify_hostname "$domain" -untrusted "$chain" "$chain"
  certpub=$("$ssl" x509 -in "$chain" -pubkey -noout)
  keypub=$("$ssl" pkey -in "$key" -pubout)
  [[ -n "$certpub" && "$certpub" == "$keypub" ]] || fail 'Mismatched certificate and key.'
  install -d -m 700 tls
  install -m 600 "$chain" tls/fullchain.next
  install -m 600 "$key" tls/privkey.next
  mv -T tls/privkey.next tls/privkey.pem
  mv -T tls/fullchain.next tls/fullchain.pem
  "$ssl" x509 -in tls/fullchain.pem -noout -subject -issuer -dates
  printf '%s\n' 'Certificate installed. Recreate Caddy to load it.'
}

case "$action" in
  request) request_cert ;;
  status|finish|install) ;;
  *) fail 'Use request, status, finish or install followed by the DNS name.' ;;
esac

if [[ "$action" == install ]]; then install_cert; exit; fi
[[ -s acme/latest ]] || fail 'Request a certificate first.'
dir=$(<acme/latest)
[[ "$dir" == "$PWD"/acme/requests/dns-* && "$(<"$dir/domain")" == "$domain" ]] || fail 'Different domain or directory.'
job=$(<"$dir/name")
[[ "$job" == invest-tags-acme-dns-* ]] || fail 'Invalid job name.'
state() { docker inspect "$job" -f '{{.State.Status}}'; }
if [[ "$action" == request ]]; then
  for i in {1..30}; do
    [[ ! -s "$dir/record.txt" && "$(state)" == running ]] || break
    sleep 1
  done
fi
if [[ "$(state)" == running ]]; then
  [[ -s "$dir/record.txt" ]] || fail 'Order starting. Check status again shortly.'
  record=$(<"$dir/record.txt")
  [[ "$record" =~ ^[A-Za-z0-9_-]{43}$ ]] || fail 'Invalid verification value.'
  printf 'TXT  _acme-challenge.%s  %s\n' "$domain" "$record"
  [[ "$action" == finish ]] || exit 0
  if [[ ! -e "$dir/verified" ]]; then
    curl -fsS --max-time 10 "https://dns.google/resolve?name=_acme-challenge.$domain&type=TXT" |
      jq -e --arg value "$record" 'any(.Answer[]?; .type == 16 and (.data|gsub("\"";"")) == $value)' >/dev/null ||
      fail 'TXT not visible yet. Wait for DNS, then retry finish.'
    touch "$dir/verified"
  fi
  docker wait "$job" >/dev/null
fi
[[ "$(docker inspect "$job" -f '{{.State.ExitCode}}')" == 0 ]] || fail "Issuance failed. Inspect docker logs $job locally."
printf '%s\n' 'Certbot completed.'
if [[ "$action" == finish ]]; then install_cert; fi
