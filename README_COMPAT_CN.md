# PLF110 · 单一提前注入兼容版

已支持内核仅为 `6.1.172/157/134`，统一使用 `early` profile：每次启动在 HWC/SurfaceFlinger 前只尝试一次 KO 注入，并检查面板、connector、内核枚举和启动时序。失败或错过时机不晚期补注入、不重启 HWC。三个内核都会在注入成功后尝试挂载 `plf110-display-144.xml`；不按原厂 XML 哈希或 ColorOS 版本拦截。`6.1.157/134` 另外保留原策略、WebUI、Zygisk 和背光补偿。`6.1.118/115` 与未知内核拒绝安装。路由只依赖内核版本。

## 298 预发行版说明

- `display-compat.sh` 只返回单一 `early` profile；独立的 `legacy_policy` 标记仍只决定 `6.1.157/134` 是否保留旧应用策略、Zygisk、背光补偿和 KO 热重载。
- 所有支持内核都在 post-fs-data 中只尝试一次提前注入；成功后结构校验 `plf110-display-144.xml` 并尝试挂载到系统显示配置，不比较源/目标哈希。失败不晚期补载、不再次 enable、不重启 HWC。
- WebUI 应用刷新率策略在所有支持的 ColorOS 版本开放编辑；配置写到 user override XML，系统可能要重启手机后才重新读取。不会因保存而重启 HWC。
- `module.prop` 使用 `version=1.12.1-144-Stable-298`、`versionCode=298`。稳定通道 `update.json` 保持在 289，避免自动把预发行包推送给稳定用户；298 需从 Release 页面手动下载。
- 原 KO 不变。移除原厂 XML 哈希门后会覆盖目标 XML 的整份内容（包含随包 brightness map）；不同 ROM 的路径/格式或亮度曲线可能不兼容。仅做结构检查和 bind 可见性确认，不代表真机验证。

## WebUI KO 热重载（临时 Root，测试）

- 入口在 WebUI 底栏中间的“重载”页；仅 `6.1.157/134` 策略兼容内核且 KO 已完整启用时显示操作按钮。WebUI 通过 KernelSU 的 root 执行；不需要另开终端。
- 选择 `.ko` 后，文件以 16 KiB 分块上传到 `/data/adb/plf110_display_oc/ko-upload`，校验 AArch64 ELF 与模块名后暂存为 `PLF110_Display_OC.ko.next`。不强制校验 vermagic，实际是否可加载由 `insmod` 决定。
- 热重载先把 `peak_refresh_rate`/`user_refresh_rate` 临时设为 120，等待 KO 状态确认 `data_rate=1162`、`hopping=0`、`d_rate=0`，才写 `enable=0` 并 `rmmod`。如果 20 秒内没有确认回到 stock link，操作直接失败，不卸载 KO。
- 新 KO 加载后写 DSI `detect` 触发面板捕获，再 `enable=1`，要求 `captured=1`、`modes=5`、`mtk_modes=5`、`last_error=0`。成功后恢复原刷新率设置并删除测试 KO 暂存文件。
- 失败时先停用/卸载新 KO，恢复旧 KO 文件并重新加载、枚举、启用；恢复成功也会保留失败标记，WebUI 会提示上次热重载未完成。恢复失败时刷新率上限保留 120Hz，请重启手机。整个流程不重启 HWC/SurfaceFlinger。
- 热重载只替换 KO，不会改变应用策略、Zygisk 或背光配置。若当前内核本身存在链路钩子不触发问题，热重载不会修复它，只能用于测试新的 KO。
- About 页“界面外观”已改为五主题大卡片，并加入底栏长按/擦选触感开关；参考图中的系统莫奈取色和底栏样式切换未接入，因为当前 WebUI 没有对应系统接口或多底栏样式实现。

## Stable-289 正式版基线（历史说明）

历史 Stable-289 描述保留作记录；它当时的内核范围与分流已被当前本地测试版替代。当前支持范围及其余 31 个包条目、描述和 updateJson 沿用已有包基线。提前注入只在启动时序、面板连接、模块状态和实际 144 档检查通过后继续。历史包如未配置 `updateJson`，仍需按旧版升级说明手动覆盖。

## 本地版沿用的显示策略

