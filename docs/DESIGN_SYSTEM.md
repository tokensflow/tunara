# Tunara 设计系统 · Glass II

## 1. 视觉主张

Tunara 是一块可操作的玻璃：外壳是导航玻璃，终端与正文是稳定的阅读玻璃，检查面板通过一条连续的玻璃接缝贴在终端旁，对话框、命令面板、菜单、提示与通知是独立的决策玻璃。光从左上方入射，用方向性发丝线和亮边表达厚度，而不是堆叠卡片或厚重阴影。它不把终端包装成聊天产品，也不使用壁纸、假数据或装饰性场景来模仿质感。

## 2. 材质

材质角色全部定义在 `src/styles/tokens.css` 的 `--glass-*` 组，结构映射在 `src/styles/glass.css`：

- **导航玻璃**（`.tunara-shell`、标题栏、侧栏）：`--glass-shell` 冷中性渐变 + `--glass-sheen` 右上角光斑。标题栏与侧栏本身透明，直接坐在外壳玻璃上。
- **阅读玻璃**（`.terminal-deck`）：终端、阅读器、源文件与 diff 共用一块 16px 圆角的面板，`--glass-reading` 实色画布，1px `--glass-hairline` 边界 + `--glass-edge-light` 顶部亮边 + `--glass-edge-shade` 底部暗边 + 克制的 `--glass-deck-shadow`。
- **检查面板接缝**（`.inspector-seam`）：`--glass-inspector` 半透明玻璃，左侧一条发丝线与 `--glass-edge-side` 侧亮边，和外壳连成一体，不做成独立卡片。
- **决策玻璃**（`.overlay-sheet`、`.overlay-palette`、`.ssh-connect-dialog`、`.toast-item`、`.ctx-menu`、`.ui-tooltip`）：`--glass-decision` + `--glass-decision-blur` 背景模糊，`--glass-hairline-strong` 亮边框；`--shadow-overlay/notif/menu` 内含顶部亮边。
- 文本永远不透明；任何半透明只作用于背景。

## 3. 色彩

- 默认强调色为 Glass teal `#3a756f`，不再提供用户可选的 accent 色板。
- `--c-accent` 只用于填充、描边、焦点环和图标；字号小于 18px 的强调色文字一律用 `--c-accent-text`（在 `--c-bg-*` 与 `--c-accent-bg-light` 上 ≥ 4.5:1），强调色填充上的文字用 `--c-on-accent`。
- 中性色是冷调光学中性（浅色：雾面白玻璃与深石墨墨色；深色：深海石板玻璃与雾白墨色），统一采用 OKLCH 表达。
- 默认终端调色板与阅读玻璃同源：画布与前景取 `--c-bg-white` 与主墨色的 sRGB 等效值，ANSI 槽位保持兼容，常规色对比度保持在 AA 附近。
- 绿色、黄色、红色只表示完成、等待、失败等语义状态。

## 4. 原生透明

- macOS 复用 `window-vibrancy`（`src-tauri/src/modules/window_effects.rs`）。新配置默认窗口不透明度 85% 并开启原生模糊；用户已保存的选择保持不变。
- 透明按“层”启用：`html[data-window-translucent]` 下 `--c-bg-*` 与外壳玻璃带 `--window-bg-opacity`；阅读层（终端画布、编辑器正文、检查面板）使用更密的 `--window-reading-opacity`，最低 82%，始终比外壳更不透明（`src/ui/lib/window-opacity.ts`）。
- 覆盖层把令牌钉回 `-solid` 值，决策玻璃在窗口透明时改用 `--glass-decision-solid`。
- 系统请求降低透明度、提高对比度或强制颜色时，整个窗口回到不透明：不写 `data-window-translucent`、关闭原生模糊，CSS 中的玻璃令牌同时回落为实色。

## 5. 字体

- 拉丁文字、数字、路径与代码使用 JetBrains Mono（打包 400/500/600/700 字重）。
- 界面字族以 system-ui 起始，按平台回退到 SF Pro Text、Segoe UI；中文依次回退 PingFang SC、Hiragino Sans GB、Microsoft YaHei 与 Noto Sans SC。
- 等宽字族在 JetBrains Mono 之后经 ui-monospace、SF Mono、Menlo、Cascadia Mono、Consolas 回退，中文以 PingFang SC 与 Noto Sans Mono CJK SC 兜底。
- 数据默认使用等宽数字，避免计数变化时水平跳动。

## 6. 圆角

三级层次：窗口 `--r-window` 28px → 面板 `--r-deck` 16px → 控件 `--r-btn` 10px。其余：输入 `--r-input` 10、卡片 `--r-card` 12、菜单 `--r-menu` 14、浮层 `--r-overlay` 22；只有状态与计数标签允许完整胶囊 `--r-pill`。

## 7. 控件

