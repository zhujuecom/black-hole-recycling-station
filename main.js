const { app, BrowserWindow, ipcMain, screen, shell, desktopCapturer, dialog, globalShortcut, Tray, Menu, nativeImage, powerMonitor } = require('electron');
const WIDGET_VERSION = 'v84';
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// ====== 单实例锁：双击桌面图标只聚焦已有黑洞，不再开第二个 ======
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) app.quit();
app.on('second-instance', () => {
  bringToFront();   // 双击桌面图标：聚焦已有黑洞（带重试，确保从隐藏态拉出）
});

// ====== 快速唤醒：避免每次点桌面图标都完整启动一个 Electron 进程 ======
// 启动器(vbs)先读 running.pid，用 tasklist 校验进程是否还活着：
//   存活   → 只写 .wake 标记并立刻退出（省掉 1~3 秒的 Electron 冷启动）
//   不存活 → 正常 npm start
// 本进程轮询 .wake，检测到就把窗口显示出来。
const RUN_DIR = __dirname;
const pidFile = () => path.join(RUN_DIR, 'running.pid');
const wakeFile = () => path.join(RUN_DIR, '.wake');
function writePidFile() {
  try { fs.writeFileSync(pidFile(), String(process.pid)); } catch (e) {}
}
function removePidFile() {
  try { fs.unlinkSync(pidFile()); } catch (e) {}
}
function startWakeWatcher() {
  setInterval(() => {
    try {
      if (fs.existsSync(wakeFile())) {
        fs.unlinkSync(wakeFile());
        bringToFront();   // 启动器探测到已在运行 → 把黑洞拉回前台
      }
    } catch (e) {}
  }, 250);
}

// ====== 可调参数 ======
let SIZE = 400;                            // 挂件基准边长=黑洞本体区域（F4 缩小 / F5 放大）
const SIZE_MIN = 160, SIZE_MAX = 1200, SIZE_STEP = 40;
let lensRange = 1;                         // 透镜范围倍率：>1时窗口画布放大，黑洞本体不变
const winSize = () => Math.round(SIZE * Math.max(lensRange, 1));
const MARGIN = { right: 60, bottom: 100 }; // 距屏幕右下角的初始位置
// v72: 鼠标热区从圆改为贴合吸积盘的倾斜椭圆。
// 离线量过可见内容包络（含烟带最远端）：沿盘主轴半长0.212、垂直半短0.123
// （占SIZE比例），旧圆R=0.34在盘上下方拦住大片空白桌面。
// 椭圆取0.26/0.16留出抓取余量，误拦面积比旧圆少约70%
const HOTSPOT_A = 0.26, HOTSPOT_B = 0.16, HOTSPOT_TILT = 15 * Math.PI / 180;

let win = null;
let tray = null;
let settingsWin = null;
let currentDisplayId = null;   // 挂件当前所在屏幕
let alwaysTop = true;          // 永远置顶开关（托盘可切换，持久化）
let pinDesktop = true;         // 钉在桌面：Win+D 显示桌面不隐藏（SetParent 到桌面层，默认开）

let savedPos = null;           // 上次关闭时的窗口左上角坐标 {x,y}

function configFile() {
  return path.join(app.getPath('userData'), 'config.json');
}
function loadConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    if (typeof c.alwaysTop === 'boolean') alwaysTop = c.alwaysTop;
    // v71: 恢复上次的大小与位置
    if (typeof c.size === 'number' && c.size >= SIZE_MIN && c.size <= SIZE_MAX) SIZE = c.size;
    if (c.pos && typeof c.pos.x === 'number' && typeof c.pos.y === 'number') savedPos = c.pos;
    if (typeof c.hideBinIcon === 'boolean') hideBinIcon = c.hideBinIcon;
    if (typeof c.pinDesktop === 'boolean') pinDesktop = c.pinDesktop;
  } catch (e) {}
}
function saveConfig() {
  try {
    const pos = (win && !win.isDestroyed()) ? (() => { const b = win.getBounds(); return { x: b.x, y: b.y }; })() : savedPos;
    fs.writeFileSync(configFile(), JSON.stringify({ alwaysTop, pinDesktop, size: SIZE, pos, hideBinIcon }));
  } catch (e) {}
}

