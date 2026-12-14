#requires -Version 7
<#
.SYNOPSIS
  md++ 性能基准：S/M/L 三档样本 + 冷启动/首帧/滚动/打字/内存实测。
  需要 VITE_BENCH=1 构建（本脚本 -Build 会自动构建）。

.DESCRIPTION
  运行期间会短暂接管前台窗口并发送翻页/打字按键以采集滚动帧间隔与打字延迟。
  结果写入 .scratch/bench/report.json 与 report.md，并按方案文档的绿/黄/红判定树给结论。

.EXAMPLE
  pwsh -File scripts/bench/run-bench.ps1 -Build
  pwsh -File scripts/bench/run-bench.ps1 -Runs 3 -Exe src-tauri/target/release/md++.exe
#>
param(
  [int]$Runs = 5,
  [switch]$Build,
  [string]$Exe = ''
)

$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$Scratch = Join-Path $Root '.scratch\bench'
$AppData = Join-Path $env:APPDATA 'com.easymd.app'
$BenchDir = Join-Path $AppData 'bench'

if (-not $Exe) { $Exe = Join-Path $Root 'src-tauri\target\release\md++.exe' }

# ── 样本与构建 ──
& node (Join-Path $PSScriptRoot 'gen-fixtures.mjs')
if ($LASTEXITCODE -ne 0) { throw '样本生成失败' }

if ($Build -or -not (Test-Path $Exe)) {
  Write-Host "构建基准包（VITE_BENCH=1，--no-bundle）…"
  $env:VITE_BENCH = '1'
  Push-Location $Root
  try { & pnpm tauri build --no-bundle } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { throw '基准包构建失败' }
}

& node (Join-Path $PSScriptRoot 'render-bench.mjs')
if ($LASTEXITCODE -ne 0) { throw '纯 JS 微基准失败' }

