![PLF110 144Hz](https://raw.githubusercontent.com/lenluxue/PLF110-Display-Overclock-LKM/main/assets/IMG_20261003_094440.jpg)

> lenluxue

# Stable-284 模块流程

Stable-284 只动脚本与 WebUI，KO、Zygisk 库、亮度 worker、策略读取器、`brightness.conf` 和
`system.prop` 全部沿用 283。这一版的重点是**把长期存在的静默失效点补上**，以及重做 WebUI。

## 脚本改动

| 位置 | 改动 | 解决的问题 |
| --- | --- | --- |
| `uninstall.sh` | 卸载时还原 `peak_refresh_rate` / `user_refresh_rate` | 原来卸载后设置数据库仍钉在 144，XML 已还原但系统仍处于超频状态 |
| `uninstall.sh` | 恢复失败时保留备份，不再无条件 `rm -rf` | 原来 `cp` 失败也会删掉唯一的原厂备份 |
| `uninstall.sh` + `post-fs-data.sh` | 备份记录 `backup_sha256` 与原厂 `source_sha256` | ROM 升级后不再盲目恢复旧版本配置，备份被截断也能识别 |
| `service.sh` | 写入全局上限前先记录原值 | 卸载脚本据此还原；没有这份记录只能删键 |
| `post-fs-data.sh` | `patch_ceiling` 只改第一个 `<config>` 并核对节点数 | 原来是全局 `sed`，多节点配置会被一起放宽 |
| `post-fs-data.sh` | `rateId` 越界检查支持两位数 | 原来 `[5-9]` 单字符匹配漏掉 `10-…`、`15-…` |
| `post-fs-data.sh` | 开机日志采集默认关闭 | 采集内容是完整 logcat 与 dmesg，含包名与通知正文，需 `touch $STATE_DIR/debug-on` 才启用 |
| `post-fs-data.sh` | 采集目录权限 `0777 → 0700` | 同上，原来任何本地应用都能读 |
| `service.sh` / `post-fs-data.sh` | 日志轮转改原地截断 | 原来 `mv` 替换文件后，`exec >>` 持有的描述符仍指向旧 inode，轮转等于没做 |
| `service.sh` | watchdog 的 `dumpsys` 加 5 秒超时与连续失败退避 | 原来 `dumpsys` 卡住会让整个守护静默失效 |
| `service.sh` | watchdog 循环内自行轮转日志 | 原来只在入口轮转一次，单次开机就能超限 |
| `customize.sh` | 未验证内核改走音量键确认 | 版本白名单太窄，ColorOS 小版本更新换了内核号就装不上 |
| `action.sh` | 新增四层判定、亮度补偿诊断、`--json` 输出 | 排查时不用再手动读四个 sysfs；JSON 供 WebUI 使用 |

`action.sh` 的四层判定顺序是：配置上限 → 设置数据库 → 内核模式表 → 框架枚举。结论行直接指出
链路断在哪一层，例如「内核有 144，框架未枚举：多半是 HWC 未重载」。

## WebUI 重构

界面换成 MD3 + Monet 色盘，整套颜色由一个 `--seed-h: 216` 派生，液态玻璃 token 也从同一色相
生成，改一个数字全站换色。

```
:root { --seed-h: 216; }
--md-primary: hsl(var(--seed-h), 78%, 42%);
--glass-bg:   hsla(var(--seed-h), 30%, 99%, 0.55);
--glass-bg-nav: hsla(var(--seed-h), 30%, 99%, 0.62);
```

底部导航拆成三页：**应用**、**状态**、**关于**。胶囊玻璃条 + 滑动 pill 指示器，pill 用
`translateX(index * 100%)` 移动，曲线 `cubic-bezier(.22, 1.16, .36, 1)`。

- **应用页**：搜索、分段筛选、应用列表。列表从 12 张独立玻璃卡改成单层容器加分隔线，一屏可见从 6 项提升到 10 项。分隔线是 0.33px 细线、`onSurface 30%`、左端缩进 66px 不贯通。
- **状态页**：六格遥测（链路、模式、枚举钩子、修正次数、亮度请求、亮度目标），切页时通过 `action.sh --json` 拉取。
- **关于页**：模块信息、功能列表、仓库链接，版本号与设备名同样从 JSON 自动填。

指针跟手光用事件委托实现：指针落点写进 `--spot-x` / `--spot-y`，`radial-gradient` 画光斑，
参数取自 110px 半径、0.34 强度（预设是设备像素，换算到 CSS 像素后按行高收敛）。

外观支持三态：跟随系统 / 浅色 / 深色，选择存在 `localStorage` 的 `plf110-theme`。

## 资源

`banner.png` 从 398,688 字节的 JPEG 换成 90,094 字节的 WebP（1005×560）；`brand-icon.jpg`
从 1080×1080 缩到 256×256 并转 WebP，从 69,779 降到 9,352 字节。这两处合计让整包从 602 KB
降到 251 KB。

打包时对已压缩格式（WebP/JPEG）改用 STORE，不再白跑 deflate。

## 升级与验证

从 283 覆盖升级时状态目录里的旧文件不会重建：`refresh_config.state` 保持单行 `original=1`，
卸载走「无 sha 记录，接受旧状态」的兼容分支。想看完整三行需要卸载后重装。

第 1 条的还原能力取决于装之前 `peak_refresh_rate` 是否已被写成 144。如果 283 已经写入，
284 记录到的「原值」就是 144；这种情况需要先 `settings delete system peak_refresh_rate` 再装。

刷入后先跑 `sh /data/adb/modules/plf110_display_oc/action.sh`，确认四层判定和亮度补偿两段
都有输出，再切到状态页核对遥测数字与命令输出一致。
