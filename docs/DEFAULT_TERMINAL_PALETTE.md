# 默认终端调色板（Clear 冷中性）

默认 Light/Dark 终端调色板定义在 `src/styles/terminalTheme.ts`，与
`src/styles/tokens.css` 的 Clear token 同源：画布背景取内容面
（`--c-workspace-canvas` 的回退值），前景取主文字色（`--c-text-primary`）的
sRGB 等效值，使 WebGL 渲染的终端画布与侧栏、标题栏之间没有冷暖或明度接缝。

已删除的命名主题不再提供官方调色板；旧配置回退到 System。
本文件只约束 `default` 终端主题。

## 浅色

画布 `#fbfcfd`，光标 `#1b2026`，选区 `#5b7fa644`
（运行时随强调色覆写）。

| 槽位 | 色值 | 对画布对比度 | 说明 |
| --- | --- | --- | --- |
| foreground | `#1b2026` | 16.0:1 | = `--c-text-primary`，主文字色 |
| black | `#2f353d` | 12.0:1 | 冷石墨黑，避免纯黑的生硬 |
| red | `#b3261e` | 6.4:1 |  |
| green | `#2e7d32` | 5.0:1 |  |
| yellow | `#8f6200` | 5.2:1 | 亮底上黄色必须偏棕才可读 |
| blue | `#1a5fb4` | 6.1:1 |  |
| magenta | `#8e3fa8` | 6.0:1 |  |
| cyan | `#006b75` | 6.1:1 | 加深，与 brightCyan 拉开 ≥ 1.5:1 |
| white | `#e6eaee` | 1.2:1 | 预留给深色底的 TUI 程序 |
| brightBlack | `#69717c` | 4.8:1 | 注释/弱化文本，保持 AA |
| brightRed | `#c5221f` | 5.6:1 |  |
| brightGreen | `#188038` | 4.9:1 |  |
| brightYellow | `#b06000` | 4.5:1 |  |
| brightBlue | `#1967d2` | 5.2:1 |  |
| brightMagenta | `#a142f4` | 4.4:1 |  |
| brightCyan | `#0f9aa6` | 3.3:1 | 明显更亮，青底亮青字（如 HerdR 选中行）可辨 |
| brightWhite | `#ffffff` | 1.0:1 | 预留给深色底的 TUI 程序 |

## 深色

画布 `#191e25`，光标 `#dfe3e8`，选区 `#8fa9cc66`
（运行时随强调色覆写）。

| 槽位 | 色值 | 对画布对比度 | 说明 |
| --- | --- | --- | --- |
| foreground | `#dfe3e8` | 13.0:1 | = 深色 `--c-text-primary` |
| black | `#3d4550` | 1.7:1 | 深底上的「黑」需要可辨认 |
| red | `#f47067` | 5.9:1 |  |
| green | `#8edb8c` | 10.1:1 |  |
| yellow | `#e3b341` | 8.6:1 |  |
| blue | `#6ea8fe` | 6.9:1 |  |
| magenta | `#d2a8ff` | 8.6:1 |  |
| cyan | `#56d4dd` | 9.5:1 |  |
| white | `#dde2e8` | 12.9:1 |  |
| brightBlack | `#8992a0` | 5.3:1 | 注释/弱化文本，保持 AA |
| brightRed | `#ff938a` | 7.8:1 |  |
| brightGreen | `#a9f0a4` | 12.5:1 |  |
| brightYellow | `#ffcf5c` | 11.4:1 |  |
| brightBlue | `#96c0ff` | 9.0:1 |  |
| brightMagenta | `#e2c5ff` | 10.9:1 |  |
| brightCyan | `#7ee7ef` | 11.6:1 |  |
| brightWhite | `#f8fafc` | 16.0:1 |  |

## 修改守则

- 画布与前景必须与 `tokens.css` 的 `--c-workspace-canvas` 回退值 / `--c-text-primary`
  保持同一份色值（OKLCH 的 sRGB 等效值）；改动 token 时同步更新本表与
  `terminalTheme.ts`，`tests/shell-tint-contrast.test.mjs` 的画布同步测试会
  拦住漂移。
- 常规 ANSI 色（red…cyan）对画布对比度不低于 4.4:1；brightBlack 不低于
  4.5:1；亮色组允许略低，但必须与对应常规色保持可区分。
- 浅色主题给 xterm 设 `minimumContrastRatio: 3`
  （`getTerminalMinimumContrastRatio`）：xterm 按单元格实际背景把前景提到
  至少 3:1，TUI 用「常规色底 + 亮色字」标记选中行时不会糊成一片。亮色组
  （brightRed…brightCyan）对画布保持 ≥ 3:1，否则会被自动压暗、失去与常规色
  的层次。深色主题为 1（关闭），以保留低对比的 black 槽位。
- 常规色与对应亮色不能几乎同色：cyan / brightCyan 之间对比度 ≥ 1.5:1，
  `tests/terminal-theme.test.mjs` 有断言。
- white / brightWhite 是 TUI 程序在反向底上使用的槽位，不以其在画布上的
  对比度评判。
- 选区色不需要手工维护：`getTerminalTheme` 在运行时按用户强调色以
  44/66 透明度重算；表中的静态值只在强调色缺失时使用。
- 设置页配色卡片的预览 fallback（`controls.tsx` 的
  `terminalThemePreviewColors`）使用同一份 sRGB 等效值，改动调色板时一并
  更新；`tests/ui/settings-color-scheme.test.tsx` 有对应断言。
