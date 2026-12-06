![PLF110 144Hz](https://raw.githubusercontent.com/lenluxue/PLF110-Display-Overclock-LKM/main/assets/IMG_20261003_094440.jpg)

> lenluxue

# Stable-284 内核与链路

本版**没有重新编译 KO**。`PLF110_Display_OC.ko` 与 Stable-283 逐字节一致，SHA-256 同为
`80c4b4b07b0e4bab…`。因此 144Hz 的时序、链路和面板适配行为与 283 完全相同，本页只做核对记录；
真正的改动在脚本与 WebUI，见 [Stable-284 模块流程](Stable-284-Module.md)。

| 项目 | 值 |
| --- | --- |
| KO SHA-256 | `80c4b4b07b0e4bab…`（与 283 相同） |
| 自定义链路 | 1399 Mbps |
| 像素时钟 | 464486 kHz |
| 水平时序 | 1080 / 1209 / 1213 / 1229 |
| 垂直时序 | 2392 / 2569 / 2571 / 2625 |
| 计算刷新率 | ≈143.976 Hz，系统取整 144 |
| 原厂档位顺序 | 60 / 90 / 120 / 30，自定义 144 追加为 KO 索引 4 |
| 面板档位复用 | `dyn_fps.vact_timing_fps=120`，亮度/DDIC/指纹沿用原厂 120 配置 |
| Zygisk 组件 | `zygisk/arm64-v8a.so` 与 283 一致，由 Zygisk Next 开机扫描加载 |

`modes=5` 与 `mtk_modes=5` 仍是安装成功的判据；安装后由 ColorOS 接管刷新率调度，模块只补
系统缺失的那一档。开机完成且动画停止后按 boot_id 重载一次 `vendor.hwcomposer-3-2`，这条流程未改动。

## 已知未解

144Hz 下的亮度偏移仍未解决。283 周期里已排除「亮度滑块被改写」：120↔144 切换时系统亮度恒为
423、背光节点恒为 368。剩余方向是面板在 144Hz 下的实际响应差异，需要在 KO 里改面板参数，
不属于本版范围。

Stable-284 也不能修复状态栏下拉后回落 120Hz —— 那是 ColorOS 给新窗口重新投票，属于策略层，
当前按维护者要求暂缓。
