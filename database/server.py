"""GO:COUNTER databaza. Python 3.8+, bez kniznic. Data su v gocounter.db.

  python server.py                          spusti server
  python server.py list                     vypise ulozene zaznamy
  python server.py rank ID RANK WINS        nastavi competitive rank
  python server.py import ID inventory SUB  nahra stary inventory.txt / config.txt
ID = Steam account ID (SteamID64 minus 76561197960265728)
"""
import hmac
import os
import re
import sqlite3
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = "zmen-toto-heslo"
PORT = 8787
DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "gocounter.db")
MAX_BYTES = 8 * 1024 * 1024
_DEFAULT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "default_config.txt")
# nova konta dostanu kopiu default_config.txt (uprav si ju: ranky, level, ...)
DEFAULT_CONFIG = open(_DEFAULT, encoding="utf-8").read()


def query(sql, args=()):
    con = sqlite3.connect(DB, timeout=10)
    try:
        with con:
            con.execute("CREATE TABLE IF NOT EXISTS data (id INTEGER, kind TEXT,"
                        " body BLOB, updated TEXT, PRIMARY KEY (id, kind))")
            return con.execute(sql, args).fetchall()
    finally:
        con.close()


def load(pid, kind):
    rows = query("SELECT body FROM data WHERE id=? AND kind=?", (pid, kind))
    return bytes(rows[0][0]) if rows else None


def save(pid, kind, body):
    query("INSERT OR REPLACE INTO data VALUES (?,?,?,datetime('now'))", (pid, kind, body))


def set_rank(pid, rank, wins):
    text = (load(pid, "config") or DEFAULT_CONFIG.encode()).decode("utf-8-sig")
    for key, value in (("competitive_rank", rank), ("competitive_wins", wins)):
        text, n = re.subn(r'("%s"\s+)"\d*"' % key, r'\g<1>"%d"' % value, text)
        if not n:
            sys.exit("V configu chyba kluc " + key)
    save(pid, "config", text.encode())


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def reply(self, status, body=b""):
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def target(self):
        token = self.headers.get("X-Token", "")
        if not hmac.compare_digest(token.encode(), TOKEN.encode()):
            self.reply(401)
            return None
        match = re.fullmatch(r"/data/(\d{1,10})/(config|inventory)", self.path)
        if not match:
            self.reply(400)
            return None
        return int(match.group(1)), match.group(2)

    def do_GET(self):
        target = self.target()
        if not target:
            return
        body = load(*target)
        if body is None and target[1] == "config":
            body = DEFAULT_CONFIG.encode()
            save(target[0], "config", body)
        self.reply(404) if body is None else self.reply(200, body)

    def do_PUT(self):
        target = self.target()
        if not target:
            return
        length = int(self.headers.get("Content-Length") or 0)
        if target[0] == 0 or not 0 < length <= MAX_BYTES:
            return self.reply(400)
        body = self.rfile.read(length)
        if len(body) != length:
            return self.reply(400)
        save(target[0], target[1], body)
        self.reply(200)


if __name__ == "__main__":
    args = sys.argv[1:]
    if not args:
        print("Databaza bezi na porte %d (Ctrl+C = vypnut)" % PORT)
        ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
    elif args == ["list"]:
        for row in query("SELECT id, kind, length(body), updated FROM data"):
            print(*row)
    elif args[0] == "rank" and len(args) == 4:
        set_rank(*map(int, args[1:]))
    elif args[0] == "import" and len(args) == 4 and args[2] in ("config", "inventory"):
        with open(args[3], "rb") as f:
            save(int(args[1]), args[2], f.read())
    else:
        print(__doc__)
