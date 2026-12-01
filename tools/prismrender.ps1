param(
    [Parameter(Mandatory = $true)][string]$PrismFile,
    [Parameter(Mandatory = $true)][string]$OutFile,
    [int]$MaxPixels = 2200,
    [int]$Dpi = 300
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $PrismFile)) { throw "Prism file not found: $PrismFile" }
$PrismFile = (Resolve-Path -LiteralPath $PrismFile).Path
$OutFile = [System.IO.Path]::GetFullPath($OutFile)
$outDir = Split-Path -Parent $OutFile
if ($outDir) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }

Add-Type -AssemblyName PresentationCore, WindowsBase
$refs = @(
    [System.Windows.Media.Imaging.BitmapSource].Assembly.Location,
    [System.Windows.Int32Rect].Assembly.Location
)
try {
    Add-Type -AssemblyName System.Xaml
    $refs += [System.Xaml.XamlReader].Assembly.Location
} catch { }

Add-Type -ReferencedAssemblies $refs -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media.Imaging;

[ComImport, Guid("00000118-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IOleClientSite {
    [PreserveSig] int SaveObject();
    [PreserveSig] int GetMoniker(uint assign, uint which, out IntPtr moniker);
    [PreserveSig] int GetContainer(out IntPtr container);
    [PreserveSig] int ShowObject();
    [PreserveSig] int OnShowWindow(bool show);
    [PreserveSig] int RequestNewObjectLayout();
}

public class PrismClientSite : IOleClientSite {
    public int SaveObject() { return 0; }
    public int GetMoniker(uint a, uint w, out IntPtr m) { m = IntPtr.Zero; return unchecked((int)0x80004002); }
    public int GetContainer(out IntPtr c) { c = IntPtr.Zero; return unchecked((int)0x80004002); }
    public int ShowObject() { return 0; }
    public int OnShowWindow(bool s) { return 0; }
    public int RequestNewObjectLayout() { return 0; }
}

[StructLayout(LayoutKind.Sequential)]
public struct FORMATETC { public short cfFormat; public IntPtr ptd; public uint dwAspect; public int lindex; public uint tymed; }
[StructLayout(LayoutKind.Sequential)]
public struct STGMEDIUM { public uint tymed; public IntPtr hGlobal; public IntPtr pUnkForRelease; }
[StructLayout(LayoutKind.Sequential)]
public struct SIZEL { public int cx; public int cy; }
[StructLayout(LayoutKind.Sequential)]
public struct RECT { public int left; public int top; public int right; public int bottom; }
[StructLayout(LayoutKind.Sequential)]
public struct RECTL { public int left; public int top; public int right; public int bottom; }
[StructLayout(LayoutKind.Sequential)]
public struct ENHMETAHEADER {
    public uint iType; public uint nSize; public RECTL rclBounds; public RECTL rclFrame;
    public uint dSignature; public uint nVersion; public uint nBytes; public uint nRecords;
    public ushort nHandles; public ushort sReserved; public uint nDescription; public uint offDescription;
    public uint nPalEntries; public SIZEL szlDevice; public SIZEL szlMillimeters;
    public uint cbPixelFormat; public uint offPixelFormat; public uint bOpenGL; public SIZEL szlMicrometers;
}
[StructLayout(LayoutKind.Sequential)]
public struct BITMAPINFOHEADER {
    public uint biSize; public int biWidth; public int biHeight; public ushort biPlanes; public ushort biBitCount;
    public uint biCompression; public uint biSizeImage; public int biXPelsPerMeter; public int biYPelsPerMeter;
    public uint biClrUsed; public uint biClrImportant;
}
[StructLayout(LayoutKind.Sequential)]
public struct BITMAPINFO { public BITMAPINFOHEADER bmiHeader; public uint bmiColors; }

[ComImport, Guid("0000010E-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IDataObject {
    [PreserveSig] int GetData(ref FORMATETC fmt, out STGMEDIUM med);
    [PreserveSig] int GetDataHere(ref FORMATETC fmt, ref STGMEDIUM med);
    [PreserveSig] int QueryGetData(ref FORMATETC fmt);
    [PreserveSig] int GetCanonicalFormatEtc(ref FORMATETC fmt, out FORMATETC fmtOut);
    [PreserveSig] int SetData(ref FORMATETC fmt, ref STGMEDIUM med, bool release);
    [PreserveSig] int EnumFormatEtc(uint dir, out IntPtr enumFmt);
    [PreserveSig] int DAdvise(ref FORMATETC fmt, uint advf, IntPtr sink, out uint conn);
    [PreserveSig] int DUnadvise(uint conn);
    [PreserveSig] int EnumDAdvise(out IntPtr enumAdv);
}

public static class PrismOleRenderer {
    [DllImport("ole32.dll", CharSet=CharSet.Unicode, PreserveSig=true)]
    static extern int OleCreateFromFile(ref Guid clsid, string file, ref Guid iid, uint renderopt,
        IntPtr fmt, [MarshalAs(UnmanagedType.Interface)] IOleClientSite site, IntPtr stg,
        [MarshalAs(UnmanagedType.IUnknown)] out object obj);
    [DllImport("ole32.dll")] static extern int OleInitialize(IntPtr p);
    [DllImport("ole32.dll")] static extern void OleUninitialize();
    [DllImport("ole32.dll", CharSet=CharSet.Unicode, PreserveSig=true)]
    static extern int StgCreateDocfile(string name, uint mode, uint reserved, out IntPtr stg);
    [DllImport("ole32.dll")] static extern int OleRun([MarshalAs(UnmanagedType.IUnknown)] object obj);
    [DllImport("ole32.dll")] static extern int OleSetContainedObject([MarshalAs(UnmanagedType.IUnknown)] object obj, bool contained);
    [DllImport("ole32.dll")] static extern void ReleaseStgMedium(ref STGMEDIUM med);
    [DllImport("kernel32.dll")] static extern void Sleep(uint ms);

    [DllImport("gdi32.dll")] static extern uint GetEnhMetaFileHeader(IntPtr hemf, uint size, ref ENHMETAHEADER header);
    [DllImport("gdi32.dll")] static extern bool PlayEnhMetaFile(IntPtr hdc, IntPtr hemf, ref RECT rect);
    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr hdc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr hdc, ref BITMAPINFO bmi, uint usage, out IntPtr bits, IntPtr section, uint offset);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr hdc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr hdc);
    [DllImport("gdi32.dll")] static extern bool PatBlt(IntPtr hdc, int x, int y, int w, int h, uint rop);

    public static int Render(string file, string outFile, int maxPixels, int dpi) {
        OleInitialize(IntPtr.Zero);
        IntPtr stg = IntPtr.Zero, hdc = IntPtr.Zero, hbmp = IntPtr.Zero, old = IntPtr.Zero;
        object obj = null;
        STGMEDIUM med = new STGMEDIUM();
        try {
            Guid clsid = Guid.Empty;
            Guid iid = new Guid("0000010E-0000-0000-C000-000000000046");
            PrismClientSite site = new PrismClientSite();
            int hr = -1;
            for (int i = 0; i < 60; i++) {
                hr = StgCreateDocfile(null, 0x04001012, 0, out stg);
                if (hr != 0) return hr;
                hr = OleCreateFromFile(ref clsid, file, ref iid, 1, IntPtr.Zero, site, stg, out obj);
                if (hr == 0 && obj != null) break;
                if (stg != IntPtr.Zero) { Marshal.Release(stg); stg = IntPtr.Zero; }
                if (hr != unchecked((int)0x8000000A)) return hr;
                Sleep(500);
            }
            if (hr != 0 || obj == null) return hr;

            OleSetContainedObject(obj, true);
            OleRun(obj);
            IDataObject data = (IDataObject)obj;
            FORMATETC fmt = new FORMATETC { cfFormat = 14, ptd = IntPtr.Zero, dwAspect = 1, lindex = -1, tymed = 0x40 };
            int ghr = data.GetData(ref fmt, out med);
            if (ghr != 0) return ghr;

            IntPtr hemf = med.hGlobal;
            ENHMETAHEADER h = new ENHMETAHEADER();
            GetEnhMetaFileHeader(hemf, (uint)Marshal.SizeOf(typeof(ENHMETAHEADER)), ref h);
            int himW = h.rclFrame.right - h.rclFrame.left;
            int himH = h.rclFrame.bottom - h.rclFrame.top;
            if (himW <= 0 || himH <= 0) {
                himW = h.rclBounds.right - h.rclBounds.left;
                himH = h.rclBounds.bottom - h.rclBounds.top;
            }
            if (himW <= 0 || himH <= 0) return -2;

            double scale = Math.Min(1.0, (double)maxPixels / Math.Max(himW, himH) * 2540.0 / dpi);
            int pxW = Math.Max(1, (int)Math.Round(himW * (double)dpi / 2540.0 * scale));
            int pxH = Math.Max(1, (int)Math.Round(himH * (double)dpi / 2540.0 * scale));

            hdc = CreateCompatibleDC(IntPtr.Zero);
            BITMAPINFO bmi = new BITMAPINFO();
            bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
            bmi.bmiHeader.biWidth = pxW;
            bmi.bmiHeader.biHeight = -pxH;
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 24;
            IntPtr bits;
            hbmp = CreateDIBSection(hdc, ref bmi, 0, out bits, IntPtr.Zero, 0);
            if (hbmp == IntPtr.Zero) return -3;
            old = SelectObject(hdc, hbmp);
            PatBlt(hdc, 0, 0, pxW, pxH, 0x00FF0062);
            RECT dst = new RECT { left = 0, top = 0, right = pxW, bottom = pxH };
            bool played = PlayEnhMetaFile(hdc, hemf, ref dst);
            if (!played) return -4;

            var src = Imaging.CreateBitmapSourceFromHBitmap(hbmp, IntPtr.Zero, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
            var enc = new PngBitmapEncoder();
            enc.Frames.Add(BitmapFrame.Create(src));
            using (var fs = File.Create(outFile)) enc.Save(fs);
            return 0;
        } finally {
            ReleaseStgMedium(ref med);
            if (old != IntPtr.Zero && hdc != IntPtr.Zero) SelectObject(hdc, old);
            if (hbmp != IntPtr.Zero) DeleteObject(hbmp);
            if (hdc != IntPtr.Zero) DeleteDC(hdc);
            if (obj != null) Marshal.ReleaseComObject(obj);
            if (stg != IntPtr.Zero) Marshal.Release(stg);
            OleUninitialize();
        }
    }
}
'@

# Prism's OLE server cannot initialize from a cold start when Prism is showing
# its Welcome / license dialogs. Make sure one real document is loaded first;
# OLE rendering then takes about 5-15 seconds instead of timing out.
Add-Type @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class PrismWindowInfo {
    public IntPtr Handle;
    public uint Pid;
    public string Title;
}
public static class PrismWindows {
    public delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    public static List<PrismWindowInfo> Find(uint[] pids) {
        var wanted = new HashSet<uint>(pids);
        var res = new List<PrismWindowInfo>();
        EnumWindows((h, l) => {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (!wanted.Contains(pid)) return true;
            var sb = new StringBuilder(512);
            GetWindowText(h, sb, 512);
            string title = sb.ToString();
            if (title.IndexOf(".prism:", StringComparison.OrdinalIgnoreCase) >= 0 ||
                title.IndexOf(".pzfx:", StringComparison.OrdinalIgnoreCase) >= 0 ||
                title.IndexOf(".prz:", StringComparison.OrdinalIgnoreCase) >= 0) {
                res.Add(new PrismWindowInfo { Handle = h, Pid = pid, Title = title });
            }
            return true;
        }, IntPtr.Zero);
        return res;
    }
}
'@

function Test-PrismDocument {
    $pids = @(Get-Process prism -ErrorAction SilentlyContinue | ForEach-Object { [uint32]$_.Id })
    if ($pids.Count -eq 0) { return $null }
    $w = [PrismWindows]::Find($pids)
    return ($w | Select-Object -First 1)
}

function Initialize-Prism {
    $doc = Test-PrismDocument
    if ($doc) { return $null }
    try {
        $com = New-Object -ComObject Prism.Command
        $com.Visible()
        $com.Open($PrismFile)
        $deadline = (Get-Date).AddSeconds(60)
        while ((Get-Date) -lt $deadline) {
            $doc = Test-PrismDocument
            if ($doc) { break }
            Start-Sleep -Milliseconds 500
        }
        if ($doc -and $doc.Handle -ne 0) {
            Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class PrismWin {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
'@
            # Keep the document loaded for OLE, but do not leave a Prism window
            # popping up over the page. Local edit restores it on demand.
            [PrismWin]::ShowWindow($doc.Handle, 0) | Out-Null
        }
        return $com
    } catch {
        # OLE will report the real failure below.
        return $null
    }
}

$warmCom = Initialize-Prism

$hr = [PrismOleRenderer]::Render($PrismFile, $OutFile, $MaxPixels, $Dpi)
if ($hr -ne 0) {
    Write-Error ("Prism OLE render failed: 0x{0:X8}" -f $hr)
    exit 1
}
if (-not (Test-Path -LiteralPath $OutFile)) {
    Write-Error "Prism OLE render produced no output: $OutFile"
    exit 1
}
exit 0