// ====== 隐藏桌面回收站图标：写 HKCU 桌面图标策略键（无需管理员权限） ======
// 黑洞挂件本身就是回收站，桌面原生图标可按需藏起。
// v83: 会话式隐藏——挂件运行期间隐藏，退出时自动恢复显示，
// 下次启动再自动隐藏；开关偏好本身持久化在 config.json
const BIN_CLSID = '{645FF040-5081-101B-9F08-00AA002F954E}';
const HIDE_ICON_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\HideDesktopIcons\\NewStartPanel';
let hideBinIcon = false;
function applyBinIconHidden(hide) {
  execFile('reg', ['add', HIDE_ICON_KEY, '/v', BIN_CLSID, '/t', 'REG_DWORD', '/d', hide ? '1' : '0', '/f'], { windowsHide: true }, () => {
    // SHChangeNotify(SHCNE_ASSOCCHANGED) 让桌面立即刷新图标，无需重启 explorer
    const ps = '$sig=\'[DllImport("shell32.dll")]public static extern void SHChangeNotify(int e,int f,IntPtr p1,IntPtr p2);\';Add-Type -MemberDefinition $sig -Name SN -Namespace W;[W.SN]::SHChangeNotify(0x8000000,0x1000,[IntPtr]::Zero,[IntPtr]::Zero)';
    execFile('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true }, () => {});
  });
}
// 同步版恢复：退出钩子专用——异步execFile的回调在进程退出前不保证执行
function restoreBinIconSync() {
  try {
    execFileSync('reg', ['add', HIDE_ICON_KEY, '/v', BIN_CLSID, '/t', 'REG_DWORD', '/d', '0', '/f'], { windowsHide: true, timeout: 3000 });
    const ps = '$sig=\'[DllImport("shell32.dll")]public static extern void SHChangeNotify(int e,int f,IntPtr p1,IntPtr p2);\';Add-Type -MemberDefinition $sig -Name SN -Namespace W;[W.SN]::SHChangeNotify(0x8000000,0x1000,[IntPtr]::Zero,[IntPtr]::Zero)';
    execFileSync('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true, timeout: 5000 });
  } catch (e) {}
}
function applyAlwaysTop() {
  if (!win || win.isDestroyed()) return;
  // 用普通置顶（不用 screen-saver），否则回收站/资源管理器永远被压在黑洞下面打不开
  if (alwaysTop) win.setAlwaysOnTop(true, 'modal-panel');
  else win.setAlwaysOnTop(false);
}

// ====== 钉在桌面：把黑洞窗口挂到桌面层（WorkerW / Progman），Win+D "显示桌面"就不再隐藏它 ======
// 仅在窗口创建后调用一次；用 Add-Type 编译并缓存到 bhpin.dll，首次慢、之后秒加载（不卡）。
// 失败则静默兜底：退回 minimize 重试行为，黑洞在退出显示桌面时仍会自动回来。
const PIN_DLL = path.join(__dirname, 'bhpin.dll');
function applyDesktopPin() {
  if (!pinDesktop || !win || win.isDestroyed()) return;
  try {
    const buf = win.getNativeWindowHandle();
    const hwnd = (buf.length >= 8 ? buf.readBigInt64LE(0) : BigInt(buf.readUInt32LE(0))).toString();
    const dll = PIN_DLL;
    const ps = `
$ErrorActionPreference='SilentlyContinue'
$dll='${dll}'
if (Test-Path $dll) { Add-Type -Path $dll } else {
  Add-Type -OutputAssembly $dll -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public class BHPin {
  [DllImport("user32.dll")] public static extern IntPtr FindWindow(string c, string n);
  [DllImport("user32.dll")] public static extern IntPtr SetParent(IntPtr child, IntPtr parent);
}
"@
}
$h=[IntPtr]::new([int64]::Parse('${hwnd}'))
$d=[BHPin]::FindWindow('WorkerW',$null)
if ($d -eq [IntPtr]::Zero) { $d=[BHPin]::FindWindow('Progman','Program Manager') }
if ($d -ne [IntPtr]::Zero) { [BHPin]::SetParent($h,$d) }
`;
    execFile('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { windowsHide: true }, () => {});
  } catch (e) {}
}

// 把黑洞窗口坚决地拉回前台（带重试）
// 两类场景都要覆盖：
//   1) 窗口被最小化/隐藏 → restore + show
//   2) 处于"显示桌面"(Win+D)态时，系统会把刚显示的窗口立刻重新最小化
//      → 反复重试直到真正拿到焦点，用户一旦恢复桌面黑洞就立刻弹出
function bringToFront() {
  let tries = 0;
  const step = () => {
    tries++;
    if (tries > 16) return;                       // 兜底：最多约 4 秒，避免空耗
    if (!win || win.isDestroyed()) { setTimeout(step, 300); return; }  // win 可能还没建好（首启竞态）
    try {
      if (alwaysTop) win.setAlwaysOnTop(true, 'modal-panel');   // 先确立置顶层级
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      if (alwaysTop) win.setAlwaysOnTop(true, 'modal-panel');   // 再确认一次，确保浮到最前
    } catch (e) {}
    if (!win.isFocused() && tries < 14) setTimeout(step, 250);  // 还没拿到焦点 → 多半被显示桌面挡回，稍后再试
  };
  step();
}

// ====== 打开回收站：先降级置顶让回收站窗口浮上来，延迟恢复 ======
function openRecycleBin() {
  if (win && !win.isDestroyed() && alwaysTop) win.setAlwaysOnTop(false);
  shell.openPath('shell:RecycleBinFolder').catch(() => {});
  // 1.5 秒后恢复置顶（给 explorer 足够时间创建并显示窗口）
  setTimeout(() => { if (win && !win.isDestroyed()) applyAlwaysTop(); }, 1500);
}

// ====== 开机启动：写入 Windows 当前用户登录项（HKCU\...\Run，无需管理员权限） ======
function getAutoLaunch() {
  try { return app.getLoginItemSettings().openAtLogin; } catch (e) { return false; }
}
function setAutoLaunch(enable) {
  try {
    app.setLoginItemSettings({
      openAtLogin: enable,
      path: process.execPath,
      args: []
    });
  } catch (e) {}
}

// ====== 外观设置：持久化到用户数据目录 ======
const APPEARANCE_DEFAULT = {
  inner: { color: '#a7c2ff', bright: 1 },
  mid:   { color: '#ffb434', bright: 1 },
  outer: { color: '#ff5f35', bright: 1 },
  lens:  { strength: 1, range: 1 },
  smoke: { width: 6.8, fade: 1.7, diskFade: 0 },
  spin: 1
};
let appearance = JSON.parse(JSON.stringify(APPEARANCE_DEFAULT));

function appearanceFile() {
  return path.join(app.getPath('userData'), 'appearance.json');
}
function loadAppearance() {
  try {
    const a = JSON.parse(fs.readFileSync(appearanceFile(), 'utf8'));
    if (a && a.inner && a.mid && a.outer) {
      if (!a.lens) a.lens = { strength: 1, range: 1 };   // 旧版设置文件兼容
      if (!a.smoke) a.smoke = { width: 6.8, fade: 1.7, diskFade: 0 };
      if (a.smoke.diskFade === undefined) a.smoke.diskFade = 0;
      if (typeof a.spin !== 'number') a.spin = 1;   // 旧版设置兼容
      appearance = a;
    }
  } catch (e) {}
}
function saveAppearance() {
  try { fs.writeFileSync(appearanceFile(), JSON.stringify(appearance)); } catch (e) {}
}
function pushAppearance() {
  if (win && !win.isDestroyed()) win.webContents.send('appearance', appearance);
}

function applyLensRange(r) {
  const next = Math.min(3, Math.max(0.1, +r || 1));
  if (Math.abs(next - lensRange) < 0.001) return;
  lensRange = next;
  if (win && !win.isDestroyed()) {
    const b = win.getBounds();
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    const w = winSize();
    win.setBounds({ x: Math.round(cx - w / 2), y: Math.round(cy - w / 2), width: w, height: w });
  }
}

ipcMain.on('appearance-update', (e, a) => {
  if (a && a.inner && a.mid && a.outer) {
    appearance = a;
    if (a.lens) applyLensRange(a.lens.range);
    pushAppearance();
    saveAppearance();
  }
});
ipcMain.handle('appearance-get', () => appearance);
ipcMain.handle('appearance-reset', () => {
  appearance = JSON.parse(JSON.stringify(APPEARANCE_DEFAULT));
  applyLensRange(1);
  pushAppearance();
  saveAppearance();
  return appearance;
});

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 380,
    height: 880,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    title: '黑洞外观设置',
    autoHideMenuBar: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false }
  });
  settingsWin.loadFile('settings.html');
  settingsWin.on('closed', () => { settingsWin = null; });
}

