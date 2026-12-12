param([Parameter(Mandatory = $true)][string] $OutputDirectory)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationTypes, UIAutomationClient
. ./tests/tauri/windows-baseline.ps1

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class BenchmarkWindowInput {
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")]
    private static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);

    public static bool Click(int x, int y) {
        if (!SetCursorPos(x, y)) return false;
        mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
        mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
        return true;
    }
}
'@
$scope = [Windows.Automation.TreeScope]
$element = [Windows.Automation.AutomationElement]

function Wait-Until([scriptblock] $Read, [string] $Description) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $result = & $Read
        if ($null -ne $result) { return $result }
        Start-Sleep -Milliseconds 10
    } while ($timer.Elapsed.TotalSeconds -lt 30)
    throw "Timed out waiting for $Description"
}

function Find-Control($Window, [string] $Name) {
    $condition = [Windows.Automation.PropertyCondition]::new($element::NameProperty, $Name)
    return $Window.FindFirst($scope::Descendants, $condition)
}

function Get-ClickablePoint($Window, [string] $Name) {
    return Wait-Until {
        $control = Find-Control $Window $Name
        if ($control) {
            try {
                $position = [System.Windows.Point]::new(0, 0)
                if ($control.TryGetClickablePoint([ref]$position)) { return $position }
                $control.SetFocus()
            } catch [Windows.Automation.ElementNotAvailableException] {
                # The book list can refresh while its database queries finish.
            }
        }
    } "the clickable '$Name' link"
}

function Find-DecodedPreview($Window) {
    $text = [Windows.Automation.PropertyCondition]::new($element::ControlTypeProperty, [Windows.Automation.ControlType]::Text)
    foreach ($control in $Window.FindAll($scope::Descendants, $text)) {
        $value = $control.Current.Name
        if ($value.Length -eq 300007 -and $value.StartsWith('跨引擎的正文') -and $value.EndsWith('尾')) { return $true }
    }
}

function Invoke-Install([string] $File, [string] $Directory, [string] $Executable) {
    $process = Start-Process -FilePath $File -ArgumentList "/S /D=$Directory" -PassThru -Wait
    if ($process.ExitCode -ne 0) { throw "$File returned $($process.ExitCode)" }
    $installed = (Resolve-Path (Join-Path $Directory $Executable)).Path
    Get-Process -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $installed } | Stop-Process
    return $installed
}

function Measure-Memory([int] $RootId) {
    $processes = Get-CimInstance Win32_Process
    $ids = [Collections.Generic.HashSet[int]]::new()
    [void] $ids.Add($RootId)
    do {
        $before = $ids.Count
        foreach ($process in $processes) {
            if ($ids.Contains($process.ParentProcessId)) { [void] $ids.Add($process.ProcessId) }
        }
    } while ($before -ne $ids.Count)
    $tree = $processes | Where-Object { $ids.Contains($_.ProcessId) }
    return @{
        processes = $ids.Count
        workingSetBytes = [long] ($tree | Measure-Object WorkingSetSize -Sum).Sum
        privateBytes = [long] ($tree | Measure-Object PrivatePageCount -Sum).Sum
    }
}

