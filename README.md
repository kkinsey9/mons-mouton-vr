# 4th Rock — Mons Mouton WebXR Rover Cockpit (viability prototype)

Live: https://kkinsey9.github.io/mons-mouton-vr/

Lean Three.js + WebXR prototype: drive the 4th Rock LowArms rover over a real 300 m x 300 m (101 x 101, 3.0 m/px) NASA LROC NAC `NAC_DTM_NOBILE04` patch on the Mons Mouton summit mesa. Pure terrain only — no corridors or markers.

## Quest 2
Open the live URL in the Quest Browser and press **ENTER VR (Quest 2)**.
- Left thumbstick: drive forward/back and steer
- Right thumbstick: left/right snap-turn look (30 deg), up/down pitch
- Trigger or A/X: toggle GO / NO-GO slope overlay
- B/Y: cycle speed 0.5 / 1.5 / 4.0 m/s
- Grip: cycle view Cockpit / 2.2 m Mast / Chase

## Desktop
WASD / arrows drive, drag to look, O overlay, V speed, C view, R reset.

## Build
`npm install && npm run build` (output in `dist/`). Terrain export scripts are in `tools/`.
