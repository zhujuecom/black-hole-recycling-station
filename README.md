# Gargantua 黑洞回收站挂件

把文件拖进黑洞 = 移入回收站。黑洞会实时扭曲它背后的真实桌面
（壁纸、图标、窗口、文字），产生引力透镜效果。

## 功能

- **拖放删除**：把文件/文件夹拖到黑洞上，松手即移入回收站（可从回收站恢复，不是永久删除），瞬间吸积盘爆亮一下（吞噬动画）
- **引力透镜**：实时捕获桌面画面，黑洞周围的图标、文字、壁纸被真实拉弯；越靠近事件视界扭曲越强
- **状态感知**：回收站有文件时吸积盘炽亮（进食中），清空后暗淡（空腹），每 20 秒自动同步
- **双击**：打开回收站窗口
- **右键**：清空回收站（有确认弹窗）
- **点击穿透**：光标不在黑洞上时挂件完全不挡鼠标，桌面正常用

## 安装运行（Windows 10 2004+ / Windows 11）

```powershell
# 1. 安装 Node.js（https://nodejs.org 下载 LTS 版）
# 2. 进入本目录
cd blackhole-widget

# 3. 安装 Electron（国内建议用镜像）
npm config set ELECTRON_MIRROR https://npmmirror.com/mirrors/electron/
npm install

# 4. 启动
npm start
```

首次启动如果系统弹出"屏幕录制/捕获"权限请求，请允许——引力透镜
需要读取桌面画面。若拒绝，挂件仍可用（拖放删除正常），只是黑洞
背景显示星空而非扭曲的桌面。

## 开机自启（可选）

```powershell
# 创建启动快捷方式
$ws = New-Object -ComObject WScript.Shell
$sc = $ws.CreateShortcut("$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\Gargantua.lnk")
$sc.TargetPath = "npm"
$sc.Arguments = "start"
$sc.WorkingDirectory = "<本目录的绝对路径>"
$sc.Save()
```

## 参数微调（main.js 顶部）

| 参数 | 默认 | 说明 |
|------|------|------|
| SIZE | 480 | 挂件大小(像素) |
| MARGIN | 60,100 | 距屏幕右下角距离 |
| HOTSPOT_RATIO | 0.36 | 鼠标热区半径比例 |

隐藏原生回收站图标：设置 → 个性化 → 主题 → 桌面图标设置 → 取消勾选"回收站"。

## 已知限制

- 挂件区域内的画面是"桌面的复制品+扭曲"，刷新率跟随捕获帧率(约30fps)
- 多显示器默认只在主屏；要换屏改 main.js 里 getPrimaryDisplay
- Win10 2004 以前的版本无法把挂件自身从捕获中排除，会看到递归画面
