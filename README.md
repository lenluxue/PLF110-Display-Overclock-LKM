# PLF110 Display Overclock · 144Hz

[中文](README_CN.md) · [Download](https://github.com/lenluxue/PLF110-Display-Overclock-LKM/releases/latest) · [Changelog](docs/changelog-history.md)

![PLF110 144Hz](assets/IMG_20261003_094440.jpg)

Runtime display overclocking for the OnePlus Ace 5 Racing Edition (PLF110), AA600 panel.
Adds a 144Hz mode while keeping stock modes and fingerprint support at 144Hz.
No DTBO modification or stock panel-driver replacement.

## Install

Install the stable release ZIP with KernelSU or another compatible root manager, then reboot manually.
No WebUI confirmation is required. Keep KernelSU safe mode available to disable the module if the screen stays black.

## Current release

**Local hot-reload test build 292**: Identified as `1.12.2-144-292-hotreload-test`. Keeps the custom module description and `updateJson`. This change is not published; the official download links above do not contain it.

All supported kernels (`6.1.172/157/134/118/115`) attempt module injection before HWC/SurfaceFlinger starts. A failed or late attempt is not retried after boot, and HWC is never restarted. Panel, connector, boot timing and mode checks still gate activation. Older kernels start their legacy application-policy, Zygisk and brightness workers only after the early injection is verified; 6.1.172 retains its read-only ColorOS 17 policy and exact stock XML bind guard. Unknown kernels remain unsupported. The older-kernel KO ABI has not been validated for this earlier timing and may be rejected; keep KernelSU safe mode available.

Build 292 adds a WebUI temporary-root KO hot reload for legacy kernels and moves it to the middle "Reload" page of the five-item dock: upload a test KO, confirm the DSI link is back at stock 120 Hz, then unload/load and re-enumerate. Failure attempts to restore the old KO. The appearance page now uses five large theme cards and a dock haptic toggle. It does not restart HWC/SurfaceFlinger and does not fix the 6.1.115 144-link hook issue.

See [Stable-285 WebUI](docs/Stable-285-WebUI.md) for the design notes and layout.

## Compatibility and risks

PLF110 / MT6989 baseline. Previous official-release testing does not validate this local test build.
Accepted kernels are 6.1.172, 6.1.157, 6.1.134, 6.1.118 and 6.1.115; matching version numbers does not prove ABI compatibility or successful pre-HWC activation. The older kernels still need reboot-time device verification.

Overclocking may cause flicker, corruption, black screens or boot failures. Keep a way to disable the module.
The brightness gain is a device-specific visual calibration, not a guarantee across all brightness, HDR and fingerprint states.

## Source and credits

- [Stable-285 WebUI design](docs/Stable-285-WebUI.md)
- [Stable-282 implementation](docs/Stable-282.md)
- [Build and ABI reference](docs/Reference-build.md)
- [Companion flow](docs/Stable-282-Module.md)
- [Changelog archive](docs/changelog-history.md)

Thanks to [Yunnijian/MTK-Display-Overclock-LKM](https://github.com/Yunnijian/MTK-Display-Overclock-LKM),
original author Smartisan_Apple_Kt, [OnePlusOSS](https://github.com/OnePlusOSS), and MediaTek.

Author: **lenluxue** · [GPL-2.0-only](LICENSE) · [Provenance](NOTICE)