- **主要**：`--glass-primary` 凸起亮玻璃 + `--glass-primary-border` + 亮边与短投影，文字加粗。
- **次要**：`--glass-btn` 薄玻璃 + `--glass-btn-border`，悬停提亮到 `--glass-btn-hover`。
- **安静**（ghost）：无底无框，悬停才出现玻璃。
- **危险**：`--glass-danger-bg` 染色 + `--glass-danger-border`，文字 `--c-error`。
- 按下：`--glass-btn-press` 内阴影 + `--press-scale`；禁用：虚线边框、透明底、去掉亮边并降至 0.55 不透明度；加载：`aria-busy="true"` 保持尺寸并显示进行中光标；焦点：统一焦点环。
- 选中（侧栏会话、分段、面板图标）：`--glass-selected` 凸起玻璃，会话额外有强调色光轨。
- 图标统一使用 Phosphor（`@phosphor-icons/react`），不手绘图标。

## 8. 布局

- 标准布局为 272px 侧栏、弹性终端、320px 检查面板；阅读面板与窗口边缘留 10px 外壳边距。
- 检查面板一次只呈现一种主状态；文件预览占满右栏内容区并取代列表，关闭后无损返回原列表状态。
- 辅助面板是否停靠由终端可用宽度决定（单 pane 至少 480px，每个分栏列 280px）。空间不足时检查面板先让路，然后是侧栏。
- 窄窗中检查面板无法停靠时会自动收起；仍可手动作为覆盖层打开。（用户决定）
- 两个覆盖层互斥：窄窗下后打开的一侧会关闭另一侧。

## 9. 动效

- 入场动效使用开源 CSS 库 AnimXYZ（`@animxyz/core`，MIT，仅导入核心 CSS，不引入运行时）：组件声明 `xyz-in` 类与 `xyz` 工具属性（如 `fade`、`small`、`down`），`glass.css` 把 `--xyz-duration-default`、`--xyz-ease-default`、`--xyz-translate-default`、`--xyz-scale-default` 接到下列令牌。
- 交互反馈为 120ms 到 160ms：淡入、短位移与 0.98 入场缩放；禁止弹跳、弹性回弹、呼吸光和持续装饰动画。
- 只有连接、读取、执行等真实进行中状态可以使用低幅度加载动效。
- 所有 `transition` / `animation` 必须引用令牌；CSS 与 TSX 中不允许出现字面 `ms`/`s` 时长（由 `tests/design-tokens.test.mjs` 强制）。
  - 时长刻度：`--dur-instant` 60ms、`--dur-fast` 120ms（按压、菜单、提示）、`--dur-base` 160ms（覆盖层/面板入场）、`--dur-slow` 220ms（仅限抽屉等大位移）、`--dur-loading` 1200ms（唯一允许的 infinite）、`--delay-loading-fallback` 200ms、`--dur-toast`/`--dur-toast-long` 4000/12000ms。
  - 缓动只有两条：`--ease-out`（入场/位移）与 `--ease-in-out`（双向状态切换）。
  - 位移 `--motion-distance-sm/md/lg` 4/8/12px，入场缩放 `--motion-scale-in` 0.98，按压缩放 `--press-scale` 0.98 与 `--press-scale-icon` 0.96。
- Reduced motion 只有一条链路：`useTheme` 按系统 `prefers-reduced-motion` 写入 `html[data-reduce-motion]`，令牌在 `tokens.css` 中被清零，`.xyz-in` 在该属性下直接 `animation: none`。

## 9.1 尺寸与层级刻度

- 控件高度：`--h-btn-sm/md/lg` 24/30/34px，输入框 `--h-control` 32px（密集场景 `--h-control-sm` 28px）。
- 图标：`--icon-xs/sm/md` 10/12/14px；状态点 `--dot-sm/md` 6/8px。
- 层级只有一条刻度，backdrop 与同层 dialog 共用同一值、靠 DOM 顺序互相压制：
  `--z-raised` 10 → `--z-sticky` 30 → `--z-shell` 75 → `--z-overlay` 300 → `--z-palette` 400 → `--z-toast` 500 → `--z-menu` 600 → `--z-system` 1000。
- 组件不写数字 `zIndex`；组件内部的局部叠放（|z| < 10）由测试豁免，其余一律走令牌。

## 10. 可访问性

- 键盘焦点使用统一的强调色焦点环：`outline: var(--focus-ring-w) solid var(--focus-ring-color)` + `var(--focus-ring-offset)`；输入容器用 `:focus-within` + `--focus-ring-soft`。
- 颜色不作为唯一状态信号，状态必须同时提供文字、图标或形状。
- 降低透明度、提高对比度与强制颜色模式都有实色回落；提高对比度时发丝线加深为 `--c-control-border`，强制颜色时玻璃面使用 `CanvasText` 边框。
- 中英文文案都必须在紧凑布局中截断或换行，不能挤压主操作。

## 11. 禁止项

- 不把文字放在会随桌面变化而失去对比度的透明层上；阅读层必须保持对比度下限。
- 不在生产界面放壁纸、假终端输出、假文件或设计场景切换器。
- 不手写关键帧动画引擎或手绘图标；动效用 AnimXYZ 令牌化，图标用 Phosphor。
- 不使用多套并行 CSS 系统：令牌在 `tokens.css`，材质映射在 `glass.css`，统一交互状态在 `globals.css`。
- 不用通用聊天壳、Agent 平台或主机管理器的视觉范式覆盖真实终端。
