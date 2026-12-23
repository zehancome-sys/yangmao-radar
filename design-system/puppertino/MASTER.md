# Puppertino 组件接入规范

全站采用官方 `@codedgar/puppertino@2.0.0` 的实际组件。源文件保存在 `dist/vendor/puppertino/2.0.0/`，保留 MIT 许可证、官方说明和 npm 完整性记录。原始 CSS 不作修改。

## 样式层级

- `legacy-layout.css`：将历史样式置于 `legacy` 层，仅保留既有布局和事件选择器兼容。
- `puppertino-components.css`：将本地官方 CSS 载入 `puppertino` 层。
- `puppertino-app.css`：应用布局、中文系统字体、可读性及手机触控适配。
- 旧 `theme.css`、`workbench.css`、`profile-apple.css` 不载入。

## 实际组件

侧栏使用 `p-sidebar`、`p-sidebar-row`、`p-selected`；画像切换使用 `p-segmented` / `p-segment` 和原生 radio。按钮使用 `p-button` 及对应变体。表单使用 `p-field`、`p-select`、`p-checkbox`、`p-form-group` / `p-form-row`。来源启停使用 `p-switch`，提交后生效的选项保留 checkbox 语义。列表和表格使用 `p-list` / `p-list-row`、`p-table`，详情使用 `p-modal p-dialog active`。

`puppertino-ui.mjs` 为既有模板及异步片段提供幂等适配；只移动原 input/select 节点，不克隆、不改 name/id/value，不替换业务事件。切换控件使用原生方向键操作；弹窗沿用应用的焦点管理和 Esc 关闭。

## 布局与适配

桌面用克制的中性侧栏、分组设置行和紧凑控件。手机恢复至少 44px 的触控区域、16px 输入字号，来源表格改为纵向布局。所有路由保持同一套组件。颜色通过语义变量设置，蓝色主按钮使用较深的强调色以保证白色小字对比度。

不使用运行时 CDN、外部字体和模型调用来提供界面样式；单文件预览内嵌同版本 CSS 与组件适配代码。画像、来源、条目、密钥均保留原有存储机制。
