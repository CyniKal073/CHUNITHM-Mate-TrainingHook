param(
    [string]$Root = ""
)

# External training panel for the injected training_probe_v1.js.
#
# The injected script writes training_panel_state.txt (visible/run/paused/
# rate/armed) and this window mirrors it.  Buttons append commands to
# training_panel_cmd.txt; the injected script polls that file.  The window is
# topmost but WS_EX_NOACTIVATE, so the game keeps foreground focus and F8
# (polled inside the game process) always sees the game as foreground.

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($Root)) {
    $Root = $PSScriptRoot
}

$statePath = Join-Path $Root "training_panel_state.txt"
$cmdPath = Join-Path $Root "training_panel_cmd.txt"
$stopPath = Join-Path $Root "training_panel.stop"

# One panel per machine/session.
$mutex = New-Object System.Threading.Mutex($false, "Local\ChuniTrainingPanelV1")
# A previous panel can still be alive for up to 30 s after its probe stops
# (ghost detection).  Wait for it to go away instead of losing the race and
# leaving the new session without a panel.
$acquired = $false
$mutexDeadline = [DateTime]::Now.AddSeconds(40)
while ([DateTime]::Now -lt $mutexDeadline) {
    if ($mutex.WaitOne(500)) {
        $acquired = $true
        break
    }
}
if (-not $acquired) {
    exit 0
}

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TrainingPanelWin32 {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct MONITORINFO {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string lpClassName, string lpWindowName);
    [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr hWnd, uint dwFlags);
    [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr hMonitor, ref MONITORINFO lpmi);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
}
'@

[TrainingPanelWin32]::SetProcessDPIAware() | Out-Null

if (Test-Path -LiteralPath $stopPath) {
    Remove-Item -LiteralPath $stopPath -Force
}

# A fresh command log keeps sequence numbers small.
[System.IO.File]::WriteAllText($cmdPath, "")

$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Training Panel"
        Width="392" SizeToContent="Height"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        ShowInTaskbar="False" ShowActivated="False" Topmost="True"
        ResizeMode="NoResize" Visibility="Hidden">
  <Border Background="#E81A1F27" CornerRadius="16"
          BorderBrush="#3DFFFFFF" BorderThickness="1" Padding="20,16,20,14">
    <StackPanel>
      <DockPanel>
        <TextBlock Text="训练模式" FontSize="19" FontWeight="SemiBold"
                   Foreground="#F2FFFFFF" DockPanel.Dock="Left"/>
        <TextBlock x:Name="StateText" Text="未连接" FontSize="12"
                   Foreground="#FF8A94A6" HorizontalAlignment="Right"
                   VerticalAlignment="Center"/>
      </DockPanel>
      <TextBlock x:Name="InfoText" Text="等待演奏" FontSize="13"
                 Foreground="#FFB9C4D4" Margin="0,10,0,0" TextWrapping="Wrap"/>
      <Grid Margin="0,14,0,0">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="10"/>
          <ColumnDefinition Width="*"/>
        </Grid.ColumnDefinitions>
        <Button x:Name="PauseButton" Grid.Column="0" Content="暂停演奏"
                Height="44" FontSize="14" Cursor="Hand"
                Background="#FF2B3445" Foreground="#FFF2F6FC"
                BorderBrush="#FF3C485C" BorderThickness="1"/>
        <Button x:Name="ResetButton" Grid.Column="2" Content="恢复 1.00×"
                Height="44" FontSize="14" Cursor="Hand"
                Background="#FF35415A" Foreground="#FFFFD48A"
                BorderBrush="#FF6B7F9E" BorderThickness="1"
                ToolTip="立即把演奏倍速恢复到 1.00×"/>
      </Grid>
      <Grid Margin="0,8,0,0">
        <Grid.ColumnDefinitions>
          <ColumnDefinition Width="*"/>
          <ColumnDefinition Width="10"/>
          <ColumnDefinition Width="*"/>
        </Grid.ColumnDefinitions>
        <Button x:Name="RateDownButton" Grid.Column="0" Content="− 0.05"
                Height="38" FontSize="13" Cursor="Hand"
                Background="#FF222A38" Foreground="#FFD7E0EC"
                BorderBrush="#FF333E50" BorderThickness="1"/>
        <Button x:Name="RateUpButton" Grid.Column="2" Content="+ 0.05"
                Height="38" FontSize="13" Cursor="Hand"
                Background="#FF222A38" Foreground="#FFD7E0EC"
                BorderBrush="#FF333E50" BorderThickness="1"/>
      </Grid>
      <TextBlock x:Name="FooterText"
                 Text="F8 显示/隐藏 · 本曲首次呼出即作废成绩"
                 FontSize="11" Foreground="#FF7D8798" Margin="0,12,0,0"
                 TextWrapping="Wrap"/>
    </StackPanel>
  </Border>
