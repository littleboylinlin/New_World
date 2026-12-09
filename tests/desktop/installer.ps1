param([string]$Installer, [string]$Directory)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;

public static class InstallerWindow {
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLink {}

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int capacity, IntPtr data, uint flags);
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern uint GetLongPathName(string path, StringBuilder full, uint capacity);

    private static string LongPath(string path) {
        var buffer = new StringBuilder(32768);
        var length = GetLongPathName(path, buffer, (uint)buffer.Capacity);
        return length == 0 || length >= buffer.Capacity ? path : buffer.ToString();
    }

    public static bool SamePath(string first, string second) {
        return !String.IsNullOrEmpty(first) && !String.IsNullOrEmpty(second)
            && String.Equals(LongPath(first), LongPath(second), StringComparison.OrdinalIgnoreCase);
    }

    public static string ShortcutTarget(string file) {
        var link = new ShellLink();
        try {
            ((IPersistFile)link).Load(file, 0);
            var target = new StringBuilder(32768);
            ((IShellLinkW)link).GetPath(target, target.Capacity, IntPtr.Zero, 0x4); // SLGP_RAWPATH
            return target.ToString();
        } finally {
            Marshal.ReleaseComObject(link);
        }
    }

    private delegate bool VisitWindow(IntPtr window, IntPtr unused);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, VisitWindow visit, IntPtr unused);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, string lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, StringBuilder lParam, uint flags, uint timeout, out IntPtr result);

    public static IntPtr Find(IntPtr parent, int id, string text) {
        IntPtr found = IntPtr.Zero;
        EnumChildWindows(parent, delegate(IntPtr child, IntPtr unused) {
            if (!IsWindowVisible(child)) return true;
            if (id != 0 && (GetDlgCtrlID(child) != id || !IsWindowEnabled(child))) return true;
            if (!String.IsNullOrEmpty(text) && Text(child).Trim() != text) return true;
            found = child;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    private static string Text(IntPtr window) {
        var label = new StringBuilder(512);
        IntPtr ignored;
        SendMessageTimeout(window, 0x000D, (IntPtr)label.Capacity, label, 2, 1000, out ignored); // WM_GETTEXT
        return label.ToString();
    }

    public static string Describe(IntPtr parent) {
        var description = new StringBuilder(Text(parent));
        EnumChildWindows(parent, delegate(IntPtr child, IntPtr unused) {
            if (IsWindowVisible(child)) {
                description.AppendLine();
                description.AppendFormat("{0} enabled={1} {2}", GetDlgCtrlID(child), IsWindowEnabled(child), Text(child));
            }
            return true;
        }, IntPtr.Zero);
        return description.ToString();
    }

    public static void SetPath(IntPtr window, string path) {
        IntPtr result;
        if (SendMessageTimeout(window, 0x000C, IntPtr.Zero, path, 2, 2000, out result) == IntPtr.Zero || result == IntPtr.Zero)
            throw new InvalidOperationException("Could not enter the installation path");
        if (Text(window) != path) throw new InvalidOperationException("Installer did not keep the entered path");
    }

    public static void Select(IntPtr window) {
        IntPtr result;
        if (SendMessageTimeout(window, 0x00F0, IntPtr.Zero, IntPtr.Zero, 2, 2000, out result) == IntPtr.Zero || result != IntPtr.Zero)
            throw new InvalidOperationException("Expected an unchecked installer checkbox");
        if (SendMessageTimeout(window, 0x00F1, (IntPtr)1, IntPtr.Zero, 2, 2000, out result) == IntPtr.Zero)
            throw new InvalidOperationException("Could not check the installer option");
    }

    public static void Next(IntPtr parent, IntPtr button) {
        if (!PostMessage(parent, 0x0111, (IntPtr)1, button)) // WM_COMMAND / IDOK
            throw new InvalidOperationException("Could not advance the installer");
    }
}
'@

function Wait-For($Find, [string]$Description) {
    $limit = (Get-Date).AddSeconds(75)
    do {
        $value = & $Find
        if ($value) { return $value }
        Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $limit)
    throw "Timed out waiting for $Description"
}

function Find-Control([int]$Id, [string]$Text = '') {
    $setup.Refresh()
    if ($setup.HasExited) { throw "Installer exited early with code $($setup.ExitCode)" }
    if ($setup.MainWindowHandle -eq 0) { return }
    $control = [InstallerWindow]::Find($setup.MainWindowHandle, $Id, $Text)
    if ($control -ne [IntPtr]::Zero) { $control }
}

$occupied = "$Directory Existing Files"
New-Item -ItemType Directory -Path $occupied | Out-Null
$marker = Join-Path $occupied 'keep.txt'
Set-Content -LiteralPath $marker -Value 'keep'
$invalid = Start-Process -FilePath $Installer -ArgumentList "/S /D=$occupied" -PassThru
if (!$invalid.WaitForExit(45000) -or $invalid.ExitCode -ne 3 -or (Get-Content -LiteralPath $marker) -ne 'keep') {
    throw 'Installer did not preserve the unrelated nonempty directory'
}

$languageManifest = Join-Path $PWD 'public/locales/manifest.json'
$languageMetadata = Get-Content -LiteralPath $languageManifest -Raw | ConvertFrom-Json
$automaticRoot = Join-Path $env:RUNNER_TEMP 'New World System Language Test'
$automaticLocale = if ((Get-UICulture).Name -match '^zh(?:-|$)') { 'zh-CN' } else { 'en' }
$automaticCache = Join-Path (Join-Path $automaticRoot 'packs') $languageMetadata.version
New-Item -ItemType Directory -Force -Path $automaticCache | Out-Null
Copy-Item -LiteralPath (Join-Path $PWD "public/locales/New-World-lang-$automaticLocale.json") -Destination (Join-Path $automaticCache "$automaticLocale.json")
& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File desktop/install-language.ps1 -Root $automaticRoot -Manifest $languageManifest
if ($LASTEXITCODE -ne 0 -or (Get-Content (Join-Path $automaticRoot 'language.json') -Raw | ConvertFrom-Json).locale -ne $automaticLocale) {
    throw 'Installer helper did not select the system language'
}
if (@(Get-ChildItem -LiteralPath $automaticCache -Filter '*.json').Count -ne 1) { throw 'More than the selected language was installed' }
& powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File desktop/install-language.ps1 -Root $automaticRoot -Manifest $languageManifest
if ($LASTEXITCODE -ne 0) { throw 'Installer helper did not reuse the saved language' }
Remove-Item -LiteralPath $automaticRoot -Recurse -Force

$languageRoot = Join-Path $env:APPDATA 'NewWorld-languages'
$languageCache = Join-Path (Join-Path $languageRoot 'packs') $languageMetadata.version
New-Item -ItemType Directory -Force -Path $languageCache | Out-Null
Copy-Item -LiteralPath (Join-Path $PWD 'public/locales/New-World-lang-zh-CN.json') -Destination (Join-Path $languageCache 'zh-CN.json')
$setup = Start-Process -FilePath $Installer -ArgumentList '/APP_LANGUAGE=zh-CN' -PassThru
try {
    $directoryField = Wait-For { Find-Control 1019 } 'installation directory field'
    [InstallerWindow]::SetPath($directoryField, $Directory)
    $next = Wait-For { Find-Control 1 } 'install button'
    [InstallerWindow]::Next($setup.MainWindowHandle, $next)

    $launch = Wait-For { Find-Control 0 '启动 New World' } 'launch checkbox'
    $shortcut = Wait-For { Find-Control 0 '创建桌面快捷方式' } 'desktop shortcut checkbox'
    [InstallerWindow]::Select($launch)
    [InstallerWindow]::Select($shortcut)

    $finish = Wait-For { Find-Control 1 } 'finish button'
    [InstallerWindow]::Next($setup.MainWindowHandle, $finish)
    if (!$setup.WaitForExit(45000) -or $setup.ExitCode -ne 0) { throw 'Installer did not finish successfully' }

    $exe = Join-Path $Directory 'New World.exe'
    $desktop = [Environment]::GetFolderPath('DesktopDirectory')
    $link = Join-Path $desktop 'New World.lnk'
    if (!(Test-Path -LiteralPath $exe) -or !(Test-Path -LiteralPath $link)) {
        throw 'The selected installation directory or desktop shortcut was not created'
    }
    $destination = [InstallerWindow]::ShortcutTarget($link)
    if (![InstallerWindow]::SamePath($destination, $exe)) { throw "The shortcut target '$destination' does not match '$exe'" }

    $app = Wait-For {
        Get-Process -Name 'New World' -ErrorAction SilentlyContinue |
            Where-Object { $_.MainWindowHandle -ne 0 -and [InstallerWindow]::SamePath($_.Path, $exe) } |
            Select-Object -First 1
    } 'New World window after installation'
    if (!$app.CloseMainWindow() -or !$app.WaitForExit(20000)) { throw 'New World did not close after the smoke test' }
    Write-Output 'Installer UI passed: selected directory, optional desktop shortcut, and optional launch.'
} catch {
    $failure = $_
    $setup.Refresh()
    if ($setup.HasExited) {
        Write-Output "Installer exited with code $($setup.ExitCode)"
    } elseif ($setup.MainWindowHandle) {
        Write-Output ([InstallerWindow]::Describe($setup.MainWindowHandle))
    }
    Write-Output "Application exists at chosen path: $(Test-Path -LiteralPath (Join-Path $Directory 'New World.exe'))"
    throw $failure
} finally {
    if (!$setup.HasExited) { $setup.Kill() }
}
