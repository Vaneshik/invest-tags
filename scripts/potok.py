"""Export a bounded window of public Russian market headlines from local Potok."""
import argparse
import datetime as dt
import http.client
import json
import time
from contextlib import closing
from http.server import BaseHTTPRequestHandler, HTTPServer
from ipaddress import IPv4Address
from urllib.parse import urlencode

SOURCES = (
    "moex,moex-list,cbr,cbr-news,cbr-board,minfin-news,rosstat,akm-disclosure,"
    "smart-disclosure,smart-news,finam,fm-urgent,interfax,rbc,tass,prime,"
    "kommersant-fin,kommersant-business,kommersant-econ,vedomosti,frank,"
    "moex-risk,minfin-docs,cbr-securities,cbr-issuers,nsd-news,economy-ru,"
    "cbonds-news,banki,bfm,rosneft-news,novatek-ir,lukoil-ir,phosagro-ir,"
    "yandex-ir,mmk-ir,mosenergo-ir,rtkm-ir,tmk-ir"
)


def api(path):
    with closing(http.client.HTTPConnection("127.0.0.1", 8765, timeout=8)) as client:
        client.request("GET", "/api/" + path)
        reply = client.getresponse()
        if reply.status != 200:
            raise RuntimeError("Potok unavailable")
        return json.loads(reply.read(8 * 1024 * 1024))


def snapshot():
    now = dt.datetime.now(dt.timezone.utc)
    health = api("health")
    if not health["ok"] or abs((now - dt.datetime.fromisoformat(health["last_check"])).total_seconds()) > 300:
        raise RuntimeError("Potok stale")
    params = dict(source=SOURCES, lang="ru", live=1, clean=1, limit=500,
                  since=(now - dt.timedelta(hours=24)).isoformat(), until=now.isoformat())
    items = []
    for _ in range(10):
        page = api("items?" + urlencode(params))
        for row in page["items"]:
            if row["backfill"] or not row["published_at"] or {"promo", "template"}.intersection(row["flags"]):
                continue
            items.append(dict(source=row["source"], title=row["title"][:240],
                              url=row["url"], published=row["published_at"],
                              tickers=row["tickers"][:8]))
        if not page["has_more"]:
            break
        cursor = page["next_before"]
        if not cursor or cursor >= params.get("before", 2**63):
            raise ValueError("Invalid cursor")
        params["before"] = cursor
    return dict(asOf=int(time.time() * 1000), items=items)


def serve(address, peer, port):
    if any(not ip.is_private or ip.is_unspecified or ip.is_multicast for ip in (address, peer)):
        raise ValueError("Expected two private unicast addresses")

    class PrivateServer(HTTPServer):
        def verify_request(self, request, client_address):
            request.settimeout(10)
            return client_address[0] == str(peer)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if self.path != "/market.json":
                return self.send_error(404)
            try:
                body = json.dumps(snapshot(), ensure_ascii=False).encode()
            except (OSError, ValueError, TypeError, KeyError, RuntimeError, http.client.HTTPException):
                return self.send_error(503)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with PrivateServer((str(address), port), Handler) as server:
        server.serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--bind", type=IPv4Address)
    parser.add_argument("--peer", type=IPv4Address)
    parser.add_argument("--port", type=int, default=18767)
    args = parser.parse_args()
    if args.bind is None and args.peer is None:
        print(json.dumps(snapshot(), ensure_ascii=False))
    elif args.bind is not None and args.peer is not None:
        serve(args.bind, args.peer, args.port)
    else:
        parser.error("--bind and --peer are required together")
