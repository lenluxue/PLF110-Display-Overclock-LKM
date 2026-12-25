# PLF110 屏幕超频 · 144Hz

[English](README.md) · [下载](https://github.com/lenluxue/PLF110-Display-Overclock-LKM/releases/latest) · [更新日志](docs/changelog-history.md)

![PLF110 144Hz](assets/IMG_20261003_094440.jpg)

一加 Ace 5 竞速版（PLF110）AA600 面板的运行时超频模块。
新增 144Hz 档位，保留原厂刷新率，支持 144Hz 下使用指纹。
不修改 DTBO，不替换原厂面板驱动。

## 安装

使用 KernelSU 等 root 管理器安装正式发行版 ZIP，然后手动重启。
启用后每次开机自动运行，不需要在 WebUI 中确认。如遇黑屏，请用 KernelSU 安全模式禁用模块。

## 当前版本

**Stable-289**：版本沿用 1.12.2 系列，保留用户的 `module.prop` 描述并恢复其 `updateJson` 地址。若当前安装的 288 没有更新地址，请手动覆盖安装 289 一次。

PLF110_17.0.1.200(CN01) 搭配 `6.1.172-android14-11-o-gf87ad508a2ff` 时，在 HWC 首次启动前枚举内屏，不重启 HWC，不强制切档，不启用额外背光补偿。仅对匹配的内屏临时挂载刷新配置，默认渲染上限目标为 144 FPS，最低刷新率仍由系统管理。旧系统保留注入成功后重载一次 HWC 的流程。详见[兼容说明](README_COMPAT_CN.md)。

设计细节与目录结构见 [Stable-285 WebUI](docs/Stable-285-WebUI.md)。

## 兼容与风险

基线为 PLF110 / MT6989，已验证系统环境包含 ColorOS 17、ColorOS 16.1。
旧版内核分支接受 6.1.157、6.1.134、6.1.118、6.1.115；小版本一致不代表 ABI 一定兼容。

超频有闪屏、花屏、黑屏和启动失败风险；请保留禁用模块的恢复方式。
亮度系数是本机观感校准值，不保证所有亮度、HDR、指纹场景完全一致。

## 源码与致谢

- [Stable-285 WebUI 设计](docs/Stable-285-WebUI.md)
- [Stable-282 实现说明](docs/Stable-282.md)
- [构建与 ABI 参考](docs/Reference-build_CN.md)
- [配套模块流程](docs/Stable-282-Module.md)
- [历史更新日志](docs/changelog-history.md)

感谢 [Yunnijian/MTK-Display-Overclock-LKM](https://github.com/Yunnijian/MTK-Display-Overclock-LKM)、
原作者 Smartisan_Apple_Kt、[OnePlusOSS](https://github.com/OnePlusOSS) 和 MediaTek。

作者：**lenluxue** · [GPL-2.0-only](LICENSE) · [来源说明](NOTICE)
