# 对比度双轨报告

> 生成物，勿手改。`node scripts/contrast_track_report.mjs` 重算并写回；`--check` 判过期。
> 数据源是 `apps/web/src/styles/tokens.css`（浏览器实际拿到的值，含 oklch 覆盖）。

**两条轨的分工**：WCAG 2.2 AA 是合规红线（4.5:1 正文 / 3:1 大字与非文本），不达标即失败；
APCA 是取色判据（正文 75 / 次级 60 / 大字与非文本 45），指出「合规但难读」的配对。
两者冲突时以 WCAG 为准，差异逐条登记。

## 结论

| 轨 | 判据 | 通过 | 失败 |
|---|---|---|---|
| WCAG 2.2 AA | AA 4.5:1 / 大字与非文本 3:1 | 138/138 | 0 |
| APCA | 正文 75 / 次级 60 / 大字与非文本 45 | 117/138 | 21 |

### 两轨冲突（合规但 APCA 未达设计线）

| 主题 | 前景 | 背景 | WCAG | APCA |
|---|---|---|---|---|
| light | `text-secondary` | `surface-pressed` | 6.36:1 | 72.8 |
| dark | `text-secondary` | `surface-raised` | 10.12:1 | -73.8 |
| dark | `text-secondary` | `surface-elevated` | 10.12:1 | -73.8 |
| dark | `text-secondary` | `surface-card` | 10.67:1 | -74.5 |
| dark | `text-secondary` | `surface-hover` | 9.48:1 | -73 |
| dark | `text-secondary` | `surface-pressed` | 8.52:1 | -71.4 |
| dark | `text-muted` | `surface` | 7.89:1 | -55.6 |
| dark | `text-muted` | `surface-sidebar` | 7.89:1 | -55.6 |
| dark | `text-muted` | `surface-raised` | 6.97:1 | -54.2 |
| dark | `text-muted` | `surface-elevated` | 6.97:1 | -54.2 |
| dark | `text-muted` | `surface-card` | 7.35:1 | -54.8 |
| dark | `text-muted` | `surface-hover` | 6.53:1 | -53.3 |
| dark | `text-muted` | `surface-pressed` | 5.87:1 | -51.7 |
| dark | `danger-text` | `surface` | 7.23:1 | -52.2 |
| dark | `danger-text` | `surface-card` | 6.74:1 | -51.4 |
| dark | `danger-text` | `surface-raised` | 6.39:1 | -50.8 |
| dark | `danger-text` | `surface-hover` | 5.99:1 | -49.9 |
| dark | `danger-text` | `surface-pressed` | 5.38:1 | -48.4 |
| dark | `danger-text` | `danger-soft` | 6.24:1 | -50.4 |
| dark | `tone-blue-text` | `tone-blue-soft` | 6.74:1 | -56.2 |
| dark | `tone-purple-text` | `tone-purple-soft` | 7.14:1 | -58.7 |

### 未达标明细

| 主题 | 前景 | 背景 | 用途 | WCAG | APCA |
|---|---|---|---|---|---|
| light | `text-secondary` | `surface-pressed` | 正文 | 6.36:1 | 72.8 ✗ |
| dark | `text-secondary` | `surface-raised` | 正文 | 10.12:1 | -73.8 ✗ |
| dark | `text-secondary` | `surface-elevated` | 正文 | 10.12:1 | -73.8 ✗ |
| dark | `text-secondary` | `surface-card` | 正文 | 10.67:1 | -74.5 ✗ |
| dark | `text-secondary` | `surface-hover` | 正文 | 9.48:1 | -73 ✗ |
| dark | `text-secondary` | `surface-pressed` | 正文 | 8.52:1 | -71.4 ✗ |
| dark | `text-muted` | `surface` | 辅助文字 | 7.89:1 | -55.6 ✗ |
| dark | `text-muted` | `surface-sidebar` | 辅助文字 | 7.89:1 | -55.6 ✗ |
| dark | `text-muted` | `surface-raised` | 辅助文字 | 6.97:1 | -54.2 ✗ |
| dark | `text-muted` | `surface-elevated` | 辅助文字 | 6.97:1 | -54.2 ✗ |
| dark | `text-muted` | `surface-card` | 辅助文字 | 7.35:1 | -54.8 ✗ |
| dark | `text-muted` | `surface-hover` | 辅助文字 | 6.53:1 | -53.3 ✗ |
| dark | `text-muted` | `surface-pressed` | 辅助文字 | 5.87:1 | -51.7 ✗ |
| dark | `danger-text` | `surface` | 状态文字 | 7.23:1 | -52.2 ✗ |
| dark | `danger-text` | `surface-card` | 状态文字 | 6.74:1 | -51.4 ✗ |
| dark | `danger-text` | `surface-raised` | 状态文字 | 6.39:1 | -50.8 ✗ |
| dark | `danger-text` | `surface-hover` | 状态文字 | 5.99:1 | -49.9 ✗ |
| dark | `danger-text` | `surface-pressed` | 状态文字 | 5.38:1 | -48.4 ✗ |
| dark | `danger-text` | `danger-soft` | 着色横幅 | 6.24:1 | -50.4 ✗ |
| dark | `tone-blue-text` | `tone-blue-soft` | 着色标签 | 6.74:1 | -56.2 ✗ |
| dark | `tone-purple-text` | `tone-purple-soft` | 着色标签 | 7.14:1 | -58.7 ✗ |

