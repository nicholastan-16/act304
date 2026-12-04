#!/bin/sh
# Builds a server-free copy (vs computer only) into dist-offline/, for static hosting.
set -e
cd "$(dirname "$0")/.."
rm -rf dist-offline && mkdir -p dist-offline/shared
cp public/app.js public/fx.js public/local.js public/i18n.js public/style.css public/icon.svg dist-offline/
cp shared/*.js dist-offline/shared/
sed -e 's#<script type="module" src="app.js"></script>#<script>window.ACT304_OFFLINE = true;</script>\n<script type="module" src="app.js"></script>#' \
    -e 's#, viewport-fit=cover##' public/index.html > dist-offline/index.html
echo "built dist-offline/"
