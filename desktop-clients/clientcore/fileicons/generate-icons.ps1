<#
  RTX5 file icon generator (reproducible).
  Renders the same 32-unit standalone heraldic shield geometry as src/assets/file-icons/*.svg
  with GDI+ (AntiAlias/HighQuality) at each Windows icon size and writes multi-size .ico files
  (16, 20, 24, 32, 48, 64 as 32-bit BGRA DIB, 256 as PNG).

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

public static class Rtx5ShieldIcons
{
    static Color C(string hex) { return ColorTranslator.FromHtml(hex); }
    static Color CA(string hex, int alpha) { var c = C(hex); return Color.FromArgb(alpha, c.R, c.G, c.B); }

    static GraphicsPath ShieldOuter(float dx, float dy)
    {
        var p = new GraphicsPath();
        p.AddBezier(16f + dx, 1.8f + dy, 20.8f + dx, 1.8f + dy, 25.4f + dx, 3.1f + dy, 28.0f + dx, 4.7f + dy);
        p.AddBezier(28.0f + dx, 4.7f + dy, 28.8f + dx, 5.2f + dy, 29.2f + dx, 5.9f + dy, 29.2f + dx, 6.8f + dy);
        p.AddLine(29.2f + dx, 6.8f + dy, 29.2f + dx, 15.0f + dy);
        p.AddBezier(29.2f + dx, 15.0f + dy, 29.2f + dx, 22.6f + dy, 23.0f + dx, 27.5f + dy, 16.8f + dx, 30.0f + dy);
        p.AddBezier(16.8f + dx, 30.0f + dy, 16.3f + dx, 30.2f + dy, 15.7f + dx, 30.2f + dy, 15.2f + dx, 30.0f + dy);
        p.AddBezier(15.2f + dx, 30.0f + dy, 9.0f + dx, 27.5f + dy, 2.8f + dx, 22.6f + dy, 2.8f + dx, 15.0f + dy);
        p.AddLine(2.8f + dx, 15.0f + dy, 2.8f + dx, 6.8f + dy);
        p.AddBezier(2.8f + dx, 6.8f + dy, 2.8f + dx, 5.9f + dy, 3.2f + dx, 5.2f + dy, 4.0f + dx, 4.7f + dy);
        p.AddBezier(4.0f + dx, 4.7f + dy, 6.6f + dx, 3.1f + dy, 11.2f + dx, 1.8f + dy, 16f + dx, 1.8f + dy);
        p.CloseFigure();
        return p;
    }

    static GraphicsPath ShieldInner()
    {
        var p = new GraphicsPath();
        p.AddBezier(16f, 3.3f, 20.2f, 3.3f, 24.4f, 4.4f, 26.8f, 5.9f);
        p.AddBezier(26.8f, 5.9f, 27.4f, 6.2f, 27.7f, 6.8f, 27.7f, 7.4f);
        p.AddLine(27.7f, 7.4f, 27.7f, 14.9f);
        p.AddBezier(27.7f, 14.9f, 27.7f, 21.6f, 22.2f, 26.0f, 16.5f, 28.4f);
        p.AddBezier(16.5f, 28.4f, 16.2f, 28.5f, 15.8f, 28.5f, 15.5f, 28.4f);
        p.AddBezier(15.5f, 28.4f, 9.8f, 26.0f, 4.3f, 21.6f, 4.3f, 14.9f);
        p.AddLine(4.3f, 14.9f, 4.3f, 7.4f);
        p.AddBezier(4.3f, 7.4f, 4.3f, 6.8f, 4.6f, 6.2f, 5.2f, 5.9f);
        p.AddBezier(5.2f, 5.9f, 7.6f, 4.4f, 11.8f, 3.3f, 16f, 3.3f);
        p.CloseFigure();
        return p;
    }

    static GraphicsPath ShieldGloss()
    {
        var p = new GraphicsPath();
        p.AddBezier(16f, 3.4f, 20.0f, 3.4f, 24.0f, 4.5f, 26.4f, 5.9f);
        p.AddBezier(26.4f, 5.9f, 26.9f, 6.2f, 27.3f, 6.7f, 27.4f, 7.3f);
        p.AddLine(27.4f, 7.3f, 27.4f, 11.5f);
        p.AddBezier(27.4f, 11.5f, 22.6f, 13.8f, 13.0f, 15.2f, 4.6f, 14.2f);
        p.AddLine(4.6f, 14.2f, 4.6f, 7.3f);
        p.AddBezier(4.6f, 7.3f, 4.7f, 6.7f, 5.1f, 6.2f, 5.6f, 5.9f);
        p.AddBezier(5.6f, 5.9f, 8.0f, 4.5f, 12.0f, 3.4f, 16f, 3.4f);
        p.CloseFigure();
        return p;
    }

    static GraphicsPath GearRing(float cx, float cy, float rOut, float rIn, float rHole)
    {
        var p = new GraphicsPath();
        p.FillMode = FillMode.Alternate;
        for (int k = 0; k < 6; k++)
        {
            double a0 = (k * 60.0 - 14.0) * Math.PI / 180.0;
            double a1 = (k * 60.0 - 8.5) * Math.PI / 180.0;
            double a2 = (k * 60.0 + 8.5) * Math.PI / 180.0;
            double a3 = (k * 60.0 + 14.0) * Math.PI / 180.0;
            var p0 = new PointF(cx + (float)(rIn * Math.Cos(a0)), cy + (float)(rIn * Math.Sin(a0)));
            var p1 = new PointF(cx + (float)(rOut * Math.Cos(a1)), cy + (float)(rOut * Math.Sin(a1)));
            var p2 = new PointF(cx + (float)(rOut * Math.Cos(a2)), cy + (float)(rOut * Math.Sin(a2)));
            var p3 = new PointF(cx + (float)(rIn * Math.Cos(a3)), cy + (float)(rIn * Math.Sin(a3)));
            p.AddLine(p0, p1);
            p.AddLine(p1, p2);
            p.AddLine(p2, p3);
            p.AddArc(cx - rIn, cy - rIn, rIn * 2f, rIn * 2f, (float)(k * 60.0 + 14.0), 32.0f);
        }
        p.CloseFigure();
        p.AddEllipse(cx - rHole, cy - rHole, rHole * 2f, rHole * 2f);
        return p;
    }

    static GraphicsPath LightningBolt(float dx, float dy)
    {
        var p = new GraphicsPath();
        p.AddPolygon(new[]
        {
            new PointF(17.5f + dx, 7.2f + dy),
            new PointF(10.8f + dx, 16.2f + dy),
            new PointF(15.4f + dx, 16.2f + dy),
            new PointF(13.8f + dx, 24.0f + dy),
            new PointF(21.2f + dx, 14.3f + dy),
            new PointF(16.5f + dx, 14.3f + dy),
        });
        return p;
    }

    static Pen RoundPen(Color c, float w)
    {
        var pen = new Pen(c, w);
        pen.StartCap = LineCap.Round;
        pen.EndCap = LineCap.Round;
        pen.LineJoin = LineJoin.Round;
        return pen;
    }

    static void Poly(Graphics g, Pen pen, params float[] xy)
    {
        var pts = new PointF[xy.Length / 2];
        for (int i = 0; i < pts.Length; i++) pts[i] = new PointF(xy[2 * i], xy[2 * i + 1]);
        g.DrawLines(pen, pts);
    }

    static GraphicsPath RoundRect(float x, float y, float w, float h, float r)
    {
        var p = new GraphicsPath();
        float d = r * 2f;
        p.AddArc(x, y, d, d, 180, 90);
        p.AddArc(x + w - d, y, d, d, 270, 90);
        p.AddArc(x + w - d, y + h - d, d, d, 0, 90);
        p.AddArc(x, y + h - d, d, d, 90, 90);
        p.CloseFigure();
        return p;
    }

    // kind: expert | orrnn | indicator | strategy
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

        string top, mid, bottom, rim, border, shadowHex;
        switch (kind)
        {
            case "orrnn":
                top = "#fbbf24"; mid = "#f59e0b"; bottom = "#d97706";
                rim = "#fde68a"; border = "#92400e"; shadowHex = "#78350f";
                break;
            case "indicator":
                top = "#2dd4bf"; mid = "#14b8a6"; bottom = "#0f766e";
                rim = "#99f6e4"; border = "#115e59"; shadowHex = "#0f4c45";
                break;
            case "strategy":
                top = "#a78bfa"; mid = "#8b5cf6"; bottom = "#6d28d9";
                rim = "#ddd6fe"; border = "#4c1d95"; shadowHex = "#3b0764";
                break;
            default: // expert (.rx5)
                top = "#22c55e"; mid = "#16a34a"; bottom = "#15803d";
                rim = "#4ade80"; border = "#0f5132"; shadowHex = "#052e16";
                break;
        }

        // Subtle drop shadow so shield lifts cleanly on both light and dark surfaces
        using (var shadow = ShieldOuter(0f, 0.85f))
        using (var sb = new SolidBrush(Color.FromArgb(62, 0, 0, 0)))
        {
            g.FillPath(sb, shadow);
        }

        // Metallic shield body + crisp outer border
        using (var outer = ShieldOuter(0f, 0f))
        {
            using (var grad = new LinearGradientBrush(new PointF(4f, 2f), new PointF(28f, 30f), C(top), C(bottom)))
            {
                var blend = new ColorBlend(3);
                blend.Colors = new[] { C(top), C(mid), C(bottom) };
                blend.Positions = new[] { 0f, 0.52f, 1f };
                grad.InterpolationColors = blend;
                g.FillPath(grad, outer);
            }

            // Glossy upper sheen
            using (var gloss = ShieldGloss())
            using (var gb = new LinearGradientBrush(new PointF(16f, 3.2f), new PointF(16f, 15.2f), Color.FromArgb(74, 255, 255, 255), Color.FromArgb(4, 255, 255, 255)))
            {
                g.FillPath(gb, gloss);
            }

            // Bright metallic inner rim bevel
            using (var inner = ShieldInner())
            using (var rimPen = new Pen(CA(rim, 205), Math.Max(0.95f, 0.75f / s)))
            {
                rimPen.LineJoin = LineJoin.Round;
                g.DrawPath(rimPen, inner);
            }

            // Crisp dark outer edge so shield reads cleanly on light AND dark backgrounds
            using (var edgePen = new Pen(C(border), Math.Max(1.15f, 0.9f / s)))
            {
                edgePen.LineJoin = LineJoin.Round;
                g.DrawPath(edgePen, outer);
            }
        }

        // Inner emblem glyph (pure geometric vector, crisp at 16px..256px, zero text)
        float strokeW = size <= 16 ? 2.65f : 2.35f;
        var glyphShadow = CA(shadowHex, 95);

        if (kind == "orrnn")
        {
            using (var sp = RoundPen(glyphShadow, strokeW))
            {
                Poly(g, sp, 11.6f, 11.9f, 7.8f, 15.9f, 11.6f, 19.9f);
                Poly(g, sp, 20.4f, 11.9f, 24.2f, 15.9f, 20.4f, 19.9f);
                g.DrawLine(sp, 17.5f, 10.7f, 14.5f, 21.1f);
            }
            using (var wp = RoundPen(Color.White, strokeW))
            {
                Poly(g, wp, 11.6f, 11.2f, 7.8f, 15.2f, 11.6f, 19.2f);
                Poly(g, wp, 20.4f, 11.2f, 24.2f, 15.2f, 20.4f, 19.2f);
                g.DrawLine(wp, 17.5f, 10.0f, 14.5f, 20.4f);
            }
        }
        else if (kind == "indicator")
        {
            using (var basePen = RoundPen(Color.FromArgb(95, 255, 255, 255), 1.2f))
            {
                g.DrawLine(basePen, 7.8f, 16.0f, 24.2f, 16.0f);
            }
            using (var sp = RoundPen(glyphShadow, strokeW))
            {
                Poly(g, sp, 7.8f, 18.8f, 11.7f, 12.8f, 15.3f, 20.1f, 19.7f, 11.2f, 24.2f, 15.7f);
            }
            using (var wp = RoundPen(Color.White, strokeW))
            {
                Poly(g, wp, 7.8f, 18.1f, 11.7f, 12.1f, 15.3f, 19.4f, 19.7f, 10.5f, 24.2f, 15.0f);
            }
        }
        else if (kind == "strategy")
        {
            using (var sp = RoundPen(glyphShadow, strokeW))
            {
                Poly(g, sp, 8.2f, 21.1f, 13.4f, 15.7f, 16.6f, 18.7f, 23.0f, 11.5f);
                Poly(g, sp, 18.0f, 11.1f, 23.4f, 11.1f, 23.4f, 16.5f);
            }
            using (var wp = RoundPen(Color.White, strokeW))
            {
                Poly(g, wp, 8.2f, 20.4f, 13.4f, 15.0f, 16.6f, 18.0f, 23.0f, 10.8f);
                Poly(g, wp, 18.0f, 10.4f, 23.4f, 10.4f, 23.4f, 15.8f);
            }
        }
        else // expert: precision 6-tooth algorithmic gear + bright white lightning bolt
        {
            using (var gearShadow = GearRing(16f, 16.2f, 8.1f, 6.2f, 4.3f))
            using (var sb = new SolidBrush(glyphShadow))
            {
                g.FillPath(sb, gearShadow);
            }
            using (var gear = GearRing(16f, 15.5f, 8.1f, 6.2f, 4.3f))
            using (var gb = new SolidBrush(Color.FromArgb(204, 255, 255, 255)))
            {
                g.FillPath(gb, gear);
            }
            // Knock-out outline around lightning bolt so bolt separates sharply from the gear ring even at 16px
            using (var boltShadow = LightningBolt(0f, 0.7f))
            using (var sb = new SolidBrush(glyphShadow))
            {
                g.FillPath(sb, boltShadow);
            }
            using (var bolt = LightningBolt(0f, 0f))
            {
                using (var koPen = new Pen(C(bottom), 1.4f))
                {
                    koPen.LineJoin = LineJoin.Round;
                    g.DrawPath(koPen, bolt);
                }
                using (var wb = new SolidBrush(Color.White))
                {
                    g.FillPath(wb, bolt);
                }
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

    public static void Preview(string path)
    {
        string[] kinds = { "expert", "orrnn", "indicator", "strategy" };
        string[] labels = { ".rx5  Expert Advisor (RTX5 Program)", ".orrnn  Source File (RTX5 Source)", ".rx5  Indicator (Navigator)", ".rx5  Strategy (Navigator)" };
        int[] sizes = { 16, 32, 64, 128 };
        int labelW = 260, colGap = 40, rowH = 148, headH = 62, panelPad = 20;
        int colsW = 0; foreach (var s in sizes) colsW += s + colGap;
        int W = Math.Max(780, labelW + colsW + panelPad * 2);
        int panelH = headH + rowH * kinds.Length + panelPad;
        int explorerH = 260;
        int H = panelH * 2 + explorerH;

        using (var bmp = new Bitmap(W, H, PixelFormat.Format32bppArgb))
        using (var g = Graphics.FromImage(bmp))
        using (var font = new Font("Segoe UI", 9.5f))
        using (var small = new Font("Segoe UI", 8.5f))
        using (var bold = new Font("Segoe UI Semibold", 11f))
        {
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            string[] bgs = { "#1e1e1e", "#ffffff" };
            for (int p = 0; p < 2; p++)
            {
                int oy = p * panelH;
                var bg = C(bgs[p]);
                var fg = p == 0 ? C("#e8e8e8") : C("#1f1f1f");
                var dim = p == 0 ? C("#9c9c9c") : C("#666666");
                var rule = p == 0 ? C("#2e2e2e") : C("#e5e7eb");
                using (var b = new SolidBrush(bg)) g.FillRectangle(b, 0, oy, W, panelH);
                using (var tb = new SolidBrush(fg)) g.DrawString("RTX5 standalone shield icons on " + (p == 0 ? "dark (#1e1e1e)" : "light (#ffffff)"), bold, tb, panelPad, oy + 14);
                int cx = panelPad + labelW;
                using (var db = new SolidBrush(dim))
                    foreach (var s in sizes) { g.DrawString(s + " px", small, db, cx, oy + 40); cx += s + colGap; }
                for (int k = 0; k < kinds.Length; k++)
                {
                    int ry = oy + headH + k * rowH;
                    using (var rp = new Pen(rule, 1f)) g.DrawLine(rp, panelPad, ry, W - panelPad, ry);
                    using (var tb = new SolidBrush(fg)) g.DrawString(labels[k], font, tb, panelPad, ry + 128 / 2 - 4);
                    int x = panelPad + labelW;
                    foreach (var s in sizes)
                    {
                        using (var ic = Render(kinds[k], s)) g.DrawImageUnscaled(ic, x, ry + (128 - s) / 2 + 8);
                        x += s + colGap;
                    }
                }
            }

            // Windows 11 Explorer Details-row mockup on dark theme
            int ey = panelH * 2;
            using (var b = new SolidBrush(C("#191919"))) g.FillRectangle(b, 0, ey, W, explorerH);
            using (var sep = new Pen(C("#323232"), 1f)) g.DrawLine(sep, 0, ey, W, ey);
            using (var tb = new SolidBrush(C("#f3f3f3"))) g.DrawString("Windows Explorer — Dark Theme Details View (16 px)  |  Experts\\", bold, tb, panelPad, ey + 14);

            int tableX = panelPad, tableY = ey + 46, tableW = W - panelPad * 2;
            using (var box = RoundRect(tableX, tableY, tableW, explorerH - 64, 6f))
            {
                using (var bg = new SolidBrush(C("#202020"))) g.FillPath(bg, box);
                using (var bd = new Pen(C("#353535"), 1f)) g.DrawPath(bd, box);
            }

            int colName = tableX + 14;
            int colDate = tableX + 300;
            int colType = tableX + 470;
            int colSize = tableX + 630;
            int hdrY = tableY + 10;
            using (var db = new SolidBrush(C("#a0a0a0")))
            {
                g.DrawString("Name", small, db, colName + 22, hdrY);
                g.DrawString("Date modified", small, db, colDate, hdrY);
                g.DrawString("Type", small, db, colType, hdrY);
                g.DrawString("Size", small, db, colSize, hdrY);
            }
            using (var hp = new Pen(C("#303030"), 1f)) g.DrawLine(hp, tableX + 8, tableY + 32, tableX + tableW - 8, tableY + 32);

            string[][] rows = {
                new[] { "expert", "TrendHunter.rx5",     "11/26/2026 4:45 PM", "RTX5 Program", "18 KB" },
                new[] { "orrnn",  "TrendHunter.orrnn",   "11/26/2026 4:45 PM", "RTX5 Source",  "4 KB"  },
                new[] { "expert", "SMC_Breakout.rx5",    "11/26/2026 4:42 PM", "RTX5 Program", "14 KB" },
                new[] { "orrnn",  "SMC_Breakout.orrnn",  "11/26/2026 4:42 PM", "RTX5 Source",  "3 KB"  },
            };
            for (int r = 0; r < rows.Length; r++)
            {
                int ry = tableY + 38 + r * 36;
                if (r == 0)
                {
                    using (var sel = RoundRect(tableX + 6, ry - 4, tableW - 12, 30, 4f))
                    using (var sb = new SolidBrush(C("#2f3b4a"))) g.FillPath(sb, sel);
                }
                else if (r == 2)
                {
                    using (var hov = RoundRect(tableX + 6, ry - 4, tableW - 12, 30, 4f))
                    using (var hb = new SolidBrush(C("#282828"))) g.FillPath(hb, hov);
                }
                using (var ic = Render(rows[r][0], 16)) g.DrawImageUnscaled(ic, colName, ry + 3);
                using (var tb = new SolidBrush(C("#f0f0f0"))) g.DrawString(rows[r][1], font, tb, colName + 24, ry + 2);
                using (var db = new SolidBrush(C("#b0b0b0")))
                {
                    g.DrawString(rows[r][2], font, db, colDate, ry + 2);
                    g.DrawString(rows[r][3], font, db, colType, ry + 2);
                    g.DrawString(rows[r][4], font, db, colSize, ry + 2);
                }
            }

            bmp.Save(path, ImageFormat.Png);
        }
    }
}
'@
if (-not ('Rtx5ShieldIcons' -as [type])) {
  Add-Type -TypeDefinition $src -ReferencedAssemblies System.Drawing
}

$sizes = [int[]](16, 20, 24, 32, 48, 64, 256)
$orrnn = Join-Path $OutDir 'orrnn.ico'
$rx5 = Join-Path $OutDir 'rx5.ico'
$n1 = [Rtx5ShieldIcons]::WriteIco('orrnn', $orrnn, $sizes)
$n2 = [Rtx5ShieldIcons]::WriteIco('expert', $rx5, $sizes)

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
  [Rtx5ShieldIcons]::Preview($PreviewPath)
  Write-Output "Preview: $PreviewPath"
}