## 逐条明细

| 主题 | 前景 | 背景 | 用途 | WCAG | AA | APCA | APCA 线 |
|---|---|---|---|---|---|---|---|
| light | `text-primary` | `surface` | 正文 | 15.78:1 | ✓ | 102.7 | 75 |
| light | `text-primary` | `surface-sidebar` | 正文 | 15.78:1 | ✓ | 102.7 | 75 |
| light | `text-primary` | `surface-raised` | 正文 | 14.96:1 | ✓ | 99 | 75 |
| light | `text-primary` | `surface-elevated` | 正文 | 15.78:1 | ✓ | 102.7 | 75 |
| light | `text-primary` | `surface-card` | 正文 | 15.78:1 | ✓ | 102.7 | 75 |
| light | `text-primary` | `surface-hover` | 正文 | 14.11:1 | ✓ | 95.1 | 75 |
| light | `text-primary` | `surface-pressed` | 正文 | 12.66:1 | ✓ | 88.1 | 75 |
| light | `text-secondary` | `surface` | 正文 | 7.93:1 | ✓ | 87.5 | 75 |
| light | `text-secondary` | `surface-sidebar` | 正文 | 7.93:1 | ✓ | 87.5 | 75 |
| light | `text-secondary` | `surface-raised` | 正文 | 7.52:1 | ✓ | 83.8 | 75 |
| light | `text-secondary` | `surface-elevated` | 正文 | 7.93:1 | ✓ | 87.5 | 75 |
| light | `text-secondary` | `surface-card` | 正文 | 7.93:1 | ✓ | 87.5 | 75 |
| light | `text-secondary` | `surface-hover` | 正文 | 7.09:1 | ✓ | 79.9 | 75 |
| light | `text-secondary` | `surface-pressed` | 正文 | 6.36:1 | ✓ | 72.8 | 75 |
| light | `text-muted` | `surface` | 辅助文字 | 6.59:1 | ✓ | 82.6 | 60 |
| light | `text-muted` | `surface-sidebar` | 辅助文字 | 6.59:1 | ✓ | 82.6 | 60 |
| light | `text-muted` | `surface-raised` | 辅助文字 | 6.25:1 | ✓ | 78.9 | 60 |
| light | `text-muted` | `surface-elevated` | 辅助文字 | 6.59:1 | ✓ | 82.6 | 60 |
| light | `text-muted` | `surface-card` | 辅助文字 | 6.59:1 | ✓ | 82.6 | 60 |
| light | `text-muted` | `surface-hover` | 辅助文字 | 5.9:1 | ✓ | 75 | 60 |
| light | `text-muted` | `surface-pressed` | 辅助文字 | 5.29:1 | ✓ | 68 | 60 |
| light | `text-placeholder` | `surface` | 占位符 | 5.82:1 | ✓ | 79.1 | 45 |
| light | `text-placeholder` | `surface-sidebar` | 占位符 | 5.82:1 | ✓ | 79.1 | 45 |
| light | `text-placeholder` | `surface-raised` | 占位符 | 5.52:1 | ✓ | 75.4 | 45 |
| light | `text-placeholder` | `surface-elevated` | 占位符 | 5.82:1 | ✓ | 79.1 | 45 |
| light | `text-placeholder` | `surface-card` | 占位符 | 5.82:1 | ✓ | 79.1 | 45 |
| light | `text-placeholder` | `surface-hover` | 占位符 | 5.21:1 | ✓ | 71.5 | 45 |
| light | `text-placeholder` | `surface-pressed` | 占位符 | 4.67:1 | ✓ | 64.5 | 45 |
| light | `text-on-accent` | `accent-solid` | 主按钮标签 | 6.35:1 | ✓ | -86 | 60 |
| light | `text-on-accent` | `accent-solid-hover` | 主按钮标签（悬停） | 9.23:1 | ✓ | -94.9 | 60 |
| light | `text-on-accent` | `accent-solid-pressed` | 主按钮标签（按下） | 13.93:1 | ✓ | -103.2 | 60 |
| light | `text-on-accent` | `danger-solid` | 危险按钮标签 | 4.83:1 | ✓ | -77.2 | 60 |
| light | `text-on-accent` | `danger-solid-hover` | 危险按钮标签（悬停） | 6.57:1 | ✓ | -86 | 60 |
| light | `success-text` | `surface` | 状态文字 | 5.69:1 | ✓ | 77.9 | 60 |
| light | `success-text` | `surface-card` | 状态文字 | 5.69:1 | ✓ | 77.9 | 60 |
| light | `success-text` | `surface-raised` | 状态文字 | 5.4:1 | ✓ | 74.2 | 60 |
| light | `success-text` | `surface-hover` | 状态文字 | 5.09:1 | ✓ | 70.3 | 60 |
| light | `success-text` | `surface-pressed` | 状态文字 | 4.57:1 | ✓ | 63.3 | 60 |
| light | `danger-text` | `surface` | 状态文字 | 5.74:1 | ✓ | 76.7 | 60 |
| light | `danger-text` | `surface-card` | 状态文字 | 5.74:1 | ✓ | 76.7 | 60 |
| light | `danger-text` | `surface-raised` | 状态文字 | 5.44:1 | ✓ | 73 | 60 |
| light | `danger-text` | `surface-hover` | 状态文字 | 5.13:1 | ✓ | 69.1 | 60 |
| light | `danger-text` | `surface-pressed` | 状态文字 | 4.6:1 | ✓ | 62 | 60 |
| light | `warning-text` | `surface` | 状态文字 | 7.09:1 | ✓ | 83.9 | 60 |
| light | `warning-text` | `surface-card` | 状态文字 | 7.09:1 | ✓ | 83.9 | 60 |
| light | `warning-text` | `surface-raised` | 状态文字 | 6.72:1 | ✓ | 80.2 | 60 |
| light | `warning-text` | `surface-hover` | 状态文字 | 6.34:1 | ✓ | 76.3 | 60 |
| light | `warning-text` | `surface-pressed` | 状态文字 | 5.69:1 | ✓ | 69.3 | 60 |
| light | `success-text` | `success-soft` | 着色横幅 | 5.18:1 | ✓ | 71.4 | 60 |
| light | `danger-text` | `danger-soft` | 着色横幅 | 5.28:1 | ✓ | 70.9 | 60 |
| light | `warning-text` | `warning-soft` | 着色横幅 | 6.85:1 | ✓ | 81.5 | 60 |
| light | `tone-blue-text` | `tone-blue-soft` | 着色标签 | 4.56:1 | ✓ | 66.3 | 60 |
| light | `tone-green-text` | `tone-green-soft` | 着色标签 | 5.18:1 | ✓ | 71.4 | 60 |
| light | `tone-amber-text` | `tone-amber-soft` | 着色标签 | 4.58:1 | ✓ | 67.7 | 60 |
| light | `tone-purple-text` | `tone-purple-soft` | 着色标签 | 5.74:1 | ✓ | 72.5 | 60 |
| light | `icon-default` | `surface` | 图标 | 7.93:1 | ✓ | 87.5 | 45 |
| light | `icon-muted` | `surface` | 次级图标 | 6.59:1 | ✓ | 82.6 | 45 |
| light | `icon-default` | `surface-sidebar` | 图标 | 7.93:1 | ✓ | 87.5 | 45 |
| light | `icon-muted` | `surface-sidebar` | 次级图标 | 6.59:1 | ✓ | 82.6 | 45 |
| light | `icon-default` | `surface-raised` | 图标 | 7.52:1 | ✓ | 83.8 | 45 |
| light | `icon-muted` | `surface-raised` | 次级图标 | 6.25:1 | ✓ | 78.9 | 45 |
| light | `icon-default` | `surface-elevated` | 图标 | 7.93:1 | ✓ | 87.5 | 45 |
| light | `icon-muted` | `surface-elevated` | 次级图标 | 6.59:1 | ✓ | 82.6 | 45 |
| light | `icon-default` | `surface-card` | 图标 | 7.93:1 | ✓ | 87.5 | 45 |
| light | `icon-muted` | `surface-card` | 次级图标 | 6.59:1 | ✓ | 82.6 | 45 |
| light | `icon-default` | `surface-hover` | 图标 | 7.09:1 | ✓ | 79.9 | 45 |
| light | `icon-muted` | `surface-hover` | 次级图标 | 5.9:1 | ✓ | 75 | 45 |
| light | `icon-default` | `surface-pressed` | 图标 | 6.36:1 | ✓ | 72.8 | 45 |
| light | `icon-muted` | `surface-pressed` | 次级图标 | 5.29:1 | ✓ | 68 | 45 |
| dark | `text-primary` | `surface` | 正文 | 16.75:1 | ✓ | -100.5 | 75 |
| dark | `text-primary` | `surface-sidebar` | 正文 | 16.75:1 | ✓ | -100.5 | 75 |
| dark | `text-primary` | `surface-raised` | 正文 | 14.81:1 | ✓ | -99.1 | 75 |
| dark | `text-primary` | `surface-elevated` | 正文 | 14.81:1 | ✓ | -99.1 | 75 |
| dark | `text-primary` | `surface-card` | 正文 | 15.62:1 | ✓ | -99.7 | 75 |
| dark | `text-primary` | `surface-hover` | 正文 | 13.87:1 | ✓ | -98.2 | 75 |
| dark | `text-primary` | `surface-pressed` | 正文 | 12.47:1 | ✓ | -96.6 | 75 |
| dark | `text-secondary` | `surface` | 正文 | 11.45:1 | ✓ | -75.3 | 75 |
| dark | `text-secondary` | `surface-sidebar` | 正文 | 11.45:1 | ✓ | -75.3 | 75 |
| dark | `text-secondary` | `surface-raised` | 正文 | 10.12:1 | ✓ | -73.8 | 75 |
| dark | `text-secondary` | `surface-elevated` | 正文 | 10.12:1 | ✓ | -73.8 | 75 |
| dark | `text-secondary` | `surface-card` | 正文 | 10.67:1 | ✓ | -74.5 | 75 |
| dark | `text-secondary` | `surface-hover` | 正文 | 9.48:1 | ✓ | -73 | 75 |
| dark | `text-secondary` | `surface-pressed` | 正文 | 8.52:1 | ✓ | -71.4 | 75 |
| dark | `text-muted` | `surface` | 辅助文字 | 7.89:1 | ✓ | -55.6 | 60 |
| dark | `text-muted` | `surface-sidebar` | 辅助文字 | 7.89:1 | ✓ | -55.6 | 60 |
| dark | `text-muted` | `surface-raised` | 辅助文字 | 6.97:1 | ✓ | -54.2 | 60 |
| dark | `text-muted` | `surface-elevated` | 辅助文字 | 6.97:1 | ✓ | -54.2 | 60 |
| dark | `text-muted` | `surface-card` | 辅助文字 | 7.35:1 | ✓ | -54.8 | 60 |
| dark | `text-muted` | `surface-hover` | 辅助文字 | 6.53:1 | ✓ | -53.3 | 60 |
| dark | `text-muted` | `surface-pressed` | 辅助文字 | 5.87:1 | ✓ | -51.7 | 60 |
| dark | `text-placeholder` | `surface` | 占位符 | 6.93:1 | ✓ | -49.7 | 45 |
| dark | `text-placeholder` | `surface-sidebar` | 占位符 | 6.93:1 | ✓ | -49.7 | 45 |
| dark | `text-placeholder` | `surface-raised` | 占位符 | 6.13:1 | ✓ | -48.3 | 45 |
| dark | `text-placeholder` | `surface-elevated` | 占位符 | 6.13:1 | ✓ | -48.3 | 45 |
| dark | `text-placeholder` | `surface-card` | 占位符 | 6.46:1 | ✓ | -49 | 45 |
| dark | `text-placeholder` | `surface-hover` | 占位符 | 5.74:1 | ✓ | -47.5 | 45 |
| dark | `text-placeholder` | `surface-pressed` | 占位符 | 5.16:1 | ✓ | -45.9 | 45 |
| dark | `text-on-accent` | `accent-solid` | 主按钮标签 | 6.35:1 | ✓ | -86 | 60 |
| dark | `text-on-accent` | `accent-solid-hover` | 主按钮标签（悬停） | 7.6:1 | ✓ | -90.5 | 60 |
| dark | `text-on-accent` | `accent-solid-pressed` | 主按钮标签（按下） | 11.46:1 | ✓ | -99.5 | 60 |
| dark | `text-on-accent` | `danger-solid` | 危险按钮标签 | 4.83:1 | ✓ | -77.2 | 60 |
| dark | `text-on-accent` | `danger-solid-hover` | 危险按钮标签（悬停） | 6.57:1 | ✓ | -86 | 60 |
| dark | `success-text` | `surface` | 状态文字 | 12.32:1 | ✓ | -80 | 60 |
| dark | `success-text` | `surface-card` | 状态文字 | 11.49:1 | ✓ | -79.2 | 60 |
| dark | `success-text` | `surface-raised` | 状态文字 | 10.9:1 | ✓ | -78.5 | 60 |
| dark | `success-text` | `surface-hover` | 状态文字 | 10.21:1 | ✓ | -77.7 | 60 |
| dark | `success-text` | `surface-pressed` | 状态文字 | 9.17:1 | ✓ | -76.1 | 60 |
| dark | `danger-text` | `surface` | 状态文字 | 7.23:1 | ✓ | -52.2 | 60 |
| dark | `danger-text` | `surface-card` | 状态文字 | 6.74:1 | ✓ | -51.4 | 60 |
| dark | `danger-text` | `surface-raised` | 状态文字 | 6.39:1 | ✓ | -50.8 | 60 |
| dark | `danger-text` | `surface-hover` | 状态文字 | 5.99:1 | ✓ | -49.9 | 60 |
| dark | `danger-text` | `surface-pressed` | 状态文字 | 5.38:1 | ✓ | -48.4 | 60 |
| dark | `warning-text` | `surface` | 状态文字 | 10.94:1 | ✓ | -72.9 | 60 |
| dark | `warning-text` | `surface-card` | 状态文字 | 10.2:1 | ✓ | -72.1 | 60 |
| dark | `warning-text` | `surface-raised` | 状态文字 | 9.67:1 | ✓ | -71.5 | 60 |
| dark | `warning-text` | `surface-hover` | 状态文字 | 9.06:1 | ✓ | -70.6 | 60 |
| dark | `warning-text` | `surface-pressed` | 状态文字 | 8.14:1 | ✓ | -69.1 | 60 |
| dark | `success-text` | `success-soft` | 着色横幅 | 9.51:1 | ✓ | -76.6 | 60 |
| dark | `danger-text` | `danger-soft` | 着色横幅 | 6.24:1 | ✓ | -50.4 | 60 |
| dark | `warning-text` | `warning-soft` | 着色横幅 | 8.61:1 | ✓ | -69.9 | 60 |
| dark | `tone-blue-text` | `tone-blue-soft` | 着色标签 | 6.74:1 | ✓ | -56.2 | 60 |
| dark | `tone-green-text` | `tone-green-soft` | 着色标签 | 9.09:1 | ✓ | -75.9 | 60 |
| dark | `tone-amber-text` | `tone-amber-soft` | 着色标签 | 8.25:1 | ✓ | -69.2 | 60 |
| dark | `tone-purple-text` | `tone-purple-soft` | 着色标签 | 7.14:1 | ✓ | -58.7 | 60 |
| dark | `icon-default` | `surface` | 图标 | 11.45:1 | ✓ | -75.3 | 45 |
| dark | `icon-muted` | `surface` | 次级图标 | 7.89:1 | ✓ | -55.6 | 45 |
| dark | `icon-default` | `surface-sidebar` | 图标 | 11.45:1 | ✓ | -75.3 | 45 |
| dark | `icon-muted` | `surface-sidebar` | 次级图标 | 7.89:1 | ✓ | -55.6 | 45 |
| dark | `icon-default` | `surface-raised` | 图标 | 10.12:1 | ✓ | -73.8 | 45 |
| dark | `icon-muted` | `surface-raised` | 次级图标 | 6.97:1 | ✓ | -54.2 | 45 |
| dark | `icon-default` | `surface-elevated` | 图标 | 10.12:1 | ✓ | -73.8 | 45 |
| dark | `icon-muted` | `surface-elevated` | 次级图标 | 6.97:1 | ✓ | -54.2 | 45 |
| dark | `icon-default` | `surface-card` | 图标 | 10.67:1 | ✓ | -74.5 | 45 |
| dark | `icon-muted` | `surface-card` | 次级图标 | 7.35:1 | ✓ | -54.8 | 45 |
| dark | `icon-default` | `surface-hover` | 图标 | 9.48:1 | ✓ | -73 | 45 |
| dark | `icon-muted` | `surface-hover` | 次级图标 | 6.53:1 | ✓ | -53.3 | 45 |
| dark | `icon-default` | `surface-pressed` | 图标 | 8.52:1 | ✓ | -71.4 | 45 |
| dark | `icon-muted` | `surface-pressed` | 次级图标 | 5.87:1 | ✓ | -51.7 | 45 |

