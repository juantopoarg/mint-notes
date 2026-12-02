#!/usr/bin/env bash
set -e
DEST="$HOME/.local/share/cinnamon/desklets/notas@fg"
SRC="$(cd "$(dirname "$0")" && pwd)/notas@fg"
mkdir -p "$DEST"
cp -f "$SRC"/* "$DEST"/
echo "Instalado en $DEST"
echo "Clic derecho en el escritorio > Agregar desklets > Notas."
echo "Si no aparece: Alt+F2, escribir r y Enter."