</Window>
'@

$window = [Windows.Markup.XamlReader]::Parse($xaml)
$stateText = $window.FindName("StateText")
$infoText = $window.FindName("InfoText")
$pauseButton = $window.FindName("PauseButton")
$resetButton = $window.FindName("ResetButton")
$rateDownButton = $window.FindName("RateDownButton")
$rateUpButton = $window.FindName("RateUpButton")

$script:seq = 0

function Send-PanelCommand {
    param([string]$Command, [double]$Value = 0)
    $script:seq += 1
    $valueText = $Value.ToString([System.Globalization.CultureInfo]::InvariantCulture)
    $line = "{0}|{1}|{2}" -f $script:seq, $Command, $valueText
    [System.IO.File]::AppendAllText($cmdPath, $line + "`r`n")
}

$pauseButton.Add_Click({ Send-PanelCommand "pause" 0 })
$rateDownButton.Add_Click({ Send-PanelCommand "rate" -0.05 })
$rateUpButton.Add_Click({ Send-PanelCommand "rate" 0.05 })
$resetButton.Add_Click({ Send-PanelCommand "rate_reset" 0 })

$window.Add_SourceInitialized({
    $helper = New-Object System.Windows.Interop.WindowInteropHelper($window)
    $handle = $helper.Handle
    $exStyle = [TrainingPanelWin32]::GetWindowLong($handle, -20)
    # WS_EX_NOACTIVATE (0x08000000) | WS_EX_TOOLWINDOW (0x80)
    [TrainingPanelWin32]::SetWindowLong(
        $handle, -20, ($exStyle -bor 0x08000000 -bor 0x00000080)
    ) | Out-Null
})

# The panel must follow the game's monitor and survive display-mode changes.
# The game output is a fixed 1920x1080, so players switch the desktop between
# 2560x1440 and 1920x1080; a position computed only once at startup can end up
# beyond the screen edge, where the window is "shown" but invisible.
function Get-PanelWorkArea {
    $game = [TrainingPanelWin32]::FindWindow("teaGfx DirectX Release", [NullString]::Value)
    if ($game -ne [IntPtr]::Zero) {
        $monitor = [TrainingPanelWin32]::MonitorFromWindow($game, 2)
        if ($monitor -ne [IntPtr]::Zero) {
            $info = New-Object TrainingPanelWin32+MONITORINFO
            $info.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf([type][TrainingPanelWin32+MONITORINFO])
            if ([TrainingPanelWin32]::GetMonitorInfo($monitor, [ref]$info)) {
                return [pscustomobject]@{
                    Left = $info.rcWork.Left
                    Top = $info.rcWork.Top
                    Right = $info.rcWork.Right
                    Bottom = $info.rcWork.Bottom
                    Pixels = $true
                }
            }
        }
    }
    $area = [System.Windows.SystemParameters]::WorkArea
    return [pscustomobject]@{
        Left = [int]$area.Left
        Top = [int]$area.Top
        Right = [int]$area.Right
        Bottom = [int]$area.Bottom
        Pixels = $false
    }
}

$script:panelAnchor = $null

function Set-PanelPlacement {
    $work = Get-PanelWorkArea
    $signature = "{0},{1},{2},{3}" -f $work.Left, $work.Top, $work.Right, $work.Bottom
    if ($signature -eq $script:panelAnchor) {
        return
    }
    $scaleX = 1.0
    $scaleY = 1.0
    if ($work.Pixels) {
        try {
            $dpi = [System.Windows.Media.VisualTreeHelper]::GetDpi($window)
            $scaleX = $dpi.DpiScaleX
            $scaleY = $dpi.DpiScaleY
        } catch {
            $scaleX = 1.0
            $scaleY = 1.0
        }
    }
    $left = ($work.Right / $scaleX) - 392 - 24
    $minLeft = ($work.Left / $scaleX) + 8
    if ($left -lt $minLeft) {
        $left = $minLeft
    }
    $window.Left = $left
    $window.Top = ($work.Top / $scaleY) + 96
    $script:panelAnchor = $signature
}

# Create the handle once (ShowActivated=False keeps the game focused), then
# let the state file decide visibility.
$window.Show()
$window.Hide()
Set-PanelPlacement

$script:shown = $false
$script:lastSeen = $null
$script:lastTick = [DateTime]::Now

$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(60)

