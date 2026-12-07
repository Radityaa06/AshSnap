# SnapVanish WhatsApp Web Edition 1.0.1

Derivative of the public Vanishify project by 1Shubham7.
Upstream Apache-2.0 LICENSE is preserved.

Changes:
- WhatsApp Web-only site scope.
- SnapVanish branding and charcoal ash palette.
- Critical state-machine fix: snap commands are queued while vanishing/appearing,
  instead of being discarded. A snap during the transition is handled as soon
  as that transition completes.
- Original local AI, hand-gesture detector, room plate, WebGL renderer and
  camera processing pipeline are retained.

Upstream: https://github.com/1Shubham7/vanishify
