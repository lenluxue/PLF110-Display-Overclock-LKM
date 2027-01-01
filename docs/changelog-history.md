![PLF110 144Hz](https://raw.githubusercontent.com/lenluxue/PLF110-Display-Overclock-LKM/main/assets/IMG_20261003_094440.jpg)

> lenluxue

## [1.12.3-Stable-298] - 2027-01-01

- 发布 Stable 298 正式版，附件为 `PLF110-144-v1.12.3-Stable-298.zip`，`versionCode=298`。
- 仅支持内核 `6.1.172/157/134`，统一采用 HWC/SurfaceFlinger 启动前的一次性 `early` 注入。失败后不晚期补注入、不重启 HWC。移除 `6.1.118/115` 支持。
- 使用 `plf110-display-144.xml`。三个支持内核在注入确认 144 Hz 档后尝试 bind mount，不再按目标 ROM XML 哈希拦截，保留源文件结构和 bind 可见性检查。文件含 brightness map，ROM 兼容性需实机验证。
- ColorOS 17 可编辑 WebUI 应用刷新率覆盖，系统框架可能需要整机重启后重新读取。
- 6.1.157/134 保留旧应用策略、Zygisk、额外背光补偿和 KO 热重载兼容项。
- 稳定更新 JSON 指向 Gitee 正式附件。附件 SHA-256：`571a5cc5832d8c58a76ffc517cd4b09f7f026695c2830e6525d3752baf2db904`。

## [1.12.1-Stable-298] - 2027-01-01 (Pre-release)

- All supported kernels use the single pre-HWC `early` injection route; 6.1.118/115 are no longer supported.
- Renamed the display configuration source to `plf110-display-144.xml`. After the 144 Hz kernel mode is verified, all supported kernels attempt the bind mount without an OEM XML hash gate. The file includes a brightness map, so ROM compatibility still requires device testing.
- WebUI app refresh-rate overrides are editable on ColorOS 17; a full reboot may be required before the framework reloads them. The module never restarts HWC.
- Pre-release asset: `PLF110-144-v1.12.1-test-298.zip`. Stable `update.json` remains at 289, so this pre-release is not automatically offered to stable users.

## [1.12.2-Stable-289] - 2026-12-26

- 保留用户自定义的 `module.prop` 描述和 `updateJson`；沿用 1.12.2 版本系列，`versionCode=289`。
- 发行包命名与前几版一致：`PLF110 144Hz v1.12.2 Stable 289.zip`。安装提示显示 Stable-289，安装时仍需音量键确认。
- 相对用户提供的 288 包，`customize.sh` 更新安装器显示名并移除旧内核分支上的机型/系统版本字符串拦截；`module.prop` 更新 version/versionCode。描述、updateJson 和 KO 保持原值，其他 31 个包条目未改。6.1.157/134/118/115 按内核版本进入 legacy，6.1.172 按内核版本进入不重启 HWC 的提前注入分支；因此 ColorOS 16 的 .200 搭配 6.1.134 时仍走 legacy。原版 288 若无 `updateJson`，需手动覆盖安装一次。SHA-256：`c93cde8c2bfdc40c1eaa095c545c2d9e1d5d1efa7c643dff63627e372c1e44c7`。[安装与回退](../README_COMPAT_CN.md)

## [1.12.2-Stable-288] - 2026-12-25

- `.200` 在 144 Hz 提前注入成功后仅对匹配的内屏配置挂载 144 Hz 默认值，针对游戏已请求 144 Hz、系统默认渲染上限仍为 121 FPS 的情况。不锁最低刷新率，不要求开发者选项。
- 状态页及开机日志区分实际内屏刷新率和系统默认渲染投票上限，配置未生效时不显示成功。应用实际帧率需在游戏前台另行验证。
- 保留原 KO、旧系统分支、原厂亮度曲线、温控和省电策略。无需打开 WebUI 确认。详见[安装与回退](../README_COMPAT_CN.md)。

## [1.12.3-Stable-287] - 2026-12-25

- 适配 PLF110_17.0.1.200(CN01) 指定内核，在 HWC 首次启动前枚举内屏，避免重启 HWC 引发的显示中断。错过时机不在开机后补注入。
- 每次启动自动运行，无需 WebUI 确认。若出现黑屏，请用 KernelSU 安全模式禁用模块。
- 状态页按内屏真实模式表识别 144 Hz，不把保存的偏好或外屏档位算在内。
- 保留旧内核的 HWC 重载和配套组件；沿用 Stable-285 的 KO。详见[兼容说明](../README_COMPAT_CN.md)。

## [1.12.2-Stable-285] - 2026-12-19

- WebUI 重构：五套可切换设计语言（MD4 表现力 / 液态玻璃 / Material 3 / Miuix / Soft UI），深浅色独立，选择保存在本机。
- 底部导航改为悬浮 scrub 底栏：长按抬起后左右拖动擦选切页，激活图标 1.24×、兄弟压暗、进度轨、图标+标签气泡与触觉反馈；短按直接切页，不支持 PointerEvent 的宿主自动降级。
- 新增亮度补偿页：增益滑杆（70–100，步进 0.1）、内核同步开关、曲线 SVG 编辑器（拐点/低中高三段/低端压暗/高端修正），校验与内核 `brightness_gain.h`/`brightness_config.h` 逐条一致，保存后 worker 热读生效。
- `api.sh` 新增 `brightness-get` / `brightness-set` / `live` 命令；状态页扩展四层链路判定、内核/亮度链路与设备遥测，进入页面每 5 秒轮询。
- 样式拆分 `webui/css/`（themes/base/apps/brightness/status/dock/overlay）+ 直连加载；新增 `webui/js/scrub-dock.js`、`webui/js/brightness.js`。KO、worker 与启动流程不变。
- 真机体验后修复：卡片改 accent 色染渐变 + inset 高光 + 双层阴影（对齐同机 AppKeep 质量）；底栏加长按进度轨与邻近分层、tooltip 带图标、松手按最后拖动提交；补回分页规则；刷新率弹层 auto 默认值改副标签防折行；滑杆方角与触控区修正；曲线拖拽改容器级监听；应用图标去 lazy 加载；非 glass 主题关闭 backdrop-filter 与无回弹缓动降低底栏卡顿；桥接加 30s 超时/防双回调/初始化重试；只读模式真正禁存；后台轮询暂停。

## [1.12.2-Stable-284] - 2026-12-06

- `action.sh` 新增四层判定、亮度补偿诊断与 `--json` 输出。
- WebUI 重构：MD3 + Monet 色盘、底部三页导航（应用/状态/关于）、状态页遥测、外观三态切换。
- WebUI 细节：筛选改 MD3 分段控件并压到一行；关于页补另外三个模块仓库；版本等字段改由 `action.sh --json` 读取。
- WebUI 性能：列表容器与 sticky 条去掉 backdrop 模糊，图标改视口懒加载，切页不再阻塞在主线程。
- 资源优化：banner 与图标转 WebP，整包 602 KB 降至 254 KB。KO 与 283 一致。
- ColorOS 17 适配：WebUI 转为只读（`api.sh device` 探测版本），`post-fs-data.sh` 以 `policy_mode=disabled` 只注入 144 档位、不推送应用策略。
- 修复刷新率面板的「取消 / 保存」被底部导航遮挡，保存后提示需重启显示服务且可一键执行。

## [1.12.2-Stable-283] - 2026-12-05

- 新增 banner.png。
- 更新版本号至 1.12.2 / 283。
- brightness.conf 精简为纯参数三行，去掉注释。
- 二游排除名单新增 com.manjuu.promilia。
- WebUI 图标更新。

## [1.12.2-Stable-282] - 2026-11-13

- 更新至 Stable-282，新增应用刷新率 WebUI。
- 优化玻璃界面、标签配色与交互，区分系统默认和手动设置。
- 合并亮度配置，保留原有 144Hz、指纹与启动流程。

## [1.12.2-Stable-281] - 2026-10-31

- 更新版本号至 1.12.2 / 281。
- 优化 144Hz 亮度补偿曲线与两端校准。
- 同步源码与实现说明，保留原有刷新率和应用策略。

## [1.12.1-Stable-280] - 2026-10-31

- 优化 144Hz 亮度补偿，正常背光请求在发送前单次处理。
- 默认补偿 93%，保留现有刷新率与应用策略。
- 更新版本号，完善实现说明和配套模块流程。

## [1.12.1-Stable-279] - 2026-10-31

- 优化 144Hz 切换亮度补偿，默认 93%，支持 0.1% 调节。
- 更新版本号，精简项目说明。

## [1.12.1-Stable-278] - 2026-10-25

### 更新说明
- 更新版本号。
- 解决了提出问题的人。
- 将 144Hz 模式链路调整为 1399Mbps。

## [1.12.1-Stable-277] - 2026-10-07

### Fixed
- 修复部分已在设置中指定 144Hz 的应用，在下拉控制中心或切换窗口后被 120Hz 请求压制、无法恢复 144Hz 的问题。
- 切换路径和初始化参数统一为 1375Mbps，目标实测约 145Hz。

### Verified
- SHA-256：`ad2bc6a627f5cd05c556e2e0c8807a380c86ded3c099e49cb0091a69455924b3`。

## [1.12.1-Stable-275] - 2026-10-07

### Changed
- 将 144Hz 模式的 DSI 链路调整为 1375Mbps（按 145Hz 链路推算）；其他刷新率策略和应用刷新率配置保持不变。

### Verified
- 基于 `PLF110-144-v1.12.1-Stable-274.zip` 原始 KO 仅替换 144Hz 链路常量，并通过模块静态检查、脚本语法检查、ZIP 完整性检查和基准包逐文件保留校验。
- 资产 SHA-256：`d30ec033ec24499bf01c561bc279bb440b9b7093b2328fb94365b7f459d0e45f`。
- 解决了提出问题的人。

## [1.12.1-Stable-274] - 2026-10-06

### Fixed
- 修复了会导致超频失效的 bug：
1.进入系统后不重启 vendor HWC 服务
2.注入的 144Hz 档位没有被显示栈采用
- 修复后每次开机都会在系统启动完成、开机动画停止之后，强制重启一次 `vendor.hwcomposer-3-2`；每次开机只重启一次，且不会在开机动画期间动手，避免出现卡第一屏。

### Changed
- 不再用 `hwc_reload.disabled` 拦截自动重启，历史残留文件不会继续挡住这次修复。
- 二游（原神、崩坏 3、星穹铁道、绝区零、鸣潮、明日方舟、碧蓝航线、FGO、公主连结、阴阳师等 24 个包）不再纳入 144Hz 游戏策略，回落到普通应用 120Hz。
- OEM 游戏区间会把整段游戏包批量写成 144Hz，所以额外在写入后覆盖回 120Hz，用户级刷新率覆盖文件里的旧 144Hz 记录也会一并清掉。
- /data/local/tmp/plf110-capture 的启动取证日志在服务启动时清理一次，之后每 24 小时清理一次；只删除该目录第一层超过 24 小时的普通文件，保留新日志和目录结构。

### Verified
- 资产 SHA-256：`3b62a8cb4c54f2d3e35368e80c2f4ba22d680db8cd4703653f875cd3b1dbde05`。

- 解决了提出问题的人。

## [1.12.1-Stable-273] - 2026-10-06

### Verified
- 144Hz LKM 状态：`installed=1`、`hooks=3/3`、`modes=5`、`validation_failures=0`。
- 资产 SHA-256：`ae08ad9936d606a2c524c327127d543ac8f1167d95fb2b29c168740a24faa191`。

## [1.12.1-Stable-268] - 2026-10-05

### Compatibility
- 仅支持 PLF110；安装后请手动重启设备

## [1.12.1-Stable-267] - 2026-10-05

### Added
- KernelSU Manager 更新日志加入远程图片渲染测试
- 应用刷新率策略：普通应用 120Hz、短视频 60Hz、游戏 144Hz
- 全部游戏写入自定义应用刷新率的 144Hz 预设（原厂游戏区 + 扩展名单，共 174 个包）
### Fixed
- ColorOS 在开机后把 `peak_refresh_rate` 改回 120，导致游戏实际只能到 120Hz；现于开机完成后的启动窗口内自动恢复 144Hz 上限
### Changed
- 用户刷新率覆盖 XML 改为单次批量改写，避免 `post-fs-data` 阶段为每个游戏启动独立进程
### Compatibility
- 非游戏应用与用户已有的自定义刷新率选择保持不变
- 用户覆盖原文件在模块状态目录保留备份，卸载模块时恢复

## [1.12.1-Stable-251] - 2026-10-03
### Fixed
- 解决了提出问题的人
### Changed
- 更新版本号
### Compatibility
- 我怎么知道
