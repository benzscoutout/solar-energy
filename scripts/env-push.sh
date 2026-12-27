#!/usr/bin/env bash
set -euo pipefail

# Cost-safe GCP Secret Manager bundle uploader for solar-energy
# - Packs all project .env* files into ONE secret (SOLAR_ENERGY_ENV_BUNDLE)
# - Automatically destroys older ENABLED versions so active versions stay at 1

PROJECT_ID="${GCP_PROJECT_ID:-ai-agency-d5cf5}"
SECRET_NAME="${ENV_SECRET_NAME:-SOLAR_ENERGY_ENV_BUNDLE}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

ENV_FILES=(
  ".env"
  "functions/.env"
)

if ! command -v gcloud >/dev/null 2>&1; then
  echo "❌ ไม่พบ gcloud CLI — กรุณาติดตั้งและรัน 'gcloud auth login'"
  exit 1
fi

TMP_JSON="$(mktemp)"
trap 'rm -f "${TMP_JSON}"' EXIT

python3 - "${REPO_ROOT}" "${TMP_JSON}" "${ENV_FILES[@]}" << 'PYEOF'
import json, os, sys

repo_root = sys.argv[1]
out_path = sys.argv[2]
rel_paths = sys.argv[3:]

bundle = {"version": 1, "files": {}}
missing = []
for rel in rel_paths:
    full = os.path.join(repo_root, rel)
    if os.path.isfile(full):
        with open(full, "r", encoding="utf-8", errors="replace") as fh:
            bundle["files"][rel] = fh.read()
    else:
        missing.append(rel)

if not bundle["files"]:
    print("❌ ไม่พบไฟล์ .env ใดๆ ในโปรเจกต์", file=sys.stderr)
    sys.exit(1)

payload = json.dumps(bundle, ensure_ascii=False).encode("utf-8")
if len(payload) > 65000:
    print(f"❌ ขนาด bundle ({len(payload)} bytes) เกินขีดจำกัด 64 KiB ของ Secret Manager", file=sys.stderr)
    sys.exit(1)

with open(out_path, "wb") as fh:
    fh.write(payload)

print(f"📦 รวมไฟล์ .env ทั้งหมด {len(bundle['files'])} ไฟล์ ({len(payload)} bytes)")
if missing:
    print(f"   ℹ️  ข้ามไฟล์ที่ไม่มีในเครื่อง ({len(missing)}): {', '.join(missing)}")
PYEOF

echo "⬆️  กำลังอัปโหลดขึ้น GCP Secret Manager (${PROJECT_ID}/${SECRET_NAME})..."

if ! gcloud secrets describe "${SECRET_NAME}" --project="${PROJECT_ID}" >/dev/null 2>&1; then
  gcloud secrets create "${SECRET_NAME}"     --project="${PROJECT_ID}"     --replication-policy="automatic"     --quiet >/dev/null
  echo "   ✨ สร้าง Secret ใหม่: ${SECRET_NAME}"
fi

NEW_VERSION="$(
  gcloud secrets versions add "${SECRET_NAME}"     --project="${PROJECT_ID}"     --data-file="${TMP_JSON}"     --format="value(name.basename())"
)"
echo "✅ อัปโหลดสำเร็จ: ${SECRET_NAME} (version ${NEW_VERSION})"

OLD_VERSIONS="$(gcloud secrets versions list "${SECRET_NAME}" --project="${PROJECT_ID}" --filter="state=ENABLED" --sort-by="~createTime" --format="value(name.basename())" 2>/dev/null || true)"
DESTROYED=0
for ver in ${OLD_VERSIONS}; do
  if [[ "${ver}" != "${NEW_VERSION}" ]]; then
    gcloud secrets versions destroy "${ver}"       --secret="${SECRET_NAME}"       --project="${PROJECT_ID}"       --quiet >/dev/null
    DESTROYED=$((DESTROYED + 1))
  fi
done
echo "🎉 Active versions ปัจจุบัน = 1 (version ${NEW_VERSION}, ล้างเวอร์ชันเก่า ${DESTROYED} ตัว)"
