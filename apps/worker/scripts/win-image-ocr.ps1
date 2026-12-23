param(
  [Parameter(Mandatory = $true)][string]$ImagePath,
  [string]$Language = "en-US"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and
    $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]

function Await-Operation {
  param($Operation, [Type]$ResultType)
  $method = $asTaskGeneric.MakeGenericMethod($ResultType)
  $task = $method.Invoke($null, @($Operation))
  $task.Wait(-1) | Out-Null
  return $task.Result
}

$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage(
  (New-Object Windows.Globalization.Language $Language)
)
if ($null -eq $engine) {
  [Console]::Error.WriteLine("OCR_ENGINE_UNAVAILABLE:" + $Language)
  exit 2
}

$file = Await-Operation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImagePath)) ([Windows.Storage.StorageFile])
$stream = Await-Operation ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
try {
  $decoder = Await-Operation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await-Operation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $result = Await-Operation ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
} finally {
  $stream.Dispose()
}

$lines = New-Object System.Collections.ArrayList
foreach ($line in $result.Lines) {
  $minX = [double]::MaxValue
  $minY = [double]::MaxValue
  $maxX = 0.0
  $maxY = 0.0
  foreach ($word in $line.Words) {
    $rect = $word.BoundingRect
    if ($rect.X -lt $minX) { $minX = $rect.X }
    if ($rect.Y -lt $minY) { $minY = $rect.Y }
    if (($rect.X + $rect.Width) -gt $maxX) { $maxX = $rect.X + $rect.Width }
    if (($rect.Y + $rect.Height) -gt $maxY) { $maxY = $rect.Y + $rect.Height }
  }
  [void]$lines.Add([pscustomobject]@{
      text   = $line.Text
      x      = [math]::Round($minX, 1)
      y      = [math]::Round($minY, 1)
      width  = [math]::Round(($maxX - $minX), 1)
      height = [math]::Round(($maxY - $minY), 1)
    })
}

$output = [pscustomobject]@{
  language = $Language
  lines    = @($lines)
}
[Console]::Out.WriteLine(($output | ConvertTo-Json -Depth 6 -Compress))