function Measure-Launch([string] $File) {
    Write-Host "Measuring $File"
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $app = Start-Process -FilePath $File -PassThru
    try {
        $window = Wait-Until {
            $app.Refresh()
            if ($app.HasExited) { throw "$File exited at startup" }
            if ($app.MainWindowHandle -ne 0) {
                $view = $element::FromHandle($app.MainWindowHandle)
                if (Find-Control $view '最近项目') { return $view }
            }
        } 'the library homepage'
        $startup = $timer.Elapsed.TotalMilliseconds
        Start-Sleep -Seconds 3
        $memory = Measure-Memory $app.Id
        $writing = Find-Control $window '写作'
        if (!$writing) { throw 'The writing link was not found' }
        $invoke = $writing.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
        $timer.Restart()
        $invoke.Invoke()
        $null = Wait-Until { Find-Control $window '导入' } 'the writing shelf import control'
        $writingMs = $timer.Elapsed.TotalMilliseconds
        [void] [BenchmarkWindowInput]::SetForegroundWindow($app.MainWindowHandle)
        $work = Get-ClickablePoint $window '查看 旧库手稿'
        $timer.Restart()
        if (![BenchmarkWindowInput]::Click([int]$work.X, [int]$work.Y)) { throw 'The desktop cursor could not open the work' }
        $point = Get-ClickablePoint $window '查看原文 旧库手稿'
        if (![BenchmarkWindowInput]::Click([int]$point.X, [int]$point.Y)) { throw 'The desktop cursor could not click the original manuscript' }
        $null = Wait-Until { Find-Control $window '文件预览' } 'the manuscript preview section'
        $null = Wait-Until { Find-DecodedPreview $window } 'the decoded UTF-8 preview of the 300 kB manuscript'
        return @{
            homepageMs = [math]::Round($startup, 1)
            openWritingMs = [math]::Round($writingMs, 1)
            readManuscriptMs = [math]::Round($timer.Elapsed.TotalMilliseconds, 1)
            idle = $memory
        }
    } catch {
        $app.Refresh()
        if (!$app.HasExited -and $app.MainWindowHandle -ne 0) {
            $current = $element::FromHandle($app.MainWindowHandle)
            $names = $current.FindAll($scope::Descendants, [Windows.Automation.Condition]::TrueCondition) |
                ForEach-Object { $_.Current.Name } | Where-Object { $_ } |
                ForEach-Object { $_.Substring(0, [math]::Min($_.Length, 72)) } | Select-Object -Last 24
            Write-Host "Window $($app.MainWindowTitle) controls: $($names -join ' · ')"
        }
        throw
    } finally {
        if (!$app.HasExited) {
            [void] $app.CloseMainWindow()
            if (!$app.WaitForExit(15000)) {
                Stop-Process -Id $app.Id -Force
                throw "$File did not exit after closing its window"
            }
        }
    }
}

function Measure-Directory([string] $Directory) {
    return [long] (Get-ChildItem $Directory -Force -File -Recurse | Measure-Object Length -Sum).Sum
}

$baseline = Join-Path $OutputDirectory 'electron-0.32.0.exe'
$candidate = Join-Path $OutputDirectory 'tauri-offline.exe'
$bootstrapper = Join-Path $OutputDirectory 'tauri-bootstrapper.exe'

$report = [ordered] @{
    runner = $env:RUNNER_OS
    os = (Get-CimInstance Win32_OperatingSystem).Caption
    cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name
    logicalProcessors = [Environment]::ProcessorCount
    memoryBytes = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
    packages = @{
        tauriOfflineBytes = (Get-Item $candidate).Length
        tauriBootstrapperBytes = (Get-Item $bootstrapper).Length
    }
    installedBytes = @{}
    samples = @{ electron = @(); tauri = @() }
    complete = $false
}
$reportFile = Join-Path $OutputDirectory 'windows-release-results.json'
try {
    Get-ElectronBaseline $baseline
    $report.packages.electronBytes = (Get-Item $baseline).Length
    $electronDirectory = Join-Path $OutputDirectory 'Electron'
    $tauriDirectory = Join-Path $OutputDirectory 'Tauri'
    $thinDirectory = Join-Path $OutputDirectory 'Tauri bootstrapper'
    $env:NEW_WORLD_DISABLE_INTRO = '1'
    node --input-type=module -e "import { settings } from './tests/tauri/native.mjs'; import { seedElectron, exportElectron } from './tests/tauri/migration.mjs'; await settings(process.env.APPDATA); await seedElectron(process.env.APPDATA); await exportElectron(process.env.APPDATA)"
    if ($LASTEXITCODE -ne 0) { throw 'Unable to prepare the benchmark library' }
    $electron = Invoke-Install $baseline $electronDirectory 'New World.exe'
    $tauri = Invoke-Install $candidate $tauriDirectory 'new-world.exe'
    node --input-type=module -e "import { settings } from './tests/tauri/native.mjs'; await settings(process.env.APPDATA)"
    if ($LASTEXITCODE -ne 0) { throw 'Unable to apply the same settings to both installations' }
    $report.installedBytes.electron = Measure-Directory $electronDirectory
    $report.installedBytes.tauri = Measure-Directory $tauriDirectory
    $null = Measure-Launch $electron
    $null = Measure-Launch $tauri

    for ($round = 0; $round -lt 5; $round++) {
        $order = if ($round % 2) { @('tauri', 'electron') } else { @('electron', 'tauri') }
        foreach ($name in $order) {
            $file = if ($name -eq 'electron') { $electron } else { $tauri }
            $report.samples[$name] += Measure-Launch $file
        }
    }
    $null = Invoke-Install $bootstrapper $thinDirectory 'new-world.exe'
    $report.installedBytes.tauriBootstrapper = Measure-Directory $thinDirectory
    $report.complete = $true
} finally {
    $report | ConvertTo-Json -Depth 6 | Set-Content $reportFile -Encoding utf8
    Get-Content $reportFile
}
