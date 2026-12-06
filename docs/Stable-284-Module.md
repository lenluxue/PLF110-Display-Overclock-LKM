![PLF110 144Hz](https://raw.githubusercontent.com/lenluxue/PLF110-Display-Overclock-LKM/main/assets/IMG_20261003_094440.jpg)

> lenluxue

# Stable-284 模块流程

Stable-284 只动 `action.sh` 与 WebUI，KO、Zygisk 库、亮度 worker、策略读取器、`brightness.conf`、
`system.prop`，以及 `customize.sh` / `post-fs-data.sh` / `service.sh` / `uninstall.sh` 四个脚本
全部沿用 283。这一版的重点是 WebUI 重构，以及给排查加一个可读的入口。

## 脚本改动

| 位置 | 改动 | 说明 |
| --- | --- | --- |
| `action.sh` | 新增四层判定、亮度补偿诊断、`--json` 输出 | 排查时不用再手动读四个 sysfs；JSON 供 WebUI 使用 |

四个安装/启动/卸载脚本本版没有改动，保持 283 的行为。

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

可以直接从 283 覆盖升级，不需要清理状态目录。

`uninstall.sh` 保持 283 的行为，**卸载时不会还原 `peak_refresh_rate` / `user_refresh_rate`**。
要彻底退回原厂状态，卸载后手动执行：

```sh
settings delete system peak_refresh_rate
settings delete secure user_refresh_rate
```

否则 XML 虽然还原了，设置数据库里的 144 上限仍然留着。

刷入后先跑 `sh /data/adb/modules/plf110_display_oc/action.sh`，确认四层判定和亮度补偿两段
都有输出，再切到状态页核对遥测数字与命令输出一致。
