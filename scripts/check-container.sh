#!/bin/sh
set -eu
cd -- "$(dirname -- "$0")/.."
image="$1"

# Check all configurations without starting a stack or accessing any live secrets.
DOMAIN=tags.example.org OWNER_ID=123 docker compose -f compose.yaml config -q
export DOMAIN=192.168.10.10 LAN_CIDR=192.168.10.0/24
docker compose -f compose.yaml -f compose.lan.yaml config -q
DOMAIN=tags.example.org LAN_IP=192.168.10.10 docker compose -f compose.yaml -f compose.lan-tls.yaml config -q
caddy=$(docker compose -f compose.yaml config --images | grep '^caddy:')
for file in Caddyfile Caddyfile.lan; do
  host=tags.example.org
  if [ "$file" = Caddyfile.lan ]; then host="$DOMAIN"; fi
  docker run --rm --network none --read-only --cap-drop ALL --cap-add NET_BIND_SERVICE \
    --security-opt no-new-privileges --tmpfs /data:rw,noexec,nosuid,nodev,size=8m -e DOMAIN="$host" -e LAN_CIDR \
    -v "$PWD/$file:/etc/caddy/Caddyfile:ro" "$caddy" \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
done
# Test the externally issued certificate branch with an ephemeral key pair.
# With all capabilities dropped, the validator must run as the file owner.
(
  umask 077
  scratch=$(mktemp -d)
  trap 'rm -f -- "$scratch/local.crt" "$scratch/local.key"; rmdir -- "$scratch"' EXIT
  "${OPENSSL:-openssl}" req -new -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
    -nodes -days 60 -subj /CN=tags.example.org -addext subjectAltName=DNS:tags.example.org \
    -keyout "$scratch/local.key" -out "$scratch/local.crt"
  docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
    --user "$(id -u):$(id -g)" --tmpfs "/data:rw,noexec,nosuid,nodev,size=8m,uid=$(id -u),gid=$(id -g),mode=0700" \
    -e DOMAIN=tags.example.org -e LAN_CIDR \
    -e LAN_TLS="/scratch/local.crt /scratch/local.key" -v "$scratch:/scratch:ro" \
    -v "$PWD/Caddyfile.lan:/etc/caddy/Caddyfile:ro" "$caddy" \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
)
# Anonymous volume and fresh in-memory key. No host files are mounted.
docker run -i --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  -v /data "$image" node --disable-sigusr1 --disable-proto=throw --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readdirSync,readFileSync,statSync} from 'node:fs';
import {vault} from './vault.mjs';
import {web} from './web.mjs';
import './app.mjs';
import './setup.mjs';
import './ops.mjs';
assert.equal(process.getuid(),10001);
assert.equal(statSync('/data').mode&0o777,0o700);
assert.equal(statSync('/data').uid,10001);
assert.equal(readdirSync('/app').some(x=>x.startsWith('.') || x.endsWith('.test.mjs') ||
  ['secrets','data','backups','canary.mjs'].includes(x)),false);
assert.deepEqual(readdirSync('/app/certs'),['tbank-root.pem']);
const path='/data/users.sqlite';
const db=vault(path,randomBytes(32),'-1');
db.put(7,{connections:[{ref:'a'}]},new Map([['a','private-synthetic-marker']]));
assert.equal(statSync(path).mode&0o777,0o600);
assert.equal(readFileSync(path).includes('private-synthetic-marker'),false);
db.verify();
db.close();
const server=web('https://tags.example.org',null,null,'ExampleBot');
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
assert.equal(await (await fetch(base+'/healthz')).text(),'ok');
for(const asset of ['/','/app','/link.js','/theme.css','/mark.svg']) assert.equal((await fetch(base+asset)).status,200);
server.close();
console.log('Container checks passed.');
JS
