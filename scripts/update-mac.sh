#!/usr/bin/env bash
# Atualiza o Focus nesta máquina: pull, build e substitui /Applications/Focus.app.
# Uso: ./scripts/update-mac.sh [--force]   (--force recompila mesmo sem commits novos)
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_NAME="Focus"
DEST="/Applications/${APP_NAME}.app"
FORCE=0
[[ "${1:-}" == "--force" ]] && FORCE=1

cd "$REPO_DIR"

if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "✗ Há alterações locais não commitadas em $REPO_DIR. Faça commit/stash antes." >&2
  exit 1
fi

echo "→ Buscando atualizações..."
BEFORE="$(git rev-parse HEAD)"
git pull --ff-only
AFTER="$(git rev-parse HEAD)"

if [[ "$BEFORE" == "$AFTER" && $FORCE -eq 0 && -d "$DEST" ]]; then
  echo "✓ Já está na versão mais recente ($(git log -1 --format='%h %s')). Use --force para recompilar."
  exit 0
fi

echo "→ Instalando dependências..."
npm install --no-audit --no-fund

case "$(uname -m)" in
  arm64) ARCH_FLAG="--arm64"; OUT_DIR="desktop/dist/mac-arm64" ;;
  x86_64) ARCH_FLAG="--x64"; OUT_DIR="desktop/dist/mac" ;;
  *) echo "✗ Arquitetura não suportada: $(uname -m)" >&2; exit 1 ;;
esac

echo "→ Compilando..."
(
  cd desktop
  rm -rf "../$OUT_DIR"
  npm run build
  # --dir gera só o .app (sem DMG); --publish never evita tentar subir release
  npx electron-builder --mac --dir "$ARCH_FLAG" --publish never
)

BUILT_APP="$REPO_DIR/$OUT_DIR/${APP_NAME}.app"
if [[ ! -d "$BUILT_APP" ]]; then
  echo "✗ Build não encontrado em $BUILT_APP" >&2
  exit 1
fi

WAS_RUNNING=0
if pgrep -xq "$APP_NAME"; then
  WAS_RUNNING=1
  echo "→ Fechando ${APP_NAME}..."
  osascript -e "quit app \"${APP_NAME}\"" >/dev/null 2>&1 || true
  for _ in {1..20}; do
    pgrep -xq "$APP_NAME" || break
    sleep 0.5
  done
  pkill -x "$APP_NAME" 2>/dev/null || true
fi

echo "→ Substituindo $DEST..."
rm -rf "$DEST"
ditto "$BUILT_APP" "$DEST"

VERSION="$(node -p "require('./desktop/package.json').version")"
echo "✓ ${APP_NAME} ${VERSION} instalado ($(git log -1 --format='%h %s'))."

if [[ $WAS_RUNNING -eq 1 ]]; then
  echo "→ Reabrindo ${APP_NAME}..."
  open "$DEST"
fi