$timer.Add_Tick({
    if (Test-Path -LiteralPath $stopPath) {
        $timer.Stop()
        $window.Close()
        [System.Windows.Threading.Dispatcher]::CurrentDispatcher.InvokeShutdown()
        return
    }

    $text = $null
    try {
        $text = [System.IO.File]::ReadAllText($statePath)
    } catch {
        $text = $null
    }

    $map = @{}
    if ($text) {
        foreach ($pair in ($text -split "\s+")) {
            $kv = $pair.Split("=", 2)
            if ($kv.Count -eq 2) {
                $map[$kv[0]] = $kv[1]
            }
        }
    }

    $nowMs = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
    $fresh = $false
    if ($map.ContainsKey("ts")) {
        $age = $nowMs - [int64]$map["ts"]
        $fresh = $age -ge 0 -and $age -lt 3500
    }
    if ($fresh) {
        $script:lastSeen = [DateTime]::Now
    } elseif ($null -ne $script:lastSeen -and
              ([DateTime]::Now - $script:lastSeen).TotalSeconds -gt 30) {
        # The injected script is gone; do not leave a ghost panel behind.
        $timer.Stop()
        $window.Close()
        [System.Windows.Threading.Dispatcher]::CurrentDispatcher.InvokeShutdown()
        return
    }

    $show = $fresh -and $map.ContainsKey("visible") -and $map["visible"] -eq "1"
    if ($show) {
        Set-PanelPlacement
        if (-not $script:shown) {
            $window.Show()
            $script:shown = $true
            # Keep the panel above the game even when the game window itself
            # carries WS_EX_TOPMOST; SWP_NOACTIVATE keeps game focus.
            $helper = New-Object System.Windows.Interop.WindowInteropHelper($window)
            [TrainingPanelWin32]::SetWindowPos(
                $helper.Handle, [IntPtr]::new(-1), 0, 0, 0, 0, 0x0013
            ) | Out-Null
        }
    } elseif ($script:shown) {
        $window.Hide()
        $script:shown = $false
    }

    if (-not $show) {
        return
    }

    $active = $map.ContainsKey("active") -and $map["active"] -eq "1"
    $running = $map.ContainsKey("running") -and $map["running"] -eq "1"
    $paused = $map.ContainsKey("paused") -and $map["paused"] -eq "1"
    $armed = $map.ContainsKey("armed") -and $map["armed"] -eq "1"
    $run = if ($map.ContainsKey("run")) { $map["run"] } else { "0" }
    $track = if ($map.ContainsKey("track")) { $map["track"] } else { $run }
    $attempt = if ($map.ContainsKey("attempt")) { $map["attempt"] } else { "1" }
    $rate = if ($map.ContainsKey("rate")) { $map["rate"] } else { "1.00" }

    if (-not $active) {
        $stateText.Text = "模组未连接"
        $infoText.Text = "等待注入..."
        $infoText.Foreground = "#FF8A94A6"
        $pauseButton.IsEnabled = $false
        $resetButton.IsEnabled = $false
        $rateDownButton.IsEnabled = $false
        $rateUpButton.IsEnabled = $false
        $pauseButton.Content = "暂停演奏"
        $resetButton.Content = "恢复 1.00×"
        return
    }

    $attemptNumber = 1
    [void][int]::TryParse($attempt, [ref]$attemptNumber)
    $trackText = if ($attemptNumber -gt 1) {
        "第 $track 首 · 第 $attemptNumber 次"
    } else {
        "第 $track 首"
    }
    $stateText.Text = "已连接 · $trackText · $rate×"
    $pauseButton.IsEnabled = $running
    $resetButton.IsEnabled = $running
    $rateDownButton.IsEnabled = $running
    $rateUpButton.IsEnabled = $running
    $resetButton.Content = "恢复 1.00×"

    if (-not $running) {
        $infoText.Text = "等待演奏 · 选曲或结算中"
        $infoText.Foreground = "#FF8A94A6"
        $pauseButton.Content = "暂停演奏"
        return
    }

    if ($armed) {
        $infoText.Text = "本曲成绩将作废（已触发训练）· 倍速 $rate×"
        $infoText.Foreground = "#FFFFB454"
    } else {
        $infoText.Text = "演奏中 · 尚未触发训练 · 倍速 $rate×"
        $infoText.Foreground = "#FF7FD6A4"
    }
    $pauseButton.Content = if ($paused) { "恢复演奏" } else { "暂停演奏" }
})

$timer.Start()

$window.Add_Closed({ $mutex.ReleaseMutex() })
[System.Windows.Threading.Dispatcher]::Run()
