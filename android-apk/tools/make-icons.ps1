Add-Type -AssemblyName System.Drawing

$apkDir = Split-Path -Parent $PSScriptRoot
$outBase = Join-Path $apkDir 'res'

function New-RoundRect([System.Drawing.RectangleF]$rect, [float]$radius) {
    $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
    $d = $radius * 2
    $path.AddArc($rect.X, $rect.Y, $d, $d, 180, 90)
    $path.AddArc($rect.Right - $d, $rect.Y, $d, $d, 270, 90)
    $path.AddArc($rect.Right - $d, $rect.Bottom - $d, $d, $d, 0, 90)
    $path.AddArc($rect.X, $rect.Bottom - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

$S = 512
$bmp = [System.Drawing.Bitmap]::new($S, $S)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.Clear([System.Drawing.Color]::Transparent)

# خلفية متدرجة
$bgRect = [System.Drawing.RectangleF]::new(0, 0, $S, $S)
$bgPath = New-RoundRect $bgRect 96
$bgBrush = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
    $bgRect,
    [System.Drawing.Color]::FromArgb(255, 7, 11, 20),
    [System.Drawing.Color]::FromArgb(255, 14, 30, 48),
    45.0)
$g.FillPath($bgBrush, $bgPath)

# هالة زرقاء/بنفسجية
$glowRect = [System.Drawing.RectangleF]::new(30, 24, $S - 60, $S - 48)
$glowPath = [System.Drawing.Drawing2D.GraphicsPath]::new()
$glowPath.AddEllipse($glowRect)
$glowBrush = [System.Drawing.Drawing2D.PathGradientBrush]::new($glowPath)
$glowBrush.CenterColor = [System.Drawing.Color]::FromArgb(60, 0, 229, 255)
$glowBrush.SurroundColors = [System.Drawing.Color[]]@([System.Drawing.Color]::FromArgb(0, 139, 92, 246))
$g.FillPath($glowBrush, $glowPath)

# أعمدة المبيعات
$barW = 62
$gap = 34
$baseY = 400
$heights = @(118, 188, 258)
$colors = @(
    [System.Drawing.Color]::FromArgb(255, 0, 229, 255),
    [System.Drawing.Color]::FromArgb(255, 0, 168, 232),
    [System.Drawing.Color]::FromArgb(255, 139, 92, 246)
)
$totalW = (3 * $barW) + (2 * $gap)
$startX = ($S - $totalW) / 2
for ($i = 0; $i -lt 3; $i++) {
    $h = $heights[$i]
    $x = $startX + ($i * ($barW + $gap))
    $rect = [System.Drawing.RectangleF]::new($x, ($baseY - $h), $barW, $h)
    $path = New-RoundRect $rect 16
    $lgb = [System.Drawing.Drawing2D.LinearGradientBrush]::new(
        $rect,
        $colors[$i],
        [System.Drawing.Color]::FromArgb(215, 255, 255, 255),
        90.0)
    $g.FillPath($lgb, $path)
    $lgb.Dispose()
    $path.Dispose()
}

# خط اتجاه صاعد
$pen = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(240, 255, 255, 255), 16)
$pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$points = [System.Drawing.PointF[]]@(
    [System.Drawing.PointF]::new(96, 306),
    [System.Drawing.PointF]::new(196, 222),
    [System.Drawing.PointF]::new(292, 268),
    [System.Drawing.PointF]::new(412, 152)
)
$g.DrawLines($pen, $points)
$pen.Dispose()

# سهم النهاية
$arrow = [System.Drawing.Drawing2D.GraphicsPath]::new()
$arrow.AddPolygon([System.Drawing.PointF[]]@(
    [System.Drawing.PointF]::new(420, 126),
    [System.Drawing.PointF]::new(432, 200),
    [System.Drawing.PointF]::new(364, 168)
))
$arrowBrush = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(240, 255, 255, 255))
$g.FillPath($arrowBrush, $arrow)
$arrowBrush.Dispose()
$arrow.Dispose()

$g.Dispose()
$bgBrush.Dispose()
$bgPath.Dispose()
$glowBrush.Dispose()
$glowPath.Dispose()

$densities = @{
    'mipmap-mdpi'    = 48
    'mipmap-hdpi'    = 72
    'mipmap-xhdpi'   = 96
    'mipmap-xxhdpi'  = 144
    'mipmap-xxxhdpi' = 192
}

foreach ($key in $densities.Keys) {
    $dir = Join-Path $outBase $key
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $size = $densities[$key]
    $resized = [System.Drawing.Bitmap]::new($size, $size)
    $rg = [System.Drawing.Graphics]::FromImage($resized)
    $rg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $rg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $rg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $rg.DrawImage($bmp, 0, 0, $size, $size)
    $rg.Dispose()
    $resized.Save((Join-Path $dir 'ic_launcher.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    $resized.Dispose()
}

$www = Join-Path $apkDir 'www'
foreach ($size in @(192, 512)) {
    $resized = [System.Drawing.Bitmap]::new($size, $size)
    $rg = [System.Drawing.Graphics]::FromImage($resized)
    $rg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $rg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $rg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $rg.DrawImage($bmp, 0, 0, $size, $size)
    $rg.Dispose()
    $resized.Save((Join-Path $www ("icon-$size.png")), [System.Drawing.Imaging.ImageFormat]::Png)
    $resized.Dispose()
}

$bmp.Dispose()
Write-Host "OK: icons generated"
