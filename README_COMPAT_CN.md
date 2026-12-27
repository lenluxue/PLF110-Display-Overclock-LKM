# PLF110 · 292 热重载本地测试版

所有已支持内核 `6.1.172/157/134/118/115` 均在 HWC/SurfaceFlinger 启动前尝试注入，每次启动检查面板、connector、内核枚举和启动时序。失败或错过时机不晚期补注入、不重启 HWC。`6.1.157/134/118/115` 仍保留旧版策略、WebUI、Zygisk 和背光补偿；只有 `6.1.172` 使用只读的 ColorOS 17 安全策略。未知内核仍拒绝安装。路由不依赖可修改的机型名或系统版本字符串。

## 本地修改（尚未发布）

- `display-compat.sh` 继续以策略区分 `6.1.172=early200`、`6.1.157/134/118/115=legacy`；另将这些 profile 的 KO 注入统一提前到 post-fs-data，并且只尝试一次。旧内核策略配置不变。
- 安装时旧属性和 Zygisk 组件仍只对 `legacy` 恢复。所有内核均不在开机后补载 KO、不再次 enable、不重启 HWC；旧内核在提前注入验证成功后启动原有应用策略/刷新率维护/背光补偿 worker。
- `module.prop` 使用 `version=1.12.2-144-292-hotreload-test`、`versionCode=292`；描述和 `updateJson` 保持不变。未上传发布、未改远程更新信息，也未自动安装或重启手机。
- 原 KO 与 XML 校验条件不变。旧内核的驱动就绪时刻和原厂 XML 可能不同，不能承诺每个版本均成功枚举或放宽默认渲染上限。模拟测试仅验证控制流，不等于真机兼容验证。

## WebUI KO 热重载（临时 Root，测试）

- 入口在 WebUI 底栏中间的“重载”页，不在应用页里；只有 legacy 内核且 KO 已完整启用时显示操作按钮。
- 仅 `legacy` 内核且当前 KO 已完整启用时显示入口。WebUI 通过 KernelSU 的 root 执行；不需要另开终端。
- 选择 `.ko` 后，文件以 16 KiB 分块上传到 `/data/adb/plf110_display_oc/ko-upload`，校验 AArch64 ELF 与模块名后暂存为 `PLF110_Display_OC.ko.next`。不强制校验 vermagic，实际是否可加载由 `insmod` 决定。
- 热重载先把 `peak_refresh_rate`/`user_refresh_rate` 临时设为 120，等待 KO 状态确认 `data_rate=1162`、`hopping=0`、`d_rate=0`，才写 `enable=0` 并 `rmmod`。如果 20 秒内没有确认回到 stock link，操作直接失败，不卸载 KO。
- 新 KO 加载后写 DSI `detect` 触发面板捕获，再 `enable=1`，要求 `captured=1`、`modes=5`、`mtk_modes=5`、`last_error=0`。成功后恢复原刷新率设置并删除测试 KO 暂存文件。
- 失败时先停用/卸载新 KO，恢复旧 KO 文件并重新加载、枚举、启用；恢复成功也会保留失败标记，WebUI 会提示上次热重载未完成。恢复失败时刷新率上限保留 120Hz，请重启手机。整个流程不重启 HWC/SurfaceFlinger。
- 热重载只替换 KO，不会改变应用策略、Zygisk 或背光配置。若当前内核本身存在链路钩子不触发问题，热重载不会修复它，只能用于测试新的 KO。
- About 页“界面外观”已改为五主题大卡片，并加入底栏长按/擦选触感开关；参考图中的系统莫奈取色和底栏样式切换未接入，因为当前 WebUI 没有对应系统接口或多底栏样式实现。

## Stable-289 正式版基线（历史说明）

保留用户自定义 `module.prop` 描述和 `updateJson`；版本沿用原有 1.12.2 系列，`versionCode=289`。附件名为 `PLF110 144Hz v1.12.2 Stable 289.zip`。与用户提供的 288 包相比，`customize.sh` 更新安装器显示名和支持提示，`display-compat.sh` 将分支选择改为只看内核主版本，`module.prop` 仅更新 version/versionCode；其余 31 个包条目不变，描述和 updateJson 保持原值。内核 `6.1.172` 进入不重启 HWC 的提前注入分支，不依赖机型名、ColorOS 版本或 build 尾号；`6.1.157/134/118/115` 进入 legacy。故 ColorOS 16 的 `.200` 若实际内核为 6.1.134 仍走旧分支。提前注入只有在启动时序、面板连接、模块状态和实际 144 档检查通过后才继续。原版 288 如未配置 `updateJson`，请手动覆盖安装 289 一次。

## 本地版沿用的显示策略

