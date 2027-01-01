# PLF110 WebUI 设计重构 · 五主题 + Scrub 底栏

> lenluxue

本文档记录 WebUI 的重构设计：五套可切换设计语言、长按拖拽切换页面的 scrub 底栏，
以及新增的亮度补偿可视化编辑页。界面仍是 KernelSU WebUI（`webui/` → 发行包 `webroot/`），
不引入框架、不新增依赖、不改 KO 与启动流程。

## 目录结构

```text
webui/
├── index.html          页面结构（四页 + 底栏 + 弹层）
├── style.css           兼容保留文件（不再参与加载；资源由 <link> 直连）
├── css/
│   ├── themes.css      10 套配色变量（5 主题 × 亮/暗）+ 壁纸氛围层 + 降级
│   ├── base.css        基础组件：顶栏、卡片、遥测网格、按钮、主题选择器
│   ├── apps.css        应用页：搜索、筛选分段控件、应用行、速率标签
│   ├── brightness.css  亮度页：增益滑杆、开关、曲线编辑器、保存行
│   ├── status.css      状态页：四层判定、verdict 横幅、遥测
│   ├── dock.css        底部 scrub 导航（含各主题形态覆盖）
│   └── overlay.css     底部弹层、确认框、toast、返回手势
├── app.js              应用页逻辑（保留既有接口与 id 契约）
├── policy.js           刷新率策略解析（保留）
├── filter-gesture.js   筛选控件长按拖动手势（保留）
├── spotlight.js        列表行指针光斑（保留）
├── overlay-navigation.js 弹层历史与边缘返回手势（保留）
├── scrub-dock.js       【新增】底栏长按擦选手势
├── tabs.js             【重写】四页调度 + 状态轮询 + 主题持久化
├── js/
│   └── brightness.js   【新增】亮度补偿编辑器与校验
└── api.sh              【扩展】追加 brightness-get / brightness-set / live
```

index.html 以 `<link>` 直连 css/ 下七个文件（无 `@import`、无 `?v=` 参数，
与同设备验证可用的 AppKeep WebUI 结构一致），加载顺序即依赖顺序。

## 五套设计语言

`tabs.js` 以 `html[data-theme-id]` 切换主题、`html[data-theme]` 控制深浅模式，
选择保存在 localStorage（`plf110-theme-id` / `plf110-theme`）。所有组件颜色、圆角、
阴影、字体与动效全部由 `themes.css` 的 CSS 变量提供，组件层不写死配色。

| 主题 | 关键词 | 圆角 | 字体 | 记忆点 |
| --- | --- | --- | --- | --- |
| MD4 表现力（默认） | expressive material / tonal surfaces / spring | 28px | Google Sans 系 | 立体色调容器、彩色投影、灵动几何 |
| 液态玻璃 | liquid glassmorphism / wallpaper-tinted | 26px | SF Pro 系 | 通透玻璃、壁纸氛围光斑、胶囊悬浮 |
| Material 3 | Material You / tonal neutral / low elevation | 20px | Roboto Flex | 中性克制、层级清楚、低阴影 |
| Miuix | HyperOS / large radius / high contrast | 30px | MiSans 系 | 大圆角、实心强调色、填充图标 |
| Soft UI | neumorphism / soft shadows / tactile press | 34px | ui-rounded | 新拟态双阴影、按压内凹触感 |

- 刷新率档位色（五主题通用）：60 绿 / 90 浅蓝 / 120 金 / 144 粉，自动档中性。
- 背景模糊降级：不支持 `backdrop-filter` 的宿主自动切换实色表面。
- `prefers-reduced-motion` 全局降级动画。

## Scrub 底栏

形态：悬浮胶囊 dock（`--nav-*` 变量由各主题定义）。交互：

1. **短按**：普通点击切页，胶囊弹簧滑动。
2. **长按 220ms**：dock 上浮放大（`is-lifted`），触觉反馈（`navigator.vibrate`，无则跳过）。
3. **拖动擦选**：激活图标 1.24×，其余压暗；胶囊与手指实时跟随（rAF 合并写入
   `--dock-x`）；底部进度轨（`--rail-progress`）显示擦选进度；图标+标签气泡浮在
   手指上方提示「松手切换」；跨页瞬间轻触觉。
4. **松手**：提交到最近的页签，胶囊弹簧回弹；手势结束 700ms 内吞掉合成 click 防误触。
5. 键盘：左右方向键 roving focus，Enter/Space 原生提交；无 PointerEvent 的宿主
   自动退化为纯点击切换。

## 亮度补偿页（新增）

可视化编辑 `brightness.conf`，校验规则与内核 `brightness_gain.h` / `brightness_config.h`
逐条一致（定点 ×10，拒绝多余精度、越界、乱序、尾随垃圾）：

- **增益**：70–100，步进 0.1，滑杆 + 三个预设；100% 关闭衰减。
- **内核同步**：开/关，映射 `sync=`。
- **曲线**：SVG 折线编辑器（2,low / pivot,mid / 3515,high 三点），拐点可横向拖动；
  低端额外压暗（`LOW_EXTRA_DBV`）与高端额外修正（0–5.0）开关。
- 保存走 `api.sh brightness-set`：先完整校验再原子写入，非法输入保留上一份有效
  配置；worker 每秒热读，约 1 秒生效，无需重启。

`brightness-get` 回报配置与内核/worker 状态；`live` 命令转发 `action.sh --json`
给状态页复用四层诊断。

## 状态页（扩展）

四层刷新率链路（配置上限 / 设置数据库 / 内核模式表 / 框架枚举）逐层着色判定 +
verdict 横幅；内核链路、亮度链路、设备信息三组遥测；进入状态页时每 5 秒轮询。

## 校验与测试

开发期以四个一致性测试收口（本仓库不提交测试工具，仅记录结论）：

1. C 参考校验器直接复用 `brightness_gain.h`/`brightness_config.h` 的解析函数，
   与 `api.sh` 的 shell 校验、`brightness.js` 的前端校验跑同一批 220 个模糊用例，
   三方结果一致。
2. jsdom 冒烟测试：mock `window.ksu` 桥接，依次执行全部脚本，验证四页切换、
   主题切换、亮度页编辑、状态填充无未捕获异常，且 CSS 变量引用全部有定义。
3. 静态契约检查：`app.js`/手势脚本依赖的 id 与类名在新结构中全部保留。
4. WCAG 对比度检查：五套主题 × 亮/暗的关键配对（正文、标签、按钮、导航、
   语义芯片）全部达标；「跟随系统」模式通过
   `@media (prefers-color-scheme: dark)` 媒体块与显式 `data-theme` 锁定双层生效，
   五主题的媒体深色块与 `[data-theme="dark"]` 深色块变量逐项同步（38 项 × 5）。

## 边界

- 界面是网页交互：系统手势是否交付网页取决于管理器；不支持背景模糊则降级为实色。
- 历史说明：ColorOS 17 应用页曾为只读；当前本地 298 测试版已开放应用覆盖配置编辑，需整机重启使框架重新读取。
- 字体、效果与流畅度依宿主 WebView 而异；界面兼容性不代表 KO 对其他机型/内核兼容。