function displayOfWindow() {
  if (!win || win.isDestroyed()) return screen.getPrimaryDisplay();
  const b = win.getBounds();
  return screen.getDisplayMatching(b);
}

function createWindow() {
  const disp = screen.getPrimaryDisplay();
  const w0 = winSize();
  // v71: 默认右下角；有上次保存的位置且仍落在某个屏幕的可见范围内则恢复它
  // （防止外接屏拔掉后挂件恢复到不存在的屏幕外，永远找不回来）
  let x0 = disp.bounds.x + disp.bounds.width - w0 - MARGIN.right;
  let y0 = disp.bounds.y + disp.bounds.height - w0 - MARGIN.bottom;
  if (savedPos) {
    const cx = savedPos.x + w0 / 2, cy = savedPos.y + w0 / 2;
    const visible = screen.getAllDisplays().some(d =>
      cx >= d.bounds.x && cx < d.bounds.x + d.bounds.width &&
      cy >= d.bounds.y && cy < d.bounds.y + d.bounds.height);
    if (visible) { x0 = savedPos.x; y0 = savedPos.y; }
  }
  win = new BrowserWindow({
    width: w0,
    height: w0,
    x: x0,
    y: y0,
    transparent: true,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false }
  });

  // 关键：把自己从屏幕捕获中排除（Win10 2004+），否则透镜画面无限递归
  win.setContentProtection(true);
  win.setIgnoreMouseEvents(true, { forward: true });
  // 置顶策略：开关可切换；开启时用最高层级并周期性重申（对抗其他置顶窗口）
  applyAlwaysTop();
  win.loadFile('index.html');

  setInterval(() => {
    if (win && !win.isDestroyed() && alwaysTop) win.setAlwaysOnTop(true, 'modal-panel');
  }, 5000);

  // 鼠标热区轮询（15°倾斜椭圆，贴合吸积盘轮廓）
  setInterval(() => {
    if (!win || dragging) return;
    try {
      const p = screen.getCursorScreenPoint();
      const b = win.getBounds();
      const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
      const dx = p.x - cx, dy = p.y - cy;
      // 旋转到盘主轴坐标系（屏幕y向下，倾斜方向与shader一致）
      const ct = Math.cos(HOTSPOT_TILT), st = Math.sin(HOTSPOT_TILT);
      const X = ct * dx - st * dy, Y = st * dx + ct * dy;
      const a = SIZE * HOTSPOT_A, bb = SIZE * HOTSPOT_B;
      const inside = (X * X) / (a * a) + (Y * Y) / (bb * bb) < 1;
      win.setIgnoreMouseEvents(!inside, { forward: true });
    } catch (e) {}
  }, 60);

  const sendInfo = () => {
    if (!win || win.isDestroyed()) return;
    const d = displayOfWindow();
    win.webContents.send('win-info', {
      win: win.getBounds(),
      screen: d.bounds,
      scale: d.scaleFactor || 1
    });
    // 挂件挪到了另一块屏幕 → 通知渲染端重新捕获对应屏幕
    if (d.id !== currentDisplayId) {
      currentDisplayId = d.id;
      win.webContents.send('display-changed');
    }
  };
  win.webContents.on('did-finish-load', () => { sendInfo(); pushAppearance(); setTimeout(applyDesktopPin, 800); });

  // 被最小化/隐藏时（含 Win+D "显示桌面"）坚决拉回前台
  let idleHidden = false;   // 空闲收起标志：避免 hide 事件把空闲收起的黑洞又拉回来
  // 注意：不调用 e.preventDefault()——它对系统级最小化无效，反而会制造拉锯
  win.on('minimize', () => setTimeout(bringToFront, 80));
  win.on('hide',     () => { if (!idleHidden) setTimeout(bringToFront, 80); });
  win.on('restore',  () => setTimeout(bringToFront, 60));  // 退出显示桌面时自动回最前
  win.on('move', sendInfo);
  setInterval(sendInfo, 2000);   // 兜底：分辨率/缩放变化时也能跟上

  // 空闲让位：系统无操作达到阈值就把黑洞收起，让屏幕保护/关屏正常生效。
  // 否则持续置顶+动画的窗口会让屏幕一直亮着，白白耗电；用户一活动就恢复。
  const IDLE_SEC = 170;   // 略小于系统"3分钟"，确保屏幕先黑我们才让位
  setInterval(() => {
    if (!win || win.isDestroyed()) return;
    let idle = 0;
    try { idle = powerMonitor.getSystemIdleTime(); } catch (e) { return; }
    if (idle >= IDLE_SEC && !idleHidden) {
      idleHidden = true;
      try { win.hide(); } catch (e) {}
    } else if (idle < IDLE_SEC && idleHidden) {
      idleHidden = false;
      bringToFront();
    }
  }, 3000);
}

