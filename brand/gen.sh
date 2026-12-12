#!/usr/bin/env bash
# 重新生成各平台图标：bash brand/gen.sh
set -euo pipefail
V="${TMPDIR:-/tmp}/hazel-brand-venv"
[ -x "$V/bin/python" ] || { python3 -m venv "$V"; "$V/bin/pip" install -q cairosvg pillow; }
exec "$V/bin/python" "$(dirname "$0")/gen.py"
