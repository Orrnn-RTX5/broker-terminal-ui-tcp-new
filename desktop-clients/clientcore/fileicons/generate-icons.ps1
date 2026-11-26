<#
  RTX5 file icon generator (reproducible).
  Renders the same 32-unit geometry as src/assets/file-icons/*.svg with GDI+ (AntiAlias/HighQuality)
  at each Windows icon size and writes multi-size .ico files (16,20,24,32,48,64 as 32-bit BGRA DIB, 256 as PNG).

  Usage (from this folder or anywhere):
    powershell -ExecutionPolicy Bypass -File generate-icons.ps1 [-PreviewPath <png>]
#>
param(
  [string]$OutDir = $PSScriptRoot,
  [string]$PreviewPath = ''
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$src = @'
using System;
using System.IO;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;

public static class Rtx5Icons
{
    static Color C(string hex) { return ColorTranslator.FromHtml(hex); }

    static GraphicsPath Paper(float dx, float dy)
    {
        var p = new GraphicsPath();
        p.AddLine(7.5f + dx, 2.5f + dy, 19f + dx, 2.5f + dy);
        p.AddLine(19f + dx, 2.5f + dy, 25.5f + dx, 9f + dy);
        p.AddLine(25.5f + dx, 9f + dy, 25.5f + dx, 28f + dy);
        p.AddArc(22.5f + dx, 26.5f + dy, 3f, 3f, 0, 90);
        p.AddLine(24f + dx, 29.5f + dy, 7.5f + dx, 29.5f + dy);
        p.AddArc(6f + dx, 26.5f + dy, 3f, 3f, 90, 90);
        p.AddLine(6f + dx, 28f + dy, 6f + dx, 4f + dy);
        p.AddArc(6f + dx, 2.5f + dy, 3f, 3f, 180, 90);
        p.CloseFigure();
        return p;
    }

    static GraphicsPath Fold()
    {
        var p = new GraphicsPath();
        p.AddLine(19f, 2.5f, 19f, 7.5f);
        p.AddArc(19f, 6f, 3f, 3f, 180, -90);
        p.AddLine(20.5f, 9f, 25.5f, 9f);
        p.CloseFigure();
        return p;
    }

    static GraphicsPath RoundRect(float x, float y, float w, float h, float r)
    {
        var p = new GraphicsPath();
        float d = r * 2;
        p.AddArc(x, y, d, d, 180, 90);
        p.AddArc(x + w - d, y, d, d, 270, 90);
        p.AddArc(x + w - d, y + h - d, d, d, 0, 90);
        p.AddArc(x, y + h - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    static Pen RoundPen(Color c, float w)
    {
        var pen = new Pen(c, w);
        pen.StartCap = LineCap.Round; pen.EndCap = LineCap.Round; pen.LineJoin = LineJoin.Round;
        return pen;
    }

    static void Lines(Graphics g, Pen pen, float[][] segs)
    {
        foreach (var s in segs) g.DrawLine(pen, s[0], s[1], s[2], s[3]);
    }

    static void Poly(Graphics g, Pen pen, params float[] xy)
    {
        var pts = new PointF[xy.Length / 2];
        for (int i = 0; i < pts.Length; i++) pts[i] = new PointF(xy[2 * i], xy[2 * i + 1]);
        g.DrawLines(pen, pts);
    }

    // kind: orrnn | expert | indicator | strategy | blank
    public static void Draw(Graphics g, string kind, float x, float y, int size)
    {
        var state = g.Save();
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
        g.CompositingQuality = CompositingQuality.HighQuality;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.TranslateTransform(x, y);
        float s = size / 32f;
        g.ScaleTransform(s, s);
        // keep hairlines >= ~0.9px at small sizes so the paper edge stays crisp
        float edge = Math.Max(1f, 0.9f / s);

        using (var shadow = Paper(0.5f, 0.9f))
        using (var b = new SolidBrush(Color.FromArgb(41, 0, 0, 0))) g.FillPath(b, shadow);
        using (var paper = Paper(0, 0))
        {
            using (var b = new LinearGradientBrush(new PointF(0, 2.5f), new PointF(0, 29.5f), C("#ffffff"), C("#eceff3"))) g.FillPath(b, paper);
            using (var pen = new Pen(C("#8b939e"), edge)) { pen.LineJoin = LineJoin.Round; g.DrawPath(pen, paper); }
        }
        using (var fold = Fold())
        {
            using (var b = new LinearGradientBrush(new PointF(19f, 2.5f), new PointF(25.5f, 9f), C("#f6f7f9"), C("#d3d8df"))) g.FillPath(b, fold);
            using (var pen = new Pen(C("#8b939e"), edge)) { pen.LineJoin = LineJoin.Round; g.DrawPath(pen, fold); }
        }
        if (kind == "blank") { g.Restore(state); return; }

        if (kind == "orrnn")
            using (var pen = RoundPen(C("#9aa3ad"), 1.6f))
                Lines(g, pen, new[] { new[] { 9.5f, 8.5f, 16.5f, 8.5f }, new[] { 9.5f, 12f, 21.5f, 12f }, new[] { 18.5f, 16f, 22.5f, 16f }, new[] { 18.5f, 19.5f, 22f, 19.5f }, new[] { 18.5f, 23f, 23f, 23f } });
        else
            using (var pen = RoundPen(C("#c3c9d0"), 1.6f))
                Lines(g, pen, new[] { new[] { 9.5f, 8.5f, 16.5f, 8.5f }, new[] { 9.5f, 12f, 21.5f, 12f }, new[] { 18.5f, 16f, 22.5f, 16f }, new[] { 18.5f, 19.5f, 22.5f, 19.5f } });

        string top, bottom, border;
        switch (kind)
        {
            case "orrnn": top = "#f7b733"; bottom = "#e08a00"; border = "#b06a00"; break;
            case "indicator": top = "#1fb5a3"; bottom = "#0d7f73"; border = "#0a5f56"; break;
            case "strategy": top = "#9a6bf0"; bottom = "#6a3fc8"; border = "#4f2d99"; break;
            default: top = "#2f7de1"; bottom = "#1e5aa8"; border = "#17457f"; break;
        }
        using (var badge = RoundRect(1.5f, 15.5f, 15f, 15f, 3.2f))
        {
            using (var b = new LinearGradientBrush(new PointF(0, 15.5f), new PointF(0, 30.5f), C(top), C(bottom))) g.FillPath(b, badge);
            using (var pen = new Pen(C(border), Math.Max(0.8f, 0.7f / s))) g.DrawPath(pen, badge);
        }

        var white = Color.White;
        using (var pen = RoundPen(white, 1.6f))
        using (var wb = new SolidBrush(white))
        {
            if (kind == "orrnn")
            {
                Poly(g, pen, 6.5f, 19.8f, 4.6f, 23f, 6.5f, 26.2f);
                Poly(g, pen, 11.5f, 19.8f, 13.4f, 23f, 11.5f, 26.2f);
                g.DrawLine(pen, 9.9f, 19.4f, 8.1f, 26.6f);
            }
            else if (kind == "indicator")
            {
                using (var axis = RoundPen(Color.FromArgb(153, 255, 255, 255), 1f)) Poly(g, axis, 4.4f, 18.6f, 4.4f, 27.2f, 13.8f, 27.2f);
                Poly(g, pen, 5.6f, 25.2f, 8f, 22f, 10.2f, 23.8f, 13.4f, 19.4f);
            }
            else if (kind == "strategy")
            {
                Poly(g, pen, 4.6f, 26.6f, 8.2f, 22.9f, 10.2f, 24.9f, 13.6f, 20.7f);
                Poly(g, pen, 10.6f, 20.3f, 13.8f, 20.3f, 13.8f, 23.5f);
            }
            else
            {
                using (var ant = RoundPen(white, 1.2f)) g.DrawLine(ant, 9f, 20.6f, 9f, 18.8f);
                g.FillEllipse(wb, 9f - 0.95f, 18.4f - 0.95f, 1.9f, 1.9f);
                using (var e1 = RoundRect(4.2f, 22.4f, 1.3f, 2.4f, 0.5f)) g.FillPath(wb, e1);
                using (var e2 = RoundRect(12.5f, 22.4f, 1.3f, 2.4f, 0.5f)) g.FillPath(wb, e2);
                using (var head = RoundRect(5.4f, 20.4f, 7.2f, 6.4f, 1.6f)) g.FillPath(wb, head);
                using (var eb = new SolidBrush(C(bottom)))
                {
                    g.FillEllipse(eb, 7.6f - 0.95f, 23.2f - 0.95f, 1.9f, 1.9f);
                    g.FillEllipse(eb, 10.4f - 0.95f, 23.2f - 0.95f, 1.9f, 1.9f);
                }
                using (var mouth = RoundPen(C(bottom), 0.8f)) g.DrawLine(mouth, 7.6f, 25.3f, 10.4f, 25.3f);
            }
        }
        g.Restore(state);
    }

    public static Bitmap Render(string kind, int size)
    {
        var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp)) { g.Clear(Color.Transparent); Draw(g, kind, 0, 0, size); }
        return bmp;
    }

    static byte[] Dib(Bitmap bmp)
    {
        int w = bmp.Width, h = bmp.Height;
        var ms = new MemoryStream();
        var bw = new BinaryWriter(ms);
        bw.Write(40); bw.Write(w); bw.Write(h * 2); bw.Write((short)1); bw.Write((short)32);
        bw.Write(0); bw.Write(0); bw.Write(0); bw.Write(0); bw.Write(0); bw.Write(0);
        var data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        var row = new byte[w * 4];
        for (int y = h - 1; y >= 0; y--)
        {
            System.Runtime.InteropServices.Marshal.Copy(IntPtr.Add(data.Scan0, y * data.Stride), row, 0, row.Length);
            bw.Write(row);
        }
        bmp.UnlockBits(data);
        int maskStride = ((w + 31) / 32) * 4;
        bw.Write(new byte[maskStride * h]);
        bw.Flush();
        return ms.ToArray();
    }

    public static int WriteIco(string kind, string path, int[] sizes)
    {
        var blobs = new List<byte[]>();
        foreach (var sz in sizes)
            using (var bmp = Render(kind, sz))
            {
                if (sz >= 256) { var ms = new MemoryStream(); bmp.Save(ms, ImageFormat.Png); blobs.Add(ms.ToArray()); }
                else blobs.Add(Dib(bmp));
            }
        using (var fs = File.Create(path))
        using (var bw = new BinaryWriter(fs))
        {
            bw.Write((short)0); bw.Write((short)1); bw.Write((short)sizes.Length);
            int offset = 6 + 16 * sizes.Length;
            for (int i = 0; i < sizes.Length; i++)
            {
                byte d = (byte)(sizes[i] >= 256 ? 0 : sizes[i]);
                bw.Write(d); bw.Write(d); bw.Write((byte)0); bw.Write((byte)0);
                bw.Write((short)1); bw.Write((short)32); bw.Write(blobs[i].Length); bw.Write(offset);
                offset += blobs[i].Length;
            }
            foreach (var b in blobs) bw.Write(b);
        }
        return sizes.Length;
    }

    public static void Preview(string path, Icon genericIcon)
    {
        string[] kinds = { "orrnn", "expert", "indicator", "strategy" };
        string[] labels = { ".orrnn  source", ".rx5  Expert Advisor", ".rx5  Indicator", ".rx5  Strategy" };
        int[] sizes = { 16, 32, 64, 128 };
        int labelW = 190, colGap = 36, rowH = 150, headH = 60, panelPad = 16;
        int colsW = 0; foreach (var s in sizes) colsW += s + colGap;
        int W = labelW + colsW + panelPad * 2;
        int panelH = headH + rowH * kinds.Length + panelPad;
        int beforeH = 190;
        int H = panelH * 2 + beforeH * 2;
        using (var bmp = new Bitmap(W, H, PixelFormat.Format32bppArgb))
        using (var g = Graphics.FromImage(bmp))
        using (var font = new Font("Segoe UI", 10f))
        using (var bold = new Font("Segoe UI Semibold", 11f))
        {
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            string[] bgs = { "#1e1e1e", "#ffffff" };
            for (int p = 0; p < 2; p++)
            {
                int oy = p * panelH;
                var bg = C(bgs[p]);
                var fg = p == 0 ? C("#e6e6e6") : C("#222222");
                var dim = p == 0 ? C("#9a9a9a") : C("#666666");
                using (var b = new SolidBrush(bg)) g.FillRectangle(b, 0, oy, W, panelH);
                using (var tb = new SolidBrush(fg)) g.DrawString("RTX5 file icons on " + (p == 0 ? "dark (#1e1e1e)" : "light (#ffffff)"), bold, tb, panelPad, oy + 12);
                int cx = panelPad + labelW;
                using (var db = new SolidBrush(dim))
                    foreach (var s in sizes) { g.DrawString(s + " px", font, db, cx, oy + 38); cx += s + colGap; }
                for (int k = 0; k < kinds.Length; k++)
                {
                    int ry = oy + headH + k * rowH;
                    using (var tb = new SolidBrush(fg)) g.DrawString(labels[k], font, tb, panelPad, ry + 128 / 2 - 4);
                    int x = panelPad + labelW;
                    foreach (var s in sizes)
                    {
                        using (var ic = Render(kinds[k], s)) g.DrawImageUnscaled(ic, x, ry + (128 - s) / 2 + 8);
                        x += s + colGap;
                    }
                }
            }
            // before vs after (Explorer-style tiles)
            for (int p = 0; p < 2; p++)
            {
                int oy = panelH * 2 + p * beforeH;
                var bg = C(bgs[p]);
                var fg = p == 0 ? C("#e6e6e6") : C("#222222");
                using (var b = new SolidBrush(bg)) g.FillRectangle(b, 0, oy, W, beforeH);
                using (var tb = new SolidBrush(fg))
                {
                    g.DrawString("Before vs after (Windows Explorer, 48 / 32 / 16 px)", bold, tb, panelPad, oy + 10);
                    string[] names = { "BEFORE  .orrnn", "BEFORE  .rx5", "AFTER  .orrnn", "AFTER  .rx5" };
                    for (int i = 0; i < 4; i++)
                    {
                        int x = panelPad + i * ((W - panelPad * 2) / 4);
                        int y = oy + 44;
                        if (i < 2)
                        {
                            if (genericIcon != null)
                            {
                                using (var i48 = new Icon(genericIcon, 48, 48)) g.DrawIcon(i48, new Rectangle(x, y, 48, 48));
                                using (var i32 = new Icon(genericIcon, 32, 32)) g.DrawIcon(i32, new Rectangle(x + 56, y + 16, 32, 32));
                                using (var i16 = new Icon(genericIcon, 16, 16)) g.DrawIcon(i16, new Rectangle(x + 96, y + 32, 16, 16));
                            }
                            else
                            {
                                Draw(g, "blank", x, y, 48); Draw(g, "blank", x + 56, y + 16, 32); Draw(g, "blank", x + 96, y + 32, 16);
                            }
                        }
                        else
                        {
                            string k = i == 2 ? "orrnn" : "expert";
                            using (var a = Render(k, 48)) g.DrawImageUnscaled(a, x, y);
                            using (var a = Render(k, 32)) g.DrawImageUnscaled(a, x + 56, y + 16);
                            using (var a = Render(k, 16)) g.DrawImageUnscaled(a, x + 96, y + 32);
                        }
                        g.DrawString(names[i], font, tb, x, y + 64);
                        g.DrawString(i < 2 ? "Unknown file" : (i == 2 ? "Script source" : "Compiled EA"), font, tb, x, y + 84);
                    }
                }
            }
            bmp.Save(path, ImageFormat.Png);
        }
    }
}
'@
if (-not ('Rtx5Icons' -as [type])) {
  Add-Type -TypeDefinition $src -ReferencedAssemblies System.Drawing
}

$sizes = [int[]](16, 20, 24, 32, 48, 64, 256)
$orrnn = Join-Path $OutDir 'orrnn.ico'
$rx5 = Join-Path $OutDir 'rx5.ico'
$n1 = [Rtx5Icons]::WriteIco('orrnn', $orrnn, $sizes)
$n2 = [Rtx5Icons]::WriteIco('expert', $rx5, $sizes)

# Validate: ICONDIR reserved=0, type=1, count == number of sizes
foreach ($f in @($orrnn, $rx5)) {
  $bytes = [IO.File]::ReadAllBytes($f)
  $reserved = [BitConverter]::ToUInt16($bytes, 0)
  $type = [BitConverter]::ToUInt16($bytes, 2)
  $count = [BitConverter]::ToUInt16($bytes, 4)
  if ($reserved -ne 0 -or $type -ne 1 -or $count -ne $sizes.Length) { throw "Invalid ICO header in $f (count=$count)" }
  $ico = New-Object System.Drawing.Icon($f, 256, 256)
  $ico.Dispose()
  Write-Output ("OK {0}  entries={1}  bytes={2}" -f $f, $count, $bytes.Length)
}

if ($PreviewPath) {
  $generic = $null
  try {
    $tmp = Join-Path $env:TEMP 'rtx5-generic-icon-probe.zzunknownext'
    Set-Content -Path $tmp -Value '' -NoNewline
    $generic = [System.Drawing.Icon]::ExtractAssociatedIcon($tmp)
    Remove-Item $tmp -ErrorAction SilentlyContinue
  } catch { $generic = $null }
  [Rtx5Icons]::Preview($PreviewPath, $generic)
  Write-Output "Preview: $PreviewPath"
}