// ====== 挂件拖动 ======
let dragging = false;
let dragOffset = { x: 0, y: 0 };
ipcMain.on('drag-start', () => {
  if (dragging) return;
  const p = screen.getCursorScreenPoint();
  const b = win.getBounds();
  dragOffset = { x: p.x - b.x, y: p.y - b.y };
  dragging = true;
  const timer = setInterval(() => {
    if (!dragging || !win) { clearInterval(timer); return; }
    const q = screen.getCursorScreenPoint();
    win.setBounds({
      x: q.x - dragOffset.x,
      y: q.y - dragOffset.y,
      width: winSize(),
      height: winSize()
    });
  }, 16);
});
ipcMain.on('drag-end', () => {
  dragging = false;
  if (win) {
    const b = win.getBounds();
    win.setBounds({ x: b.x, y: b.y, width: winSize(), height: winSize() });
  }
  saveConfig();   // v71: 记住新位置
});

// ====== F4/F5 缩放 ======
function resizeWidget(delta) {
  if (!win) return;
  const next = Math.min(SIZE_MAX, Math.max(SIZE_MIN, SIZE + delta));
  if (next === SIZE) return;
  const b = win.getBounds();
  const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
  SIZE = next;
  const w = winSize();
  win.setBounds({
    x: Math.round(cx - w / 2),
    y: Math.round(cy - w / 2),
    width: w,
    height: w
  });
  saveConfig();   // v71: 记住新大小与位置
}

