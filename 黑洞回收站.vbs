' Black Hole Recycle Bin - launcher
' If already running: drop a .wake flag and exit immediately (no Electron cold start -> no lag).
' If not running: start normally.
Option Explicit

Dim ws, fso, projDir, pidPath, wakePath, tmpOut, pid, alive, out, tf

Set fso = CreateObject("Scripting.FileSystemObject")
Set ws = CreateObject("WScript.Shell")

' 自动定位到本脚本所在目录，克隆/搬家后无需改路径
projDir = fso.GetParentFolderName(WScript.ScriptFullName)
pidPath = projDir & "\running.pid"
wakePath = projDir & "\.wake"

alive = False

' Probe: does running.pid still point to a live electron.exe?
If fso.FileExists(pidPath) Then
    On Error Resume Next
    Set tf = fso.OpenTextFile(pidPath, 1)
    pid = Trim(tf.ReadAll)
    tf.Close
    On Error GoTo 0

    If IsNumeric(pid) Then
        tmpOut = fso.GetSpecialFolder(2) & "\bh_probe.tmp"
        ' 主进程名通常是 electron.exe；某些启动链下可能是 node.exe，两种都认
        ws.Run "cmd /c tasklist /FI ""PID eq " & pid & """ /FI ""IMAGENAME eq electron.exe"" /NH > """ & tmpOut & """", 0, True
        On Error Resume Next
        out = fso.OpenTextFile(tmpOut, 1).ReadAll
        fso.DeleteFile tmpOut, True
        On Error GoTo 0
        If InStr(1, out, "electron.exe", 1) > 0 Then
            alive = True
        Else
            ws.Run "cmd /c tasklist /FI ""PID eq " & pid & """ /FI ""IMAGENAME eq node.exe"" /NH > """ & tmpOut & """", 0, True
            On Error Resume Next
            out = fso.OpenTextFile(tmpOut, 1).ReadAll
            fso.DeleteFile tmpOut, True
            On Error GoTo 0
            If InStr(1, out, "node.exe", 1) > 0 Then alive = True
        End If
    End If
End If

If alive Then
    On Error Resume Next
    fso.CreateTextFile(wakePath, True).Write "wake"
    On Error GoTo 0
    WScript.Quit
End If

ws.Run "cmd /c cd /d """ & projDir & """ && npm start", 0, False
