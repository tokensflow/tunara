# Tunara 设计系统

## 1. 视觉主张

Tunara 采用 Clear 视觉：冷中性、连续、安静的玻璃质感开发工具。侧栏负责定位，真实终端负责执行，检查面板负责只读上下文；外壳共用连续轨道，终端用单层 1px 圆角细框和明度微差区分，不把终端包装成聊天产品。

## 2. 色彩

- 默认强调色为 Clear 石板蓝 `#4976b0`，定义在 `src/styles/tokens.css`，不再提供用户可选的 accent 色板。
- `--c-accent` 只用于填充、描边、焦点环和图标；字号小于 18px 的强调色文字（链接、选中 pill、开关、搜索高亮）一律用 `--c-accent-text`，它在 `--c-bg-*` 与 `--c-accent-bg-light` 上保持 ≥ 4.5:1。强调色填充上的文字用 `--c-on-accent`。
- 中性色使用冷中性（OKLCH 色相约 250–255、低彩度）的白面与石墨文字，默认使用冷瓷（Porcelain）；设置提供 Warm Paper 暖纸、Obsidian 曜石与 Nord 暮蓝预设，外壳与终端同步。
- 侧栏、标题栏和检查面板是同一条半透明感的冷灰轨道（`--c-workspace-rail` / `--c-workspace-tools`），终端与内容区是最亮的内容面；层级依靠拉开的明度与 1px `--c-border-1` 分隔线，主工作区辅以克制的双层低阴影。
- 默认终端调色板与外壳同源：画布背景与前景直接取内容面与主文字色的 sRGB 等效值，避免终端与外壳之间出现冷暖接缝；ANSI 常规色对比度保持在 AA 附近。
- 选中态（会话卡片、文件行）是抬亮的白面 `--c-workspace-selection` 加低阴影与 1px 顶部内高光；当前会话卡片左侧另有 2.5px 圆角强调色指示条，不用强调色铺底；检查面板标签用贴底 2px 强调色下划线与通栏底线，不用胶囊底。会话图标使用 28×28 微底色容器，状态点在外角配背景色 cutout 描边；agent 品牌色保留。
- 主按钮是深石墨实色（`--c-btn-primary-bg` 与强调色混合），次级控件是浅透明底加细边。
- 绿色、黄色、红色只表示完成、等待、失败等语义状态。
- 半透明按“层”而不是按“组件白名单”启用：开启窗口透明度时（macOS，`html[data-window-translucent]`），`--c-bg-*` 面底令牌整体带 `--window-bg-opacity` alpha，外壳与面板（标题栏、侧栏、检查面板、SSH 主机面板、文件预览）因此统一半透明；覆盖层（`.overlay-sheet`、`.overlay-palette`、`.settings-dialog`、`.toast-item`、`[role="menu"]`、`[role="listbox"]`）把令牌重新钉回 `-solid` 值保持不透明；文本、终端画布与文件正文中保留透明洞。新增界面只需使用 `--c-bg-*` 令牌即自动符合规则，不要再为某个类名单独写 color-mix。Diff 增删行底色用 `color-mix` 从 `--c-success`/`--c-error` 派生为透明染色，随面板一起叠色。
- 低透明度下边框（`--c-border-*`）同样按窗口透明度带 alpha，覆盖层钉回 `-solid`；输入框与选中态（`--c-workspace-field` / `--c-workspace-selection`）不再是实色块：浅色主题是随透明度加深的白色薄层，深色主题是浅色薄纱（与 macOS 深色毛玻璃一致），深色下次级文字 `--c-text-3`~`--c-text-6` 同时提亮，避免亮壁纸透出时丢失对比。状态栏与终端画布共用 `--terminal-canvas-rgb` 染色，不再是透明洞。macOS 窗口外观（毛玻璃材质与红绿灯）跟随应用主题而不是系统外观。