// 渲染端致命错误弹窗
ipcMain.on('fatal-error', (e, msg) => {
  dialog.showErrorBox('黑洞回收站 - 渲染错误', msg.slice(0, 1500));
});

// 提供屏幕捕获源 id：匹配挂件当前所在的屏幕
ipcMain.handle('get-capture-id', async () => {
  const sources = await desktopCapturer.getSources({ types: ['screen'] });
  if (!sources.length) return null;
  const d = displayOfWindow();
  // display_id 匹配（Electron 的 source.display_id 对应 display.id）
  const hit = sources.find(s => String(s.display_id) === String(d.id));
  return (hit || sources[0]).id;
});

// 文件扔进黑洞 → 移入回收站
ipcMain.handle('trash', async (e, paths) => {
  let ok = 0;
  for (const p of paths) {
    try { await shell.trashItem(p); ok++; } catch (err) {}
  }
  refreshCount();
  return ok;
});

// 双击 → 打开回收站
ipcMain.on('open-bin', () => { openRecycleBin(); });

// 右键 → 清空回收站（带确认）
ipcMain.on('empty-bin', async () => {
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['清空', '取消'],
    defaultId: 1,
    message: '让所有文件越过事件视界？',
    detail: '清空回收站后无法恢复。'
  });
  if (r.response === 0) {
    execFile('powershell',
      ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', 'Clear-RecycleBin -Force -ErrorAction SilentlyContinue'],
      { windowsHide: true },
      () => refreshCount());
  }
});

