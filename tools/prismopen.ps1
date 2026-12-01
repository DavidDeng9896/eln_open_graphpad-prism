param(
    [Parameter(Mandatory = $true)][string]$PrismFile
)

# Open a cached .prism in the user's Prism via its automation server.
# Prism 11's file association does not reliably hand the document to an
# already-running instance: Start-Process can leave a blank second process.
# Prism.Command.Open always targets the requested document.
$ErrorActionPreference = 'Stop'
$PrismFile = (Resolve-Path -LiteralPath $PrismFile).Path
$base = [System.IO.Path]::GetFileNameWithoutExtension($PrismFile)

Add-Type @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class PrismOpenWindowInfo {
    public IntPtr Handle;
    public uint Pid;
    public string Title;
}
public static class PrismOpenWindows {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    public static List<PrismOpenWindowInfo> Find(string needle) {
        var res = new List<PrismOpenWindowInfo>();
        EnumWindows((h, l) => {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            var sb = new StringBuilder(512);
            GetWindowText(h, sb, 512);
            string title = sb.ToString();
            if (title.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0) {
                res.Add(new PrismOpenWindowInfo { Handle = h, Pid = pid, Title = title });
            }
            return true;
        }, IntPtr.Zero);
        return res;
    }
}
'@

function GetDocWindow {
    [PrismOpenWindows]::Find($base)
}

$existingDoc = GetDocWindow
if ($existingDoc.Count -gt 0) {
    Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class PrismForeground {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hWnd, bool fAltTab);
}
'@
    if ($existingDoc[0].Handle -ne 0) {
        [PrismForeground]::ShowWindow($existingDoc[0].Handle, 9) | Out-Null
        [PrismForeground]::SwitchToThisWindow($existingDoc[0].Handle, $true)
        [PrismForeground]::SetForegroundWindow($existingDoc[0].Handle) | Out-Null
    }
    Write-Output "already-open pid=$($existingDoc[0].Pid)"
    exit 0
}

$prism = New-Object -ComObject Prism.Command
$prism.Visible()
$prism.Open($PrismFile)
Start-Sleep -Seconds 2
$prism.Visible()

$deadline = (Get-Date).AddSeconds(180)
$w = $null
while ((Get-Date) -lt $deadline) {
    $w = GetDocWindow
    if ($w.Count -gt 0) { break }
    Start-Sleep -Milliseconds 500
}

if ($w.Count -eq 0) {
    try { $prism.Quit() } catch { }
    Write-Error "Prism did not open document: $PrismFile"
    exit 1
}

Write-Output "opened pid=$($w[0].Pid)"

# Keep the COM object alive until the user closes this document window.
while ($true) {
    $alive = GetDocWindow
    if ($alive.Count -eq 0) { break }
    Start-Sleep -Seconds 2
}
try { $prism.Quit() } catch { }
