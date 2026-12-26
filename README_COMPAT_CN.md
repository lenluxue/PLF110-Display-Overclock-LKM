# PLF110 · 1.12.2-Stable-289

内核 6.1.172 使用提前注入方案，每次启动均自动检查条件且不重启 HWC；6.1.157/134/118/115 使用旧内核分支。路由仅按内核版本选择，不读取可被修改的机型名或系统版本字符串；6.1.172 的激活仍受 connector、启动时序及内核枚举校验约束。

## 289 更新说明

保留用户自定义 `module.prop` 描述和 `updateJson`；版本沿用原有 1.12.2 系列，`versionCode=289`。附件名为 `PLF110 144Hz v1.12.2 Stable 289.zip`。与用户提供的 288 包相比，`customize.sh` 更新安装器显示名和支持提示，`display-compat.sh` 将分支选择改为只看内核主版本，`module.prop` 仅更新 version/versionCode；其余 31 个包条目不变，描述和 updateJson 保持原值。内核 `6.1.172` 进入不重启 HWC 的提前注入分支，不依赖机型名、ColorOS 版本或 build 尾号；`6.1.157/134/118/115` 进入 legacy。故 ColorOS 16 的 `.200` 若实际内核为 6.1.134 仍走旧分支。提前注入只有在启动时序、面板连接、模块状态和实际 144 档检查通过后才继续。原版 288 如未配置 `updateJson`，请手动覆盖安装 289 一次。

## 自 288 沿用的显示策略

- 仅在内核主版本为 `6.1.172` 的提前注入分支：确认内核注入了五档且存在自定义 144 Hz 后，比对当前内屏配置与随包配置的 SHA-256，采用文件级 bind mount。系统分区不写入，原厂亮度曲线逐字节保留。只增加 `refreshRate/defaultRefreshRate` 和 `refreshRate/defaultPeakRefreshRate`，值均为 144，不设置最低刷新率。默认值影响整个内屏，并非只针对单款游戏。
- 原厂配置不匹配、内核缺档、错过时机或文件准备失败时不覆盖。若框架没读到挂载，保留原有调度，不触发重载。无需打开开发者选项；不修改温控和省电策略。
- PLF110_17.0.1.200(CN01) + `6.1.172-android14-11-o-gf87ad508a2ff` 实机安装 288 后，框架默认刷新率、默认峰值和默认渲染投票上限均从 121 变为 144。显示档位、渲染投票和游戏实际呈现帧率是三个不同读数。默认上限放宽不保证游戏满帧，可能增加功耗和发热。
- [下载 KernelSU 安装包](https://gitee.com/lenluxue/PLF110-Display-Overclock-LKM/releases/download/v1.12.2-Stable-289/PLF110%20144Hz%20v1.12.2%20Stable%20289.zip) · SHA-256：`e1c5aa1af22974c59ad41ed1a987b797d90f804a5b36f3848d3fbabd55785182`。请勿刷入平台自动生成的源码压缩包。

## 安装与回退

1. 请备份重要数据，准备好 KernelSU 安全模式。超频仍可能导致闪屏、黑屏或无法启动。建议先将刷新率调回标准或 120 Hz，关闭其他强制刷新率模块。旧版本写入的设置和 XML 可能仍存在。
2. 用 KernelSU 安装 ZIP，音量上键确认，下键或超时取消。检查模块已启用，手动重启即可。不要另行重启 HWC、SurfaceFlinger 或 Zygote。
3. WebUI → 状态查看默认上限是否为 144 FPS；也可查启动日志 `early200: framework default=144.0 peak=144.0 default_vote=144.0`。若仍为 121，配置未完全生效。切回游戏实战后再采样，打开 WebUI 会改变前台场景。
4. 本版没有因未确认而触发的下次启动回退。遇到黑屏或启动异常，请用 KernelSU 安全模式禁用模块后重启，不要热卸载 KO。若已备份 287 安装包且只需回退渲染改动，可覆盖安装 287 后重启。
5. 如缺少档位，可检查 `/data/adb/plf110_display_oc.log` 中最近一次启动的 `profile=`、`early200:` 和 `internal mode records`。

## 实现与边界

- 基线 `dd1c4cd476af37f4f74169b19a2d1b4d8c2f39d7`，复用 Stable-285 的 `PLF110_Display_OC.ko`，SHA-256 `80c4b4b07b0e4babd1a4d12faee097f0a1e79186521fc845a775ee60f2b9abaf`。原 KO 标记 6.1.157，目标内核 6.1.172；过往日志显示能加载且有五档，但面板枚举兼容钩子曾未启用。未伪造版本、未重编译，不能据此保证 ABI 兼容。
- 任一系统版本/机型标识搭配 `6.1.172-*` 内核：仅在 post-fs-data 检查 HWC/SF 未启动、AA600 面板已绑定、DSI 连接器可用。加载后必要时发一次 DRM `detect`，让原 KO 捕获面板；仅在捕获和四档检查通过后尝试 `enable`。驱动仍会触发 DRM 热插拔通知。失败或错过时机不做后期注入，不自动或经 WebUI 重启 HWC。
- `.200` 不主动改写系统设置数据库、厂商应用刷新策略 XML 或显示属性，不启用旧 Zygisk、应用策略或背光补偿。建议在更新系统后重新安装对应分支；从旧系统直接 OTA 可能已加载旧属性，不能依赖启动脚本撤回已生效的属性。
- PLF110 旧内核 6.1.157、6.1.134、6.1.118、6.1.115：安装时恢复旧组件，成功注入且系统就绪后按启动 ID 重载 HWC 一次；保留 285 对历史 `hwc_reload.disabled` 的处理。旧 ColorOS 17 仍由系统管理应用策略。其他组合不支持；模拟分支测试不等于各版本真机验证。
- 参考系统 init 定义：重启 HWC 会联动重启 SurfaceFlinger，后者可联动已运行的 Zygote。现有日志只能确定重载时序，不能证明它是黑屏的唯一原因。

## 复现

在 `v1.12.2-Stable-289` 源码根目录执行，以原版 Stable-285 ZIP 为输入，输出文件需不存在：

```sh
sh scripts/test_profile_host.sh
python3 scripts/package_compat.py --base /path/to/PLF110-144-v1.12.2-Stable-285.zip compat.zip
python3 scripts/test_compat_zip.py compat.zip
```

最后一项仅在 Linux 临时目录中模拟安装与启动，不加载内核模块。不要在真机直接运行启动脚本做测试。