- 三个已支持内核统一先尝试提前注入；验证内核存在 144 档后都尝试挂载随包配置。无原厂 hash 比对，因此 ROM 的 brightness map 可能被随包文件一并替换。系统分区不直接写入，但 bind mount 会改变运行时读取结果；默认值影响整个内屏，不是只针对单款游戏。
- 文件、SELinux 标签或 bind 检查失败时不继续挂载；不会自动重启 HWC。无需打开开发者选项；不修改温控和省电策略。
- PLF110_17.0.1.200(CN01) + `6.1.172-android14-11-o-gf87ad508a2ff` 实机安装 288 后，框架默认刷新率、默认峰值和默认渲染投票上限均从 121 变为 144。显示档位、渲染投票和游戏实际呈现帧率是三个不同读数。默认上限放宽不保证游戏满帧，可能增加功耗和发热。
- [原 Stable-289 正式包](https://gitee.com/lenluxue/PLF110-Display-Overclock-LKM/releases/download/v1.12.2-Stable-289/PLF110%20144Hz%20v1.12.2%20Stable%20289.zip) · SHA-256：`e1c5aa1af22974c59ad41ed1a987b797d90f804a5b36f3848d3fbabd55785182`。这是历史基线，不含本地的全内核提前注入改动。请勿刷入平台自动生成的源码压缩包。

## 安装与回退

1. 请备份重要数据，准备好 KernelSU 安全模式。超频仍可能导致闪屏、黑屏或无法启动。建议先将刷新率调回标准或 120 Hz，关闭其他强制刷新率模块。旧版本写入的设置和 XML 可能仍存在。
2. 用 KernelSU 安装 ZIP，音量上键确认，下键或超时取消。检查模块已启用，手动重启即可。不要另行重启 HWC、SurfaceFlinger 或 Zygote。
3. WebUI → 状态分别检查内核/框架 144 Hz 档位与默认渲染上限；同时可在应用页编辑应用刷新率策略。XML bind 失败时默认上限可能仍为 121，不代表内核一定没注入。应用覆盖列表保存后需重启手机；打开 WebUI 会改变前台场景。
4. 本版没有因未确认而触发的下次启动回退。遇到黑屏或启动异常，请用 KernelSU 安全模式禁用模块后重启，不要手动 `rmmod`。需要测试新 KO 时使用 WebUI 热重载，并按提示先确认回到 120Hz。若已备份 287 安装包且只需回退渲染改动，可覆盖安装 287 后重启。
5. 如缺少档位，可检查 `/data/adb/plf110_display_oc.log` 中最近一次启动的 `profile=early`、`early:` 和 `internal mode records`。

## 实现与边界

- 基线 `dd1c4cd476af37f4f74169b19a2d1b4d8c2f39d7`，复用 Stable-285 的 `PLF110_Display_OC.ko`，SHA-256 `80c4b4b07b0e4babd1a4d12faee097f0a1e79186521fc845a775ee60f2b9abaf`。原 KO 标记 6.1.157，目标内核 6.1.172；过往日志显示能加载且有五档，但面板枚举兼容钩子曾未启用。未伪造版本、未重编译，不能据此保证 ABI 兼容。
- 任一系统版本/机型标识搭配三个已支持内核之一：仅在 post-fs-data 检查 HWC/SF 未启动、AA600 面板已绑定、DSI 连接器可用。加载后必要时发一次 DRM `detect`，让原 KO 捕获面板；仅在捕获和四档检查通过后尝试 `enable`。驱动仍会触发 DRM 热插拔通知。失败或错过时机不做后期注入，不自动或经 WebUI 重启 HWC。
- `6.1.157/134` 保留既有 OEM 应用策略流程；WebUI 另存的 user override XML 在三个内核上都允许编辑。ColorOS 可能延迟到整机重启才应用这份 WebUI 覆盖配置。
- `6.1.157/134` 的 KO vermagic/私有 ABI 与目标内核并非完整匹配，提前尝试可能被拒绝或存在 ABI 风险。`6.1.118/115` 已明确不支持。小版本匹配和模拟测试不等于真机验证，应准备 KernelSU 安全模式。
- 参考系统 init 定义：重启 HWC 会联动重启 SurfaceFlinger，后者可联动已运行的 Zygote。现有日志只能确定重载时序，不能证明它是黑屏的唯一原因。

## 复现

在本地修改后的源码根目录执行，以原版 Stable-285 ZIP 为输入；测试临时文件统一写到 `/data/local/tmp/临时目录/plf110-tests`，完成后删除该目录：

```sh
TEST_TMP=/data/local/tmp/临时目录/plf110-tests
mkdir -p "$TEST_TMP"
export PLF_TEST_TMP="$TEST_TMP"
sh scripts/test_profile_host.sh
python3 scripts/test_ko_reload.py
python3 scripts/package_compat.py --base /path/to/PLF110-144-v1.12.2-Stable-285.zip "$TEST_TMP/compat-test.zip"
python3 scripts/test_compat_zip.py "$TEST_TMP/compat-test.zip"
rm -rf -- "$TEST_TMP"
```

最后一项仅在 Linux 临时目录中模拟安装与启动，不加载内核模块。不要在真机直接运行启动脚本做测试。