- 五个已支持内核均先尝试提前注入。确认内核注入五档且存在自定义 144 Hz 后，只有 `6.1.172` 会比对当前内屏配置和随包配置的 SHA-256，并尝试文件级 bind mount；旧内核继续执行原有 OEM 配置/应用策略流程。系统分区不写入，原厂亮度曲线逐字节保留。只增加 `refreshRate/defaultRefreshRate` 和 `refreshRate/defaultPeakRefreshRate`，值均为 144，不设置最低刷新率。默认值影响整个内屏，并非只针对单款游戏。
- 原厂配置不匹配、内核缺档、错过时机或文件准备失败时不覆盖。若框架没读到挂载，保留原有调度，不触发重载。无需打开开发者选项；不修改温控和省电策略。
- PLF110_17.0.1.200(CN01) + `6.1.172-android14-11-o-gf87ad508a2ff` 实机安装 288 后，框架默认刷新率、默认峰值和默认渲染投票上限均从 121 变为 144。显示档位、渲染投票和游戏实际呈现帧率是三个不同读数。默认上限放宽不保证游戏满帧，可能增加功耗和发热。
- [原 Stable-289 正式包](https://gitee.com/lenluxue/PLF110-Display-Overclock-LKM/releases/download/v1.12.2-Stable-289/PLF110%20144Hz%20v1.12.2%20Stable%20289.zip) · SHA-256：`e1c5aa1af22974c59ad41ed1a987b797d90f804a5b36f3848d3fbabd55785182`。这是历史基线，不含本地的全内核提前注入改动。请勿刷入平台自动生成的源码压缩包。

## 安装与回退

1. 请备份重要数据，准备好 KernelSU 安全模式。超频仍可能导致闪屏、黑屏或无法启动。建议先将刷新率调回标准或 120 Hz，关闭其他强制刷新率模块。旧版本写入的设置和 XML 可能仍存在。
2. 用 KernelSU 安装 ZIP，音量上键确认，下键或超时取消。检查模块已启用，手动重启即可。不要另行重启 HWC、SurfaceFlinger 或 Zygote。
3. WebUI → 状态分别检查内核/框架 144 Hz 档位与默认渲染上限；也可查启动日志 `early200: framework default=144.0 peak=144.0 default_vote=144.0`。原厂 XML 不匹配时默认上限可能仍为 121，不代表内核一定没注入。切回游戏实战后再采样，打开 WebUI 会改变前台场景。
4. 本版没有因未确认而触发的下次启动回退。遇到黑屏或启动异常，请用 KernelSU 安全模式禁用模块后重启，不要手动 `rmmod`。需要测试新 KO 时使用 WebUI 热重载，并按提示先确认回到 120Hz。若已备份 287 安装包且只需回退渲染改动，可覆盖安装 287 后重启。
5. 如缺少档位，可检查 `/data/adb/plf110_display_oc.log` 中最近一次启动的 `profile=`、`early200:` 和 `internal mode records`。

## 实现与边界

- 基线 `dd1c4cd476af37f4f74169b19a2d1b4d8c2f39d7`，复用 Stable-285 的 `PLF110_Display_OC.ko`，SHA-256 `80c4b4b07b0e4babd1a4d12faee097f0a1e79186521fc845a775ee60f2b9abaf`。原 KO 标记 6.1.157，目标内核 6.1.172；过往日志显示能加载且有五档，但面板枚举兼容钩子曾未启用。未伪造版本、未重编译，不能据此保证 ABI 兼容。
- 任一系统版本/机型标识搭配五个已支持内核之一：仅在 post-fs-data 检查 HWC/SF 未启动、AA600 面板已绑定、DSI 连接器可用。加载后必要时发一次 DRM `detect`，让原 KO 捕获面板；仅在捕获和四档检查通过后尝试 `enable`。驱动仍会触发 DRM 热插拔通知。失败或错过时机不做后期注入，不自动或经 WebUI 重启 HWC。
- `early200` 仍不主动改写系统设置数据库/厂商应用策略 XML，也不启用旧 Zygisk 或额外背光补偿；`legacy` 继续使用原有策略。旧版已经写入的设置不会自动还原；切换策略前需先通过旧版卸载恢复机制或安全模式处理。
- 旧内核 6.1.157、6.1.134、6.1.118、6.1.115 不再在开机后补载 KO 或重载 HWC，但保留其它旧策略。KO 的 vermagic/私有 ABI 基线与这些内核并不完全相同；提前尝试可能被内核拒绝，或存在 ABI 不兼容风险。小版本匹配和模拟测试都不等于真机验证，需准备 KernelSU 安全模式，不应据此宣称旧内核已验证。
- 参考系统 init 定义：重启 HWC 会联动重启 SurfaceFlinger，后者可联动已运行的 Zygote。现有日志只能确定重载时序，不能证明它是黑屏的唯一原因。

## 复现

在本地修改后的源码根目录执行，以原版 Stable-285 ZIP 为输入，输出文件需不存在：

```sh
sh scripts/test_profile_host.sh
python3 scripts/test_ko_reload.py
python3 scripts/package_compat.py --base /path/to/PLF110-144-v1.12.2-Stable-285.zip compat.zip
python3 scripts/test_compat_zip.py compat.zip
```

最后一项仅在 Linux 临时目录中模拟安装与启动，不加载内核模块。不要在真机直接运行启动脚本做测试。
