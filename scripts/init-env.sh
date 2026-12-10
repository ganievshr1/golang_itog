#!/bin/sh
set -eu
umask 077
python3 - <<'PYTHON'
from pathlib import Path
import re, secrets
p=Path(".env")
data=(p if p.exists() else Path(".env.example")).read_text()
for key in ("JWT_SECRET","POSTGRES_PASSWORD"):
    rx=re.compile(r"^"+key+r"=(.*)$",re.M)
    match=rx.search(data)
    if match and match.group(1).strip().strip('"').strip("'"): continue
    line=key+"="+secrets.token_hex(32)
    data=rx.sub(line,data) if match else data.rstrip()+"\n"+line+"\n"
p.write_text(data)
PYTHON