// 回收站状态轮询：只在文件数增加时发一次"喂食脉冲"（渲染端做渐亮渐暗包络），
// 不再以"回收站非空"持续置亮——否则亮度会突变并一直保持
let lastBinCount = -1;
function refreshCount() {
  execFile('powershell',
    ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', '(New-Object -ComObject Shell.Application).NameSpace(10).Items().Count'],
    { windowsHide: true },
    (err, out) => {
      if (err || !win) return;
      const n = parseInt(out, 10);
      if (isNaN(n)) return;
      if (lastBinCount >= 0 && n > lastBinCount) win.webContents.send('feed', 1);
      // 状态感知：把"回收站当前是否有文件"推给渲染端（进食中/空腹）
      win.webContents.send('bin-state', { hasFiles: n > 0, count: n });
      lastBinCount = n;
    });
}
setInterval(refreshCount, 20000);

// ====== 托盘：右键菜单提供退出 ======
const TRAY_ICON = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAkUlEQVR4nGNgGJTgap2c3p0uucD7E+WSQRjEBokR1HiuSI4XpPj5PLnO92vlNn/ZKncShEFskBhIDqQGpwEgBa+Xys37sVfuAZD7HxmDxEByIDU4nQ2yBZtmZENAarB6B2QyyKm4NMMwSA1WV4ACC+RfQgaA1IDUUt8Air1AcSDCXEF2NIIAxQkJ2TtkJeUBAQAWI8tZP2vTbwAAAABJRU5ErkJggg==';

function buildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '版本: ' + WIDGET_VERSION, enabled: false },
    { type: 'separator' },
    { label: '显示黑洞', click: () => bringToFront() },
    { label: '打开回收站', click: () => openRecycleBin() },
    { label: '调整外观…', click: () => openSettings() },
    { label: '放大 (F5)', click: () => resizeWidget(+SIZE_STEP) },
    { label: '缩小 (F4)', click: () => resizeWidget(-SIZE_STEP) },
    { type: 'separator' },
    { label: '永远置顶', type: 'checkbox', checked: alwaysTop,
      click: (item) => { alwaysTop = item.checked; applyAlwaysTop(); saveConfig(); } },
    { label: '钉在桌面（Win+D 不隐藏）', type: 'checkbox', checked: pinDesktop,
      click: (item) => { pinDesktop = item.checked; if (pinDesktop) applyDesktopPin(); saveConfig(); } },
    { label: '开机启动', type: 'checkbox', checked: getAutoLaunch(),
      click: (item) => setAutoLaunch(item.checked) },
    { label: '隐藏桌面回收站图标', type: 'checkbox', checked: hideBinIcon,
      click: (item) => { hideBinIcon = item.checked; applyBinIconHidden(hideBinIcon); saveConfig(); } },
    { type: 'separator' },
    { label: '退出黑洞', click: () => app.quit() }
  ]));
}

function createTray() {
  const img = nativeImage.createFromDataURL('data:image/png;base64,' + TRAY_ICON);
  tray = new Tray(img);
  tray.setToolTip('黑洞回收站 ' + WIDGET_VERSION);
  buildTrayMenu();
}

app.whenReady().then(() => {
  loadConfig();
  loadAppearance();
  if (hideBinIcon) applyBinIconHidden(true);   // 重申隐藏状态（幂等）
  if (appearance.lens) applyLensRange(appearance.lens.range);   // 窗口创建前恢复透镜范围
  createWindow();
  createTray();
  writePidFile();        // 供启动器探测"是否已在运行"
  startWakeWatcher();    // 监听唤醒标记
  setTimeout(refreshCount, 3000);
  globalShortcut.register('F4', () => resizeWidget(-SIZE_STEP));
  globalShortcut.register('F5', () => resizeWidget(+SIZE_STEP));

  // 息屏/锁屏恢复后，桌面捕获流会失效（透镜区域变黑）——重新捕获
  const recapture = () => {
    setTimeout(() => {
      if (win && !win.isDestroyed()) win.webContents.send('display-changed');
    }, 1200);
  };
  powerMonitor.on('resume', recapture);
  powerMonitor.on('unlock-screen', recapture);
});
app.on('before-quit', () => {
  saveConfig();   // v71: 退出前记住位置和大小
  removePidFile();   // 清掉存活标记，下次点击图标才会真正启动
  if (hideBinIcon) restoreBinIconSync();   // v83: 会话式——退出即恢复桌面回收站图标
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