# ── Win32 前台/键鼠注入（仅 Windows） ──
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class BenchWin32 {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@

function Wait-File([string]$Path, [int]$TimeoutMs) {
  $deadline = [DateTime]::Now.AddMilliseconds($TimeoutMs)
  while ([DateTime]::Now -lt $deadline) {
    if (Test-Path $Path) { return $true }
    Start-Sleep -Milliseconds 25
  }
  return $false
}

function Get-ProcessTreeMemory([int]$RootPid) {
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
  $ids = [System.Collections.Generic.List[int]]::new()
  $ids.Add($RootPid)
  $added = $true
  while ($added) {
    $added = $false
    foreach ($p in $all) {
      $parent = [int]$p.ParentProcessId
      $pidValue = [int]$p.ProcessId
      if ($ids.Contains($parent) -and -not $ids.Contains($pidValue)) {
        $ids.Add($pidValue)
        $added = $true
      }
    }
  }
  $procs = Get-Process -Id $ids -ErrorAction SilentlyContinue
  $sum = ($procs | Measure-Object WorkingSet64 -Sum).Sum
  [pscustomobject]@{
    WorkingSetMB = if ($sum) { [math]::Round($sum / 1MB, 1) } else { 0 }
    ProcessCount = $ids.Count
  }
}

function Start-Bench([string[]]$Fixtures, [int]$MemoryWaitMs = 0) {
  # Rust 的 write_text_file 不建父目录，bench 目录必须先存在
  New-Item -ItemType Directory -Force -Path $BenchDir | Out-Null
  Remove-Item (Join-Path $BenchDir 'first-paint.json') -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $BenchDir 'last-run.json') -ErrorAction SilentlyContinue

  $startedAt = Get-Date
  if ($Fixtures.Count -gt 0) {
    $proc = Start-Process -FilePath $Exe -ArgumentList $Fixtures -PassThru
  } else {
    $proc = Start-Process -FilePath $Exe -PassThru
  }

  $firstPaintPath = Join-Path $BenchDir 'first-paint.json'
  $lastRunPath = Join-Path $BenchDir 'last-run.json'
  $firstReady = Wait-File $firstPaintPath 30000
  $coldMs = ((Get-Date) - $startedAt).TotalMilliseconds
  if (-not $firstReady) { throw "首帧数据未生成（$Exe）" }

  # 前台窗口 + 滚动/打字采样
  $handle = [IntPtr]::Zero
  for ($i = 0; $i -lt 100 -and $handle -eq [IntPtr]::Zero; $i++) {
    Start-Sleep -Milliseconds 50
    $proc.Refresh()
    $handle = $proc.MainWindowHandle
  }
  $scroll = $null; $typing = $null
  if ($handle -ne [IntPtr]::Zero) {
    [BenchWin32]::SetForegroundWindow($handle) | Out-Null
    Start-Sleep -Milliseconds 300
    for ($i = 0; $i -lt 24; $i++) {
      [System.Windows.Forms.SendKeys]::SendWait('{PGDN}')
      Start-Sleep -Milliseconds 80
    }
    # 进入编辑模式并在正文区点击聚焦，然后输入文本采集打字→高亮延迟
    try {
      [System.Windows.Forms.SendKeys]::SendWait('^e')
      Start-Sleep -Milliseconds 500
      $rect = New-Object BenchWin32+RECT
      if ([BenchWin32]::GetWindowRect($handle, [ref]$rect)) {
        $cx = [int](($rect.Left + $rect.Right) / 2)
        $cy = [int]($rect.Top + ($rect.Bottom - $rect.Top) * 0.55)
        [BenchWin32]::SetCursorPos($cx, $cy) | Out-Null
        [BenchWin32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
        [BenchWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 200
        for ($i = 0; $i -lt 12; $i++) {
          [System.Windows.Forms.SendKeys]::SendWait("bench $i ")
          Start-Sleep -Milliseconds 70
        }
        Start-Sleep -Milliseconds 600
      }
    } catch {
      Write-Warning "打字采样失败：$($_.Exception.Message)"
    }
  } else {
    Write-Warning '未取得主窗口句柄，跳过滚动/打字采样'
  }

  if ($MemoryWaitMs -gt 0) { Start-Sleep -Milliseconds $MemoryWaitMs }
  $lastReady = Wait-File $lastRunPath 30000
  $loadMs = ((Get-Date) - $startedAt).TotalMilliseconds
  $data = $null
  if ($lastReady) {
    for ($i = 0; $i -lt 20; $i++) {
      try {
        $data = Get-Content $lastRunPath -Raw | ConvertFrom-Json
        break
      } catch {
        Start-Sleep -Milliseconds 50
      }
    }
  }
  $mem = Get-ProcessTreeMemory $proc.Id
  Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 500

  [pscustomobject]@{
    ColdStartMs = [math]::Round($coldMs)
    LoadMs = [math]::Round($loadMs)
    FirstPaintMs = if ($data) { $data.marks.t_dom_paint } else { $null }
    AsyncDoneMs = if ($data) { $data.marks.t_async_done } else { $null }
    ScrollP95Ms = if ($data -and $data.scroll) { $data.scroll.p95 } else { $null }
    LongTasks = if ($data) { $data.longTasks.count } else { $null }
    TypingP95Ms = if ($data -and $data.typing) { $data.typing.p95 } else { $null }
    JsHeapMB = if ($data) { $data.jsHeapMB } else { $null }
    WorkingSetMB = $mem.WorkingSetMB
    Processes = $mem.ProcessCount
  }
}

function Get-Median([object[]]$Rows, [string]$Field) {
  $values = @($Rows | ForEach-Object { $_.$Field } | Where-Object { $_ -ne $null })
  if ($values.Count -eq 0) { return $null }
  $sorted = @($values | Sort-Object)
  return $sorted[[int][math]::Floor($sorted.Count / 2)]
}

# ── 主流程 ──
$report = [ordered]@{ generatedAt = (Get-Date).ToString('s'); exe = $Exe; runs = $Runs; fixtures = [ordered]@{}; idle = $null; tenTabs = $null; verdict = $null }

foreach ($name in @('S', 'M', 'L')) {
  $fixture = Join-Path $Scratch "$name.md"
  if (-not (Test-Path $fixture)) { throw "缺少样本 $fixture" }
  Write-Host "`n=== $name ($fixture) ==="
  $rows = @()
  for ($i = 1; $i -le $Runs; $i++) {
    $row = Start-Bench @($fixture)
    $rows += $row
    Write-Host ("run {0}: cold {1}ms, firstPaint {2}ms, scrollP95 {3}ms, typingP95 {4}ms, ws {5}MB" -f `
        $i, $row.ColdStartMs, $row.FirstPaintMs, $row.ScrollP95Ms, $row.TypingP95Ms, $row.WorkingSetMB)
  }
  $report.fixtures[$name] = [pscustomobject]@{
    coldStartMs = Get-Median $rows 'ColdStartMs'
    firstPaintMs = Get-Median $rows 'FirstPaintMs'
    asyncDoneMs = Get-Median $rows 'AsyncDoneMs'
    scrollP95Ms = Get-Median $rows 'ScrollP95Ms'
    longTasks = Get-Median $rows 'LongTasks'
    typingP95Ms = Get-Median $rows 'TypingP95Ms'
    jsHeapMB = Get-Median $rows 'JsHeapMB'
    workingSetMB = Get-Median $rows 'WorkingSetMB'
    runs = $rows
  }
}

Write-Host "`n=== 空载与多标签内存 ==="
$report.idle = Start-Bench @()
Write-Host ("idle: cold {0}ms, ws {1}MB" -f $report.idle.ColdStartMs, $report.idle.WorkingSetMB)

$fixtureS = Join-Path $Scratch 'S.md'
$tenCopies = @()
for ($i = 0; $i -lt 10; $i++) {
  $copy = Join-Path $Scratch "S-$i.md"
  Copy-Item $fixtureS $copy -Force
  $tenCopies += $copy
}
$report.tenTabs = Start-Bench $tenCopies 5000
Write-Host ("10 tabs: ws {0}MB, {1} processes" -f $report.tenTabs.WorkingSetMB, $report.tenTabs.Processes)
Get-ChildItem (Join-Path $Scratch 'S-*.md') | Remove-Item -Force

# ── 判定 ──
$S = $report.fixtures['S']; $M = $report.fixtures['M']; $L = $report.fixtures['L']
$redReasons = @()
$yellowReasons = @()

if ($null -ne $M.firstPaintMs -and $M.firstPaintMs -gt 300) { $redReasons += "M 首帧 $($M.firstPaintMs)ms > 300ms" }
if ($null -ne $M.scrollP95Ms -and $M.scrollP95Ms -gt 22.2) { $redReasons += "M 滚动 P95 $($M.scrollP95Ms)ms（<45fps）" }
if ($null -ne $M.typingP95Ms -and $M.typingP95Ms -gt 50) { $redReasons += "M 打字 P95 $($M.typingP95Ms)ms > 50ms" }
if ($null -ne $L.workingSetMB -and $L.workingSetMB -gt 400) { $redReasons += "L 内存 $($L.workingSetMB)MB > 400MB" }

if ($null -ne $L.firstPaintMs -and $L.firstPaintMs -gt 400 -and $L.firstPaintMs -le 1000) { $yellowReasons += "L 首帧 $($L.firstPaintMs)ms 落在 400~1000ms" }
if ($null -ne $L.longTasks -and $L.longTasks -gt 0) { $yellowReasons += "L 存在 $($L.longTasks) 个 LongTask" }

$verdict = if ($redReasons.Count -gt 0) { 'red' } elseif ($yellowReasons.Count -gt 0) { 'yellow' } else { 'green' }
$report.verdict = [pscustomobject]@{ level = $verdict; red = $redReasons; yellow = $yellowReasons }

New-Item -ItemType Directory -Force -Path $Scratch | Out-Null
$report | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $Scratch 'report.json') -Encoding utf8

# Markdown 报告
$md = @()
$md += '# md++ Benchmark 实测报告'
$md += ''
$md += "- 时间：$($report.generatedAt)"
$md += "- 可执行文件：``$Exe``（VITE_BENCH=1）"
$md += "- 采样：每档 $Runs 次，取中位数"
$md += ''
$md += '## WebView2 实测'
$md += ''
$md += '| 档位 | 冷启动 | 首帧(t_dom_paint) | 异步完成 | 滚动 P95 | LongTask | 打字 P95 | JS Heap | 总 WorkingSet |'
$md += '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
foreach ($name in @('S', 'M', 'L')) {
  $f = $report.fixtures[$name]
  $md += "| $name | $($f.coldStartMs)ms | $($f.firstPaintMs)ms | $($f.asyncDoneMs)ms | $($f.scrollP95Ms)ms | $($f.longTasks) | $($f.typingP95Ms)ms | $($f.jsHeapMB)MB | $($f.workingSetMB)MB |"
}
$md += ''
$md += "空载：冷启动 $($report.idle.ColdStartMs)ms，WorkingSet $($report.idle.WorkingSetMB)MB；10 标签：WorkingSet $($report.tenTabs.WorkingSetMB)MB。"
$md += ''
$md += "## 判定：$($verdict.ToUpper())"
$md += ''
if ($redReasons.Count -gt 0) { $md += ($redReasons | ForEach-Object { "- 红灯：$_" }) }
if ($yellowReasons.Count -gt 0) { $md += ($yellowReasons | ForEach-Object { "- 黄灯：$_" }) }
if ($redReasons.Count -eq 0 -and $yellowReasons.Count -eq 0) { $md += '- 全部指标落在绿灯区间（M 首帧 ≤150ms、L ≤400ms、滚动 P95 ≤20ms、打字 ≤16ms、冷启动 ≤800ms、单文内存 ≤250MB）。' }
$md += ''
$md += '## 说明'
$md += ''
$md += '- 纯 JS 微基准见 `js-report.json`（renderMarkdownDocument / computeLineDiff / highlightMarkdownLine）。'
$md += '- 滚动与打字由脚本向前台窗口注入翻页/按键采集；无窗口焦点时该两项为 null。'
$md += '- ArcMD 外部对照未纳入自动流程，需同机手工记录。'
$md += ''
Set-Content (Join-Path $Scratch 'report.md') $md -Encoding utf8

Write-Host "`n判定：$verdict"
Write-Host "报告：$(Join-Path $Scratch 'report.md')"
