# Measured comparison, 2026-12-11

Completed at 23:43:08 UTC on Windows `10.0.26300` (reported `win32`), AMD Ryzen 9 6900HX with Radeon Graphics, 12 reported logical CPUs, 21,213,499,392 bytes reported RAM. This is a shared virtualized environment: Chrome enumerated VMware SVGA 3D (driver 9.17.11.4) and Microsoft Basic Render Driver (10.0.26100.9818). Other workers were active; no process isolation or continuous peak contention measurement was performed.

Installed Chrome **159.0.8154.59**, headless, channel `chrome`. WebGL2 reported `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`: **software rendering**. CDP reported `2d_canvas: unavailable_software`, `gpu_compositing: disabled_software`, `rasterization: disabled_software`, and `webgl: unavailable_software`. The working WebGL2 context's SwiftShader string is the decisive attribution. Canvas context itself does not expose acceleration; the browser-wide feature report indicates software operation here.

Every trial: mixed-v1 seed **42**, total/drawn **100/100 nodes**, total/drawn **157/157 edges**, viewport **800 × 600 CSS/backing pixels**, DPR **1**, same camera and detail described in [README](README.md). No scale-up was attempted. Samples per trial: 120 frames after 30 warmup frames; 20 synthetic selections. Quantiles are within-trial nearest rank. Values below are the raw per-trial summary rounded to 0.1 ms; no cross-trial averaging or statistical significance claim is made.

| Order | Backend | First useful proxy ms | Frame median ms | Frame p95 ms | CPU submit median ms | CPU submit p95 ms | Selection median ms | Selection p95 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Canvas2D | 25.4 | 16.7 | 16.8 | 5.6 | 6.9 | 17.0 | 18.3 |
| 2 | WebGL2 / SwiftShader | 47.7 | 16.7 | 16.8 | 0.9 | 1.6 | 16.6 | 21.2 |
| 3 | WebGL2 / SwiftShader | 35.3 | 16.7 | 16.7 | 0.8 | 1.2 | 18.5 | 27.8 |
| 4 | Canvas2D | 23.0 | 16.7 | 16.7 | 4.7 | 5.8 | 15.7 | 24.8 |
| 5 | Canvas2D | 15.5 | 16.7 | 16.8 | 4.6 | 5.4 | 16.5 | 26.8 |
| 6 | WebGL2 / SwiftShader | 32.4 | 16.7 | 16.7 | 0.8 | 1.0 | 16.8 | 30.8 |

One-second admission readings (CPU %, memory %), initial and before trials 1–6 respectively: **35.6/45.8, 38.2/46.5, 38.3/50.4, 33.5/50.3, 14.3/50.4, 20.1/49.3, 40.4/49.6**. No sampled hold threshold was reached. These samples do not bound load during a trial.

All three Canvas captures matched the reference exactly. All three WebGL2 captures produced the same comparison: mean absolute RGB channel difference **0.6883569444444444** on a 0–255 scale, and viewport pixel fraction with any RGB channel difference over 32 of **0.003479166666666667** (0.348%). Screenshots inspected after the winding correction show the same nodes, edge paths, directions, offsets and self loops, with different antialiasing. The raster gate is deliberately coarse and is supplemented by the geometry regressions; it does not prove pixel equality across the whole camera path.

Recommendation: use Canvas2D as the initial baseline for a similarly small, simple scene. In these three repeats it reached the first useful proxy sooner; both backends had the same 16.7 ms median RAF interval. WebGL2 had lower measured CPU submission time, which excludes asynchronous raster completion. Selection results vary and provide no clear winner. This comparison does **not** justify a final production renderer choice, larger graph capacity, hardware GPU benefit or a general performance ranking. Before committing a production renderer, repeat on hardware-accelerated headed Chrome, representative label/detail and selection behavior, and resource-controlled larger workloads. Physical input/display latency, GPU execution time and peak GPU allocation remain unmeasured.
