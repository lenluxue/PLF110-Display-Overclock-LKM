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

**Stable 298**: Identified as `1.12.3-144-Stable-298`, asset `PLF110-144-v1.12.3-Stable-298.zip`. The stable update channel now points to versionCode 298.

All supported kernels (`6.1.172/157/134`) use one `early` profile and make a single injection attempt before HWC/SurfaceFlinger starts. After verified 144-mode injection, every supported kernel attempts to bind the packaged display XML without an OEM-file hash gate. This XML also carries a brightness map and can replace the ROM's full runtime display configuration, so ROM-specific compatibility is not guaranteed. WebUI app-rate overrides are editable on ColorOS 17 too, but may require a full reboot to take effect. Kernels 6.1.157/134 retain older policy, Zygisk, brightness and hot-reload compatibility separately. Kernels 6.1.118/115 are no longer supported. Keep KernelSU safe mode available.

Build 298 keeps the single early injection route, drops 6.1.118/115, attempts the packaged 144 Hz display XML on every supported kernel, and allows WebUI app-rate edits on ColorOS 17. Kernels retaining older policy compatibility keep the WebUI temporary-root KO hot reload. It does not restart HWC/SurfaceFlinger.

See [Stable-285 WebUI](docs/Stable-285-WebUI.md) for the design notes and layout.

## Compatibility and risks

PLF110 / MT6989 baseline. Kernel-version matching does not by itself prove ABI compatibility or successful pre-HWC activation on every device.
Accepted kernels are 6.1.172, 6.1.157 and 6.1.134. Kernels 6.1.118 and 6.1.115 are no longer supported; matching version numbers does not prove ABI compatibility or successful pre-HWC activation. Older kernels still need reboot-time device verification.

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
