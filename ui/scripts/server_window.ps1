<#
.SYNOPSIS
Runs the AI Job Search server with no console and shows a small window that says it is running.

.DESCRIPTION
start.ps1 starts this hidden. It starts the server with its log in profile/server.log, then shows a window with the
app's icon: whether AI Job Search is running, its address, Open and Stop. The window starts minimized, so a taskbar
button with the icon says the app is on. Closing the window or pressing Stop stops the server. When the server stops
by itself, the window says so and offers the log.
#>
param(
  [Parameter(Mandatory = $true)][string]$Bun,
  [int]$Port = 5180,
  [ValidateSet('en', 'ar')][string]$Lang = 'en'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

$ui = Split-Path $PSScriptRoot -Parent
$repo = Split-Path $ui -Parent
$url = "http://localhost:$Port/?lang=$Lang"
$log = Join-Path $repo 'profile\server.log'
New-Item -ItemType Directory -Force -Path (Split-Path $log) | Out-Null

$text = @{
  en = @{
    starting = 'AI Job Search is starting...'; running = 'AI Job Search is running'; stopped = 'AI Job Search has stopped'
    address = "Open it in your browser at localhost:$Port"; hint = 'Closing this window stops AI Job Search.'
    stoppedHint = 'It stopped by itself. The log may say why.'
    open = 'Open AI Job Search'; stop = 'Stop'; close = 'Close'; showLog = 'Show log'
  }
  ar = @{
    starting = 'جارٍ تشغيل AI Job Search...'; running = 'AI Job Search يعمل الآن'; stopped = 'توقف AI Job Search'
    address = "افتحه في المتصفح على localhost:$Port"; hint = 'إغلاق هذه النافذة يوقف AI Job Search.'
    stoppedHint = 'توقف من تلقاء نفسه. قد يوضح السجل السبب.'
    open = 'افتح AI Job Search'; stop = 'إيقاف'; close = 'إغلاق'; showLog = 'عرض السجل'
  }
}[$Lang]

# cmd.exe only to send the server's output to the log; CreateNoWindow keeps its console out of sight.
$info = New-Object Diagnostics.ProcessStartInfo 'cmd.exe'
$info.Arguments = "/d /c `"`"$Bun`" server\serve.ts >> `"$log`" 2>&1`""
$info.WorkingDirectory = $ui
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.EnvironmentVariables['PORT'] = "$Port"
$server = [Diagnostics.Process]::Start($info)

function Stop-Server {
  if (-not $server.HasExited) { & taskkill.exe /T /F /PID $server.Id 2>&1 | Out-Null }
}

$font = New-Object Drawing.Font 'Segoe UI', 10
$form = New-Object Windows.Forms.Form
$form.Text = 'AI Job Search'
$form.Icon = New-Object Drawing.Icon (Join-Path $ui 'public\icon.ico')
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.StartPosition = 'CenterScreen'
$form.WindowState = 'Minimized'
$form.ClientSize = New-Object Drawing.Size 400, 168
$form.Font = $font
$form.BackColor = [Drawing.Color]::White
if ($Lang -eq 'ar') { $form.RightToLeft = 'Yes'; $form.RightToLeftLayout = $true }

$picture = New-Object Windows.Forms.PictureBox
$picture.Image = (New-Object Drawing.Icon (Join-Path $ui 'public\icon.ico'), 48, 48).ToBitmap()
$picture.SetBounds(20, 20, 48, 48)

$headline = New-Object Windows.Forms.Label
$headline.Font = New-Object Drawing.Font 'Segoe UI Semibold', 13
$headline.Text = $text.starting
$headline.SetBounds(84, 18, 300, 28)

$address = New-Object Windows.Forms.Label
$address.Text = $text.address
$address.ForeColor = [Drawing.Color]::FromArgb(70, 70, 70)
$address.SetBounds(84, 48, 300, 22)

$hint = New-Object Windows.Forms.Label
$hint.Text = $text.hint
$hint.ForeColor = [Drawing.Color]::FromArgb(110, 110, 110)
$hint.SetBounds(84, 72, 300, 22)

$open = New-Object Windows.Forms.Button
$open.Text = $text.open
$open.Enabled = $false
$open.SetBounds(84, 114, 170, 34)
$open.Add_Click({ if ($server.HasExited) { Start-Process notepad.exe $log } else { Start-Process $url } })

$stop = New-Object Windows.Forms.Button
$stop.Text = $text.stop
$stop.SetBounds(266, 114, 110, 34)
$stop.Add_Click({ $form.Close() })

$form.Controls.AddRange(@($picture, $headline, $address, $hint, $open, $stop))
$form.AcceptButton = $open

$ready = $false
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 1000
$timer.Add_Tick({
  if ($server.HasExited) {
    $timer.Stop()
    $headline.Text = $text.stopped
    $form.Text = $text.stopped
    $address.Visible = $false
    $hint.Text = $text.stoppedHint
    $open.Text = $text.showLog
    $open.Enabled = $true
    $stop.Text = $text.close
    $form.WindowState = 'Normal'
    $form.Activate()
    return
  }
  if (-not $ready) {
    try {
      $client = New-Object Net.Sockets.TcpClient
      $client.Connect('127.0.0.1', $Port)
      $client.Close()
      $script:ready = $true
      $headline.Text = $text.running
      $form.Text = $text.running
      $open.Enabled = $true
    } catch { }
  }
})
$form.Add_FormClosing({ $timer.Stop(); Stop-Server })
$timer.Start()

try {
  [Windows.Forms.Application]::Run($form)
} finally {
  Stop-Server
}
