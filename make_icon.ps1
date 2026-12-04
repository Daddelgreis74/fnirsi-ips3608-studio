Add-Type -AssemblyName System.Drawing

$repo = "C:\Users\dadde\Documents\GitHub\fnirsi-ips3608-studio"
$pngPath = "$repo\assets\icon.png"
$icoPath = "$repo\build\icon.ico"
$assetsIcoPath = "$repo\assets\icon.ico"

if (-not (Test-Path $pngPath)) {
    throw "Master icon PNG not found: $pngPath"
}

$bmp = [System.Drawing.Bitmap]::FromFile($pngPath)

# Build multi-size Windows .ICO file directly in pure .NET (PNG-compressed entries)
function Convert-Bitmap-To-Ico($srcBmp, $destIcoPath) {
    $sizes = @(256, 128, 64, 48, 32, 16)
    $imagesData = @()

    foreach ($size in $sizes) {
        $resized = New-Object System.Drawing.Bitmap($size, $size)
        $rg = [System.Drawing.Graphics]::FromImage($resized)
        $rg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $rg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $rg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $rg.Clear([System.Drawing.Color]::Transparent)
        $rg.DrawImage($srcBmp, 0, 0, $size, $size)
        $rg.Dispose()

        $ms = New-Object System.IO.MemoryStream
        $resized.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $resized.Dispose()
        $imagesData += ,@($size, $ms.ToArray())
        $ms.Dispose()
    }

    $fs = [System.IO.File]::Create($destIcoPath)
    $bw = New-Object System.IO.BinaryWriter($fs)

    # ICONDIR structure (6 bytes)
    $bw.Write([uint16]0) # Reserved
    $bw.Write([uint16]1) # Type: 1 = Icon
    $bw.Write([uint16]$imagesData.Count) # Number of images

    # Compute offset after all ICONDIRENTRY structures
    $offset = 6 + ($imagesData.Count * 16)

    foreach ($item in $imagesData) {
        $sz = $item[0]
        $bytes = $item[1]
        $w = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
        $h = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }

        $bw.Write($w)                    # Width
        $bw.Write($h)                    # Height
        $bw.Write([byte]0)               # ColorCount
        $bw.Write([byte]0)               # Reserved
        $bw.Write([uint16]1)             # Planes
        $bw.Write([uint16]32)            # BitCount
        $bw.Write([uint32]$bytes.Length) # BytesInRes
        $bw.Write([uint32]$offset)       # ImageOffset

        $offset += $bytes.Length
    }

    foreach ($item in $imagesData) {
        $bw.Write($item[1])
    }

    $bw.Flush()
    $bw.Dispose()
    $fs.Dispose()
    Write-Host "Created multi-res .ICO at $destIcoPath"
}

Convert-Bitmap-To-Ico -srcBmp $bmp -destIcoPath $icoPath
Convert-Bitmap-To-Ico -srcBmp $bmp -destIcoPath $assetsIcoPath

$bmp.Dispose()