- 四套预设（冷瓷 / 暖纸 / 曜石 / 暮蓝）同时驱动外壳轨道、面板底色、边框与强调色温（`PRESET_ACCENTS`，`src/styles/terminalTheme.ts`），终端选区也跟随预设强调色。
- 终端浅/深色协商：xterm 回应 OSC 10/11；`terminal-color-scheme.ts` 回应 `CSI ?996n`、DECRQM 2031，并在模式 2031 开启时于明暗切换后推送 `CSI ?997;1n/2n`；本地 PTY 以 `COLORFGBG` 预告明暗。
- 浅色主题开启透明度时默认联动原生磨砂（避免透出背后窗口发灰）；设置「外观」页直接提供「纯净实色 / 轻盈毛玻璃」窗口材质切换。

## 3. 字体

- 拉丁文字、数字、路径与代码使用 JetBrains Mono（打包 400/500/600/700 字重，中间字重不依赖合成加粗）。
- 界面字族以 system-ui 起始，按平台回退到 SF Pro Text、Segoe UI；中文依次回退 PingFang SC、Hiragino Sans GB、Microsoft YaHei 与 Noto Sans SC。
- 等宽字族在 JetBrains Mono 之后经 ui-monospace、SF Mono、Menlo、Cascadia Mono、Consolas 回退，中文以 PingFang SC 与 Noto Sans Mono CJK SC 兜底，保持列对齐。
- 数据默认使用等宽数字，避免状态计数变化时产生水平跳动。

## 4. 圆角

- 4 级同心圆角：`--r-sm` 4px（微标、kbd）、`--r-md` 7px（按钮、输入框、列表行）、`--r-lg` 11px（卡片、终端画布、检查面板浮岛）、`--r-xl` 16px（弹窗）。
- 浮层 16px。
- 只有状态与计数标签允许使用完整胶囊形状。

## 5. 布局

- 标准布局为 272px 侧栏、弹性终端、320px 检查面板。
- 标题栏 44px；侧栏会话标题为 44px（`+`/`⌄` 合并为一体化 Split Button），检查面板标签栏为 42px。标题栏中间为命令胶囊，右侧常驻检查面板开关与设置；侧栏打开时不重复显示新建入口。会话优先排列，SSH 主机入口固定在侧栏底部。
- 远程主机融合为面包屑根节点，操作与路径共用一栏；文件搜索默认收起为路径栏的放大镜按钮；编辑路径、刷新与逐行操作仅在悬停或键盘焦点时显现，但始终保留占位；检查面板头部按钮静息时仍可见。各级面包屑保留完整点击目标；文件面板不超过 316px 时，路径独占一行，避免工具按钮遮住父目录。
- 检查面板一次只呈现一种主状态；文件预览占满右栏内容区并取代列表，关闭后无损返回原列表状态。
- 辅助面板是否停靠由终端可用宽度决定（单 pane 至少 480px，每个分栏列 280px），而不是固定的 720/900px 断点。空间不足时检查面板先让路，然后是侧栏。
- 窄窗中检查面板无法停靠时会自动收起；仍可手动作为覆盖层打开，并在窗口足够宽时恢复。（用户决定）
- 两个覆盖层互斥：窄窗下后打开的一侧会关闭另一侧，避免同时盖住终端。
- 终端按目录分组，活动终端使用抬亮的白面卡片与低阴影。

## 6. 深度

- 主界面使用连续轨道、终端的单层 1px 细框和低扩散冷色阴影；不在终端外框两侧重复画分隔线。
- 检查面板标题栏、内容区与预览正文保持可区分的明度，预览正文回到最亮的内容面。
- 阴影只服务于主工作区、活动卡片、菜单、通知和覆盖层。
- 普通分区不叠卡片，不使用装饰性渐变。

## 7. 动效

