#!/usr/bin/env bash
# Renders the Chrome Web Store screenshots and promo tiles from store/src/art.html.
set -euo pipefail
cd "$(dirname "$0")"
shot() {
  google-chrome --headless=new --no-sandbox --hide-scrollbars --force-device-scale-factor=1 \
    --allow-file-access-from-files --window-size="$2,$3" --screenshot="images/$4" \
    "file://$PWD/src/art.html?v=$1" >/dev/null 2>&1
}
shot hero 1280 800 screenshot-1-snap-vanish.png
shot steps 1280 800 screenshot-2-how-it-works.png
shot room 1280 800 screenshot-3-empty-room.png
shot popup 1280 800 screenshot-4-controls.png
shot marquee 1400 560 promo-marquee-1400x560.png
shot promo 900 600 promo-raw.png
# The store rejects images with an alpha channel; the small tile is cropped out
# of a larger window because Chrome cannot open one that small.
python3 - <<'PY'
from PIL import Image
import glob, os
Image.open('images/promo-raw.png').crop((0, 0, 440, 280)).convert('RGB').save('images/promo-small-440x280.png')
os.remove('images/promo-raw.png')
for f in glob.glob('images/*.png'):
    Image.open(f).convert('RGB').save(f)
PY
