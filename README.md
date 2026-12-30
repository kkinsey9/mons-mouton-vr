# 4th Rock — Mons Mouton Rover Engineering Simulation (WebXR) v8

Live WebXR Engineering Simulation on NASA LROC NAC Mons Mouton Plateau terrain:
**https://kkinsey9.github.io/mons-mouton-vr/?v=8**

## v8 Engineering Simulation Features
- **Real Rigid-Body Articulated Rocker-Bogie (`cannon-es`)**: 5 coupled rigid bodies (chassis, left/right rockers, left/right bogies) connected by `HingeConstraint`s under 1/6 g lunar gravity (`1.62 m/s²`), with anti-symmetric transverse differential bar coupling and hard stops (`±12.5°` rocker, `±26.0°` bogie).
- **18-inch (457 mm) Perseverance-Style Metal Wheels**: Machined aluminum rim, 6 curved titanium-style spring spokes, center planetary hub, and chevron grousers (dynamically rebuilt when wheel width or grouser mitigations change).
- **6-Wheel Independent 360° Swerve Drive**: Continuous 360° steering + bidirectional drive per wheel with 4 modes: **Free Swerve**, **Crab Drive**, **Spin in Place**, and **Double-Ackermann**.
- **Bekker / Wong-Reece / Janosi-Hanamoto Wheel–Regolith Terramechanics**: Live per-wheel normal load from the articulated suspension, ground pressure, Bekker static sinkage, slip-sinkage (dig-in as slip rises), Janosi-Hanamoto shear traction with grouser effect, compaction + bulldozing resistance, drawbar pull, and live max climbable slope.
- **Systems v31 PROVISIONAL Mass, CG & Articulated Static Tip-Over Stability**: Built directly from `sys_curb_rev15h_live_v31_breakdown.csv` (`473.835 kg` curb, CG `(-2.99, 0.00, 476.2) mm` nominal / `X = -6.95 mm` worst module X; rated payload `329 kg PROVISIONAL`, wheel-load limited). Supports 0–500 kg payload slider and through-hole depth slider, flags **OVER RATED (>329 kg PROVISIONAL)** on HUD and panel when above 329 kg, and warns when tip margin drops below `10°` or any wheel exceeds `20%` slip / high sinkage.
- **Terramechanics Mitigation Panel**: Interactive physics toggles for wheel width (`216 / 300 / 350 mm`), grouser height (`12 / 22 / 28 mm`), grouser count (`18 / 24 / 32`), per-wheel Traction Control (slip limiting), and Wheel-Walking (inchworm gait).

## Published Lunar Regolith Terramechanics Sources
- **Carrier, W. D., Olhoeft, G. R., & Mendell, W. (1991)**, *Physical Properties of the Lunar Surface*, Ch. 9, *Lunar Sourcebook* (Cambridge Univ. Press): `ρ = 1500 kg/m³`, `c = 170 Pa`, `φ = 35°`, `k_c = 1400 N/m²`, `k_φ = 820 kN/m³`, `n = 1.0`.
- **Bekker, M. G. (1969)**, *Introduction to Terrain-Vehicle Systems* (Univ. of Michigan Press): rigid-wheel static sinkage and compaction resistance.
- **Wong, J. Y. (2008)**, *Theory of Ground Vehicles* (4th ed., Wiley): Janosi-Hanamoto shear stress–displacement integration (`K = 0.010 m`) and grouser shear engagement.
- **Ding, L. et al. (2011)**, *J. Terramechanics* 48(1), 27–45; **Ishigami, G. et al. (2007)**, *J. Field Robotics*: slip-sinkage dig-in formulation.