- 交互反馈为 120ms 到 160ms，使用快速淡入、位移和约 0.96 的按压缩放。
- 需要在 JS 中驱动的过渡（如检查面板标签下划线在标签间滑动）使用开源 Motion 的 `motion/mini` `animate`，时长读取 `--dur-*` 令牌，因此 reduced motion 下自动为 0。
- 禁止弹跳、弹性回弹、呼吸光和持续装饰动画。
- 只有连接、读取、执行等真实进行中状态可以使用低幅度加载动效。
- 所有 `transition` / `animation` 必须引用令牌；CSS 与 TSX 中不允许出现字面 `ms`/`s` 时长（由 `tests/design-tokens.test.mjs` 强制）。
  - 时长刻度：`--dur-instant` 60ms（颜色/透明微变）、`--dur-fast` 120ms（按压、菜单入场）、`--dur-base` 160ms（覆盖层/面板入场）、`--dur-slow` 220ms（仅限抽屉等大位移）、`--dur-loading` 1200ms（唯一允许的 infinite）、`--delay-loading-fallback` 200ms、`--dur-toast`/`--dur-toast-long` 4000/12000ms。
  - 缓动只有两条：`--ease-out`（入场/位移）与 `--ease-in-out`（双向状态切换）；禁止 back / elastic / bounce。
  - 位移 `--motion-distance-sm/md/lg` 4/8/12px，入场缩放 `--motion-scale-in` 0.98，按压缩放 `--press-scale` 0.98 与 `--press-scale-icon` 0.96。
- Reduced motion 只有一条链路：`useTheme` 按系统 `prefers-reduced-motion` 写入 `html[data-reduce-motion]`，令牌在 `tokens.css` 中被清零；不经令牌的动画在 `globals.css` 中显式 `animation: none`。

## 7.1 尺寸与层级刻度

- 控件高度：`--h-btn-sm/md/lg` 24/30/34px，输入框 `--h-control` 32px（密集场景 `--h-control-sm` 28px）。
- 图标：`--icon-xs/sm/md` 10/12/14px；状态点 `--dot-sm/md` 6/8px。
- 圆角：按钮 `--r-btn` 6、输入 `--r-input` 6、菜单 `--r-menu` 6、卡片 `--r-card` 10、浮层 `--r-overlay` 16、徽标 `--r-badge(-sm)`、胶囊 `--r-pill`。
- 层级只有一条刻度，backdrop 与同层 dialog 共用同一值、靠 DOM 顺序互相压制：
  `--z-raised` 10（split/resize handle）→ `--z-sticky` 30（终端搜索条）→ `--z-shell` 75（侧栏/面板覆盖）→ `--z-overlay` 300（Modal、SSH 提示、Suspense 兜底）→ `--z-palette` 400（命令面板、全局搜索）→ `--z-toast` 500 → `--z-menu` 600 → `--z-system` 1000（窗口边缘 resize、全屏预览）。
- 组件不写数字 `zIndex`；组件内部的局部叠放（|z| < 10）由测试豁免，其余一律走令牌。

## 8. 可访问性

- 键盘焦点使用统一的强调色焦点环：`outline: var(--focus-ring-w) solid var(--focus-ring-color)` + `var(--focus-ring-offset)` 偏移；输入容器用 `:focus-within` + `--focus-ring-soft` 软环。
- 颜色不作为唯一状态信号，状态必须同时提供文字、图标或形状。
- 支持浅色、深色和跟随系统；关闭窗口透明度时所有主题回到实色层级，开启时文字与覆盖层仍保持不透明。
- 中英文文案都必须在紧凑布局中截断或换行，不能挤压主操作。

## 9. 禁止项

- 玻璃感只来自系统窗口透明度与冷中性令牌：不为单个面板或终端添加 `backdrop-filter`，不在应用内放壁纸，不使用暖纸色、粗双高光、斜向光带或厚重胶囊。
- 不使用多套并行 CSS 系统。静态组件几何放在 `src/styles/components.css`（按源文件分段），只有随 props/state 变化的值留在 React 内联样式；设计令牌和统一交互状态放在 `tokens.css` / `globals.css`。
- 不用通用聊天壳、Agent 平台或主机管理器的视觉范式覆盖真实终端。
- 不为次要信息新增重复计数、冗余工具条或持续占位的状态卡片。
