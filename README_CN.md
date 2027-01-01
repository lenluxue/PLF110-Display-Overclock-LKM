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

**Stable 298 正式版**：版本标识为 `1.12.3-144-Stable-298`，附件名为 `PLF110-144-v1.12.3-Stable-298.zip`。稳定更新通道已更新到 versionCode 298。

所有已支持内核 `6.1.172/157/134` 统一归为 `early`，均只在 HWC/SurfaceFlinger 启动前尝试一次注入；失败不晚期补注入、不重启 HWC。注入成功且内核有 144 档后，三个内核都会尝试挂载 `plf110-display-144.xml`，不再按 ROM XML 哈希拦截；该文件含 brightness map，可能替换 ROM 的整份运行时显示配置。WebUI 应用刷新率策略在 ColorOS 17 也可编辑，框架可能要重启手机后重新读取。6.1.157/134 仍保留原应用策略、Zygisk、背光补偿和 KO 热重载。6.1.118/115 不再支持；请准备 KernelSU 安全模式。详见[兼容说明](README_COMPAT_CN.md)。

298 统一受支持内核的提前注入路径，移除 6.1.118/115 支持；所有支持内核都尝试挂载 144 Hz 显示 XML，WebUI 应用刷新率配置在 ColorOS 17 也允许编辑。为保留旧策略兼容的内核继续提供 WebUI 临时 Root KO 热重载。不会重启 HWC/SurfaceFlinger。

设计细节与目录结构见 [Stable-285 WebUI](docs/Stable-285-WebUI.md)。

## 兼容与风险

基线为 PLF110 / MT6989；正式版曾验证的环境不等于本地测试版已经验证。
接受内核 6.1.172、6.1.157、6.1.134；6.1.118 和 6.1.115 已移除支持。小版本一致不代表 ABI 一定兼容，旧内核提前注入仍需重启后的真机验证。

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
