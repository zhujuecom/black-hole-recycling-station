# AGENTS.md

## 必须遵守的规矩

### 1. 直接推送到 main（个人项目）
- 本项目为单人维护，改动确认后可直接提交并推送到 main。
- 推送前先 `git pull` 同步远程，避免覆盖别人的提交（如有协作者再改回分支 + PR 流程）。

### 2. 不许上传密钥、密码和本地凭据
- 不要把 key、密码、token、`.env`、私钥、云服务凭据等任何敏感文件提交到仓库。
- 遵守 `.gitignore` 的规则；如果新增了敏感文件类型，先补 `.gitignore`。
- 提交前检查 `git status` 和 `git diff`，确认没有意外带入密钥或本地文件。

### 3. 改完必须验证
- 合并前至少本地运行一次 `npm start`，确认 Electron 挂件能正常启动、无报错。
- 涉及拖放删除、引力透镜、外观设置等改动时，手动验证对应功能正常。
- 本项目不是网站，没有 `scripts/check_site.py` 或网页检查工作流；若后续接入自动检查，以工作流为准。

## 本机环境备注
- 项目已通过 Git 关联远程仓库 `origin`（https://github.com/zhujuecom/black-hole-recycling-station.git），本地改动确认后直接提交并 `git push` 到 main。
- 推送凭据由 Git Credential Manager 通过浏览器 OAuth 授权并记住，无需手动配置令牌或上传脚本。
