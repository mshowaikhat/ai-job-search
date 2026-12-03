<#
.SYNOPSIS
Draws the AI Job Search icon and writes ui/public/icon.ico and favicon.ico.

.DESCRIPTION
The mark is a magnifier over two listing lines on a rounded square, the same geometry as ui/public/icon.svg (a 512
grid). The .ico holds PNG images from 16 to 256 px for the desktop shortcut, the server window and the browser tab.
Small sizes drop the listing lines and thicken the strokes so the magnifier still reads at 16 px. Run it again after
changing the mark; the output is the same for the same drawing.
#>
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$public = Join-Path (Split-Path $PSScriptRoot -Parent) 'public'

$ink = [Drawing.ColorTranslator]::FromHtml('#24405f')
$paper = [Drawing.ColorTranslator]::FromHtml('#f7f4ef')

function New-Mark([int]$size) {
  $bmp = New-Object Drawing.Bitmap $size, $size, ([Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([Drawing.Color]::Transparent)
  $k = $size / 512.0
  # Strokes grow as the icon shrinks, up to 1.5 times at 16 px.
  $bold = if ($size -ge 64) { 1.0 } else { 1.0 + 0.5 * (64 - $size) / 48 }

  $r = 112 * $k
  $bg = New-Object Drawing.Drawing2D.GraphicsPath
  $bg.AddArc(0, 0, 2 * $r, 2 * $r, 180, 90)
  $bg.AddArc($size - 2 * $r, 0, 2 * $r, 2 * $r, 270, 90)
  $bg.AddArc($size - 2 * $r, $size - 2 * $r, 2 * $r, 2 * $r, 0, 90)
  $bg.AddArc(0, $size - 2 * $r, 2 * $r, 2 * $r, 90, 90)
  $bg.CloseFigure()
  $g.FillPath((New-Object Drawing.SolidBrush $ink), $bg)

  $pen = New-Object Drawing.Pen $paper, (44 * $k * $bold)
  $g.DrawEllipse($pen, (228 - 112) * $k, (228 - 112) * $k, 224 * $k, 224 * $k)
  $handle = New-Object Drawing.Pen $paper, (52 * $k * $bold)
  $handle.StartCap = [Drawing.Drawing2D.LineCap]::Round
  $handle.EndCap = [Drawing.Drawing2D.LineCap]::Round
  $g.DrawLine($handle, 316 * $k, 316 * $k, 392 * $k, 392 * $k)
  if ($size -ge 48) {
    $line = New-Object Drawing.Pen $paper, (24 * $k)
    $line.StartCap = [Drawing.Drawing2D.LineCap]::Round
    $line.EndCap = [Drawing.Drawing2D.LineCap]::Round
    $g.DrawLine($line, 180 * $k, 206 * $k, 276 * $k, 206 * $k)
    $g.DrawLine($line, 180 * $k, 252 * $k, 248 * $k, 252 * $k)
  }
  $g.Dispose()
  $bmp
}

function Get-Png([int]$size) {
  $bmp = New-Mark $size
  $ms = New-Object IO.MemoryStream
  $bmp.Save($ms, [Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  , $ms.ToArray()
}

# A 32-bit bitmap image as an .ico holds it: a BITMAPINFOHEADER with twice the height, the BGRA rows bottom-up,
# then an all-zero AND mask (alpha does the work). .NET's Icon class, which the server window uses, misreads PNG
# images below 256 px, so only the 256 px image is PNG.
function Get-Dib([int]$size) {
  $bmp = New-Mark $size
  $ms = New-Object IO.MemoryStream
  $w = New-Object IO.BinaryWriter $ms
  $w.Write([uint32]40); $w.Write([int32]$size); $w.Write([int32]($size * 2)); $w.Write([uint16]1); $w.Write([uint16]32)
  $w.Write([uint32]0); $w.Write([uint32]0); $w.Write([int32]0); $w.Write([int32]0); $w.Write([uint32]0); $w.Write([uint32]0)
  for ($y = $size - 1; $y -ge 0; $y--) {
    for ($x = 0; $x -lt $size; $x++) {
      $c = $bmp.GetPixel($x, $y)
      $w.Write([byte]$c.B); $w.Write([byte]$c.G); $w.Write([byte]$c.R); $w.Write([byte]$c.A)
    }
  }
  $maskRow = [int]([math]::Ceiling($size / 32.0) * 4)
  $w.Write((New-Object byte[] ($maskRow * $size)))
  $w.Flush()
  $bmp.Dispose()
  , $ms.ToArray()
}

# An .ico is a 6-byte header, a 16-byte entry per image, then the images.
function Write-Ico([string]$name, [int[]]$sizes) {
  $images = foreach ($s in $sizes) { if ($s -ge 256) { , (Get-Png $s) } else { , (Get-Dib $s) } }
  $out = New-Object IO.MemoryStream
  $w = New-Object IO.BinaryWriter $out
  $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
  $offset = 6 + 16 * $sizes.Count
  for ($i = 0; $i -lt $sizes.Count; $i++) {
    $dim = if ($sizes[$i] -ge 256) { 0 } else { $sizes[$i] }
    $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
    $w.Write([uint16]1); $w.Write([uint16]32)
    $w.Write([uint32]$images[$i].Length); $w.Write([uint32]$offset)
    $offset += $images[$i].Length
  }
  foreach ($img in $images) { $w.Write($img) }
  $w.Flush()
  [IO.File]::WriteAllBytes((Join-Path $public $name), $out.ToArray())
}

Write-Ico 'icon.ico' @(16, 20, 24, 32, 40, 48, 64, 128, 256)
# The browser tab's icon, and what a browser finds at /favicon.ico (before this file, the app's HTML page).
Write-Ico 'favicon.ico' @(16, 24, 32, 48)
Write-Host "Wrote icon.ico and favicon.ico in $public"
