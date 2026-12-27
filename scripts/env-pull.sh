#!/usr/bin/env bash
set -euo pipefail

# Restore all project .env* files from GCP Secret Manager bundle
# Usage: bash scripts/env-pull.sh

PROJECT_ID="${GCP_PROJECT_ID:-ai-agency-d5cf5}"
SECRET_NAME="${ENV_SECRET_NAME:-SOLAR_ENERGY_ENV_BUNDLE}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v gcloud >/dev/null 2>&1; then
  echo "❌ ไม่พบ gcloud CLI — กรุณาติดตั้งและรัน 'gcloud auth login'"
  exit 1
fi

TMP_JSON="$(mktemp)"
trap 'rm -f "${TMP_JSON}"' EXIT

echo "⬇️  กำลังดึง ${SECRET_NAME} (latest) จาก GCP Secret Manager (${PROJECT_ID})..."
gcloud secrets versions access latest   --secret="${SECRET_NAME}"   --project="${PROJECT_ID}" > "${TMP_JSON}"

python3 - "${REPO_ROOT}" "${TMP_JSON}" << 'PYEOF'
import json, os, sys

repo_root = sys.argv[1]
in_path = sys.argv[2]

with open(in_path, "r", encoding="utf-8") as fh:
    bundle = json.load(fh)

files = bundle.get("files", {})
for rel, content in sorted(files.items()):
    full = os.path.normpath(os.path.join(repo_root, rel))
    if not full.startswith(os.path.normpath(repo_root) + os.sep):
        raise SystemExit(f"Unsafe path in bundle: {rel}")
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w", encoding="utf-8") as out:
        out.write(content)
    os.chmod(full, 0o600)
    print(f"   ✅ {rel} (chmod 600)")

print(f"🎉 คืนค่าไฟล์ .env ครบทั้งหมด {len(files)} ไฟล์เรียบร้อย")
PYEOF
