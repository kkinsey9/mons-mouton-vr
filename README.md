# 4th Rock — Mons Mouton Rover Engineering Simulation (WebXR) v8

Live WebXR Engineering Simulation on NASA LROC NAC Mons Mouton Plateau terrain:
**https://kkinsey9.github.io/mons-mouton-vr/?v=8**

## v8 Engineering Simulation Features
- **Real Rigid-Body Articulated Rocker-Bogie (`cannon-es`)**: 5 coupled rigid bodies (chassis, left/right rockers, left/right bogies) connected by `HingeConstraint`s under 1/6 g lunar gravity (`1.62 m/s²`), with anti-symmetric transverse differential bar coupling and hard stops (`±12.5°` rocker, `±26.0°` bogie).
- **18-inch (457 mm) Perseverance-Style Metal Wheels**: Machined 7075-T6 aluminum rim, 6 curved titanium-style spring spokes, center planetary hub, and chevron grousers (dynamically rebuilt when wheel width or grouser mitigations change).
- **6-Wheel Independent 360° Swerve Drive**: Continuous 360° steering + bidirectional drive per wheel with 4 modes: **Free Swerve**, **Crab Drive**, **Spin in Place**, and **Double-Ackermann**.
- **Bekker / Wong-Reece / Janosi-Hanamoto Wheel–Regolith Terramechanics**: Live per-wheel normal load from the articulated suspension, ground pressure, Bekker static sinkage, slip-sinkage (dig-in as slip rises), Janosi-Hanamoto shear traction with grouser effect, compaction + bulldozing resistance, drawbar pull, and live max climbable slope.
- **Mass, CG & Static Tip-Over Stability**: Editable mass deltas on Systems baseline v30 (`464.955 kg` curb), live 0–500 kg payload slider and center through-hole depth slider, live combined CG, static tip-over angles (nose, tail, left, right) empty and loaded, and HUD warning when tip margin drops below `10°` or any wheel passes `20%` slip / high sinkage.
- **Terramechanics Mitigation Panel**: Interactive physics toggles for wheel width (`216 / 300 / 350 mm`), grouser height (`12 / 22 / 28 mm`), grouser count (`18 / 24 / 32`), per-wheel Traction Control (slip limiting), and Wheel-Walking (inchworm gait).
- **Full v7 Environment Preserved**: Real 300 m × 300 m NASA LROC NAC Mons Mouton terrain, sun-tracking rear-boom solar array, rock blocking & hazard-avoid mode, Moon Base (Starship HLS, MPH HAB (ASI), miniCAST, Aalo Atomics Reactor placeholder, LTV, JAXA/Toyota Lunar Cruiser, power node & cables), curved F-35 HUD, Quest 2 WebXR, and offline Service Worker (`mmvr-v8`).

## Published Lunar Regolith Terramechanics Sources
- **Carrier, W. D., Olhoeft, G. R., & Mendell, W. (1991)**, *Physical Properties of the Lunar Surface*, Chapter 9, *Lunar Sourcebook: A User's Guide to the Moon* (Cambridge Univ. Press): highland loose regolith bulk density `ρ = 1500 kg/m³`, cohesion `c = 170 Pa` (0.1–1.0 kPa range), internal friction angle `φ = 35°` (30–50° range), Bekker moduli `k_c = 1400 N/m²`, `k_φ = 820 kN/m³`, `n = 1.0`.
- **Bekker, M. G. (1969)**, *Introduction to Terrain-Vehicle Systems* (Univ. of Michigan Press): rigid-wheel static sinkage and compaction resistance formulation.
- **Wong, J. Y. (2008)**, *Theory of Ground Vehicles* (4th ed., Wiley): Janosi-Hanamoto shear stress–displacement integration (`K = 0.010 m`) and grouser shear engagement.
- **Ding, L., Gao, H., Deng, Z., Nagatani, K., & Yoshida, K. (2011)**, *Experimental study and analysis on driving wheels' performance for planetary exploration rovers moving in deformable soil*, *Journal of Terramechanics* 48(1), 27–45; **Ishigami, G. et al. (2007)**, *Terramechanics-based model for steering maneuver of planetary exploration rovers on loose soil*, *Journal of Field Robotics*: slip-sinkage dig-in formulation.

## Provisional Engineering Inputs & Mass Delta Estimates (`src/sim/config.ts`)
- **Suspension layout**: `SUS-6W-LAYOUT-v1.md §1` (wheelbase `1.1875 m`, track `2.0784 m` corners / `2.2472 m` mid, rocker pivot `(0, ±0.810, 0.560) m`, bogie pivot `(-0.2941, ±0.8742, 0.433) m`, box `2.0 × 1.5 × 0.5 m`, belly `0.310 m`).
- **Systems baseline v30**: `464.955 kg` curb (`mass-power-budget.md` l.795).
- **Editable v8 mass deltas**:
  - Steer actuators: `+0.0 kg` (PO ruling: 6-wheel 360° swerve already in v30 baseline — 3 Krakens per module).
  - 18" Perseverance-style metal wheels: `+18.0 kg` (`+3.0 kg/wheel × 6` vs Tweels, at `Z = 0.2286 m`).
  - Structure growth for 500 kg payload & widened `2.0 × 1.5 m` box tub: `+26.5 kg` (at `Z = 0.520 m`).
  - **Estimated new v8 curb mass**: `509.455 kg` (`1009.455 kg` gross at `500 kg` payload).
