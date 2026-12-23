param(
  [Parameter(Mandatory = $true)][string]$OutPath
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$bitmap = New-Object System.Drawing.Bitmap 1200, 720
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.Clear([System.Drawing.Color]::White)
$graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit

$titleFont = New-Object System.Drawing.Font("Arial", 34, [System.Drawing.FontStyle]::Bold)
$lineFont = New-Object System.Drawing.Font("Arial", 30, [System.Drawing.FontStyle]::Bold)
$brush = [System.Drawing.Brushes]::Black
$graphics.DrawString("BUILDING A - FLOOR DIRECTORY", $titleFont, $brush, 40, 32)
$graphics.DrawString("Building use: Residential", $lineFont, $brush, 40, 140)
$graphics.DrawString("Floors: 8", $lineFont, $brush, 40, 260)
$graphics.DrawString("Floor height: 3.0 m", $lineFont, $brush, 40, 380)
$graphics.DrawString("DEMO_MOCK synthetic signage", $titleFont, $brush, 40, 520)

$graphics.Dispose()
$bitmap.Save($OutPath, [System.Drawing.Imaging.ImageFormat]::Png)
$bitmap.Dispose()
