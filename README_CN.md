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

**292 本地热重载测试版**：版本标识为 `1.12.2-144-292-hotreload-test`，保留用户的 `module.prop` 描述和 `updateJson`。本地修改尚未发布，页面上方的正式版下载链接不包含这次修改。

所有已支持内核 `6.1.172/157/134/118/115` 均在 HWC/SurfaceFlinger 启动前尝试注入，失败不晚期补注入、不重启 HWC。旧内核在注入验证成功后仍启用旧版应用策略、Zygisk 和背光补偿；6.1.172 仍使用只读的 ColorOS 17 安全策略，并在 XML 校验通过后才尝试挂载配置。未知内核仍拒绝安装。旧内核 KO 提前加载尚未真机验证，可能被 ABI 检查拒绝；请准备 KernelSU 安全模式。详见[兼容说明](README_COMPAT_CN.md)。

292 为 legacy 内核增加了 WebUI 临时 Root KO 热重载，并把入口移到五栏底栏中间的“重载”页；可上传测试 KO，确认显示链路回到 stock 120Hz 后卸载/加载并重新枚举，失败会尝试恢复旧 KO。界面外观页改为五主题大卡片并加入底栏触感开关。它不重启 HWC/SurfaceFlinger，也不解决 6.1.115 上 144 链路钩子未触发的问题。

设计细节与目录结构见 [Stable-285 WebUI](docs/Stable-285-WebUI.md)。

## 兼容与风险

基线为 PLF110 / MT6989；正式版曾验证的环境不等于本地测试版已经验证。
接受内核 6.1.172、6.1.157、6.1.134、6.1.118、6.1.115；小版本一致不代表 ABI 一定兼容，各旧内核的提前注入仍需重启后的真机验证。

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
