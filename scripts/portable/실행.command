#!/bin/bash
# legacy-migrator 실행 (macOS: Finder 에서 더블클릭)
cd "$(dirname "$0")" || exit 1

# 포터블 Node(runtime/node 또는 runtime/bin/node)가 있으면 우선 사용하고, 없으면 시스템 node 를 사용합니다.
NODE_BIN=""
if [ -x "./runtime/node" ]; then
  NODE_BIN="./runtime/node"
elif [ -x "./runtime/bin/node" ]; then
  NODE_BIN="./runtime/bin/node"
elif command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
fi

if [ -z "$NODE_BIN" ]; then
  echo ""
  echo "[안내] Node.js 를 찾을 수 없어 실행할 수 없습니다."
  echo ""
  echo "  해결 방법 중 하나를 선택해 주세요."
  echo "  1. https://nodejs.org 또는 사내 소프트웨어 포털에서 Node.js 20 이상 LTS 를 설치한 뒤 다시 실행"
  echo "  2. 담당자에게 포터블 Node 를 받아 이 폴더의 runtime 폴더에 node 로 넣은 뒤 다시 실행"
  echo ""
  read -n 1 -s -r -p "아무 키나 누르면 닫습니다..."
  exit 1
fi

"$NODE_BIN" ./launcher.cjs "$@"
STATUS=$?
if [ $STATUS -ne 0 ]; then
  echo ""
  echo "[오류] 실행 중 문제가 발생했습니다. 위의 메시지와 README-배포가이드.md 의 문제 해결 항목을 확인해 주세요."
  read -n 1 -s -r -p "아무 키나 누르면 닫습니다..."
fi
exit $STATUS
