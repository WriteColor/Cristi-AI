using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.IO;
using System.Threading;

namespace CristiAI.Vision
{
    class Program
    {
        [DllImport("user32.dll", SetLastError = true)]
        static extern bool SetProcessDPIAware();

        [DllImport("user32.dll", SetLastError = true)]
        static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll")]
        static extern IntPtr GetDesktopWindow();

        [DllImport("user32.dll")]
        static extern IntPtr GetWindowDC(IntPtr hWnd);

        [DllImport("user32.dll")]
        static extern IntPtr ReleaseDC(IntPtr hWnd, IntPtr hDC);

        [DllImport("gdi32.dll")]
        static extern bool BitBlt(IntPtr hObject, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hObjectSource, int nXSrc, int nYSrc, int dwRop);

        [DllImport("user32.dll")]
        static extern int GetSystemMetrics(int smIndex);

        const int SRCCOPY = 0x00CC0020;
        const int SM_XVIRTUALSCREEN = 76;
        const int SM_YVIRTUALSCREEN = 77;
        const int SM_CXVIRTUALSCREEN = 78;
        const int SM_CYVIRTUALSCREEN = 79;
        const int SM_CXSCREEN = 0;
        const int SM_CYSCREEN = 1;

        // Context pointer for Per-Monitor V2 DPI awareness (-4)
        private static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

        // Magic bytes for robust packet synchronization on continuous stream
        private const byte MAGIC_BYTE_1 = 0xAA;
        private const byte MAGIC_BYTE_2 = 0x55;

        private static volatile bool isPaused = false;
        private static volatile bool isRunning = true;
        private static int targetFps = 1;

        // Hash / signature for screen change detection
        private static byte[] lastThumbnail = null;

        static void Main(string[] args)
        {
            Console.OutputEncoding = System.Text.Encoding.UTF8;
            // Declare Per-Monitor V2 DPI awareness so Windows never blurs or miscalculates multi-monitor coordinates
            try
            {
                if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))
                {
                    SetProcessDPIAware();
                }
            }
            catch
            {
                try { SetProcessDPIAware(); } catch { }
            }

            bool once = false;
            foreach (string arg in args)
            {
                if (arg.Equals("--once", StringComparison.OrdinalIgnoreCase))
                {
                    once = true;
                }
                else if (arg.StartsWith("--fps="))
                {
                    int parsed;
                    if (int.TryParse(arg.Substring(6), out parsed) && parsed > 0 && parsed <= 10)
                    {
                        targetFps = parsed;
                    }
                }
            }

            if (once)
            {
                // Immediate on-demand frame in this exact millisecond without stale caching
                byte[] jpeg = CaptureScreenJpeg(1280, 720, 70L, false);
                if (jpeg != null)
                {
                    Console.Write(Convert.ToBase64String(jpeg));
                }
                return;
            }

            Console.Error.WriteLine("[CristiScreenCapturer] Starting continuous stream at " + targetFps + " FPS...");

            Thread inputThread = new Thread(StdinListener);
            inputThread.IsBackground = true;
            inputThread.Start();

            Stream stdout = Console.OpenStandardOutput();
            int delayMs = 1000 / targetFps;

            while (isRunning)
            {
                try
                {
                    if (!isPaused)
                    {
                        // In continuous streaming mode, skip identical frames to protect token budget
                        byte[] jpeg = CaptureScreenJpeg(1280, 720, 70L, true);
                        if (jpeg != null && jpeg.Length > 0)
                        {
                            byte[] header = new byte[6];
                            header[0] = MAGIC_BYTE_1;
                            header[1] = MAGIC_BYTE_2;
                            byte[] lenBytes = BitConverter.GetBytes(jpeg.Length);
                            Buffer.BlockCopy(lenBytes, 0, header, 2, 4);
                            stdout.Write(header, 0, 6);
                            stdout.Write(jpeg, 0, jpeg.Length);
                            stdout.Flush();
                        }
                    }

                    Thread.Sleep(delayMs);
                }
                catch
                {
                    break;
                }
            }
        }

        private static void StdinListener()
        {
            Stream stdin = Console.OpenStandardInput();
            StreamReader reader = new StreamReader(stdin);

            while (isRunning)
            {
                string line = reader.ReadLine();
                if (line == null)
                {
                    isRunning = false;
                    break;
                }

                line = line.Trim().ToUpperInvariant();
                if (line == "PAUSE")
                {
                    isPaused = true;
                    Console.Error.WriteLine("[CristiScreenCapturer] Streaming paused.");
                }
                else if (line == "RESUME")
                {
                    isPaused = false;
                    lastThumbnail = null; // Force fresh frame immediately
                    Console.Error.WriteLine("[CristiScreenCapturer] Streaming resumed.");
                }
                else if (line == "QUIT")
                {
                    isRunning = false;
                    break;
                }
            }
        }

        public static byte[] CaptureScreenJpeg(int maxTargetWidth, int maxTargetHeight, long quality, bool checkDifferences)
        {
            IntPtr hDesktop = GetDesktopWindow();
            IntPtr hdcSrc = GetWindowDC(hDesktop);

            if (hdcSrc == IntPtr.Zero) return null;

            try
            {
                int left = GetSystemMetrics(SM_XVIRTUALSCREEN);
                int top = GetSystemMetrics(SM_YVIRTUALSCREEN);
                int width = GetSystemMetrics(SM_CXVIRTUALSCREEN);
                int height = GetSystemMetrics(SM_CYVIRTUALSCREEN);

                if (width <= 0 || height <= 0)
                {
                    left = 0;
                    top = 0;
                    width = GetSystemMetrics(SM_CXSCREEN);
                    height = GetSystemMetrics(SM_CYSCREEN);
                }

                if (width <= 0 || height <= 0) return null;

                using (Bitmap srcBmp = new Bitmap(width, height))
                {
                    using (Graphics g = Graphics.FromImage(srcBmp))
                    {
                        IntPtr hdcDest = g.GetHdc();
                        try
                        {
                            BitBlt(hdcDest, 0, 0, width, height, hdcSrc, left, top, SRCCOPY);
                        }
                        finally
                        {
                            g.ReleaseHdc(hdcDest);
                        }
                    }

                    // Check for changes using a tiny 16x16 thumbnail (only in continuous stream mode)
                    if (checkDifferences)
                    {
                        byte[] currentThumb = ComputeThumbnail(srcBmp, 16, 16);
                        if (lastThumbnail != null && !HasVisualDifference(lastThumbnail, currentThumb, 25))
                        {
                            // Screen has not changed significantly, skip frame to save Gemini token quota
                            return null;
                        }
                        lastThumbnail = currentThumb;
                    }

                    // Scaled dimensions keeping aspect ratio
                    int targetWidth = width;
                    int targetHeight = height;

                    if (width > maxTargetWidth || height > maxTargetHeight)
                    {
                        float ratioX = (float)maxTargetWidth / width;
                        float ratioY = (float)maxTargetHeight / height;
                        float ratio = Math.Min(ratioX, ratioY);
                        targetWidth = Math.Max(1, (int)(width * ratio));
                        targetHeight = Math.Max(1, (int)(height * ratio));
                    }

                    Bitmap finalBmp = srcBmp;
                    bool needDispose = false;

                    if (targetWidth != width || targetHeight != height)
                    {
                        finalBmp = new Bitmap(targetWidth, targetHeight);
                        needDispose = true;
                        using (Graphics gScale = Graphics.FromImage(finalBmp))
                        {
                            gScale.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.Bilinear;
                            gScale.DrawImage(srcBmp, 0, 0, targetWidth, targetHeight);
                        }
                    }

                    try
                    {
                        using (MemoryStream ms = new MemoryStream())
                        {
                            ImageCodecInfo jpegCodec = null;
                            foreach (ImageCodecInfo codec in ImageCodecInfo.GetImageEncoders())
                            {
                                if (codec.FormatDescription == "JPEG")
                                {
                                    jpegCodec = codec;
                                    break;
                                }
                            }

                            if (jpegCodec != null)
                            {
                                EncoderParameters ep = new EncoderParameters(1);
                                ep.Param[0] = new EncoderParameter(Encoder.Quality, quality);
                                finalBmp.Save(ms, jpegCodec, ep);
                            }
                            else
                            {
                                finalBmp.Save(ms, ImageFormat.Jpeg);
                            }

                            return ms.ToArray();
                        }
                    }
                    finally
                    {
                        if (needDispose) finalBmp.Dispose();
                    }
                }
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[CristiScreenCapturer] Capture error: " + ex.Message);
                return null;
            }
            finally
            {
                if (hdcSrc != IntPtr.Zero)
                {
                    ReleaseDC(hDesktop, hdcSrc);
                }
            }
        }

        private static byte[] ComputeThumbnail(Bitmap src, int w, int h)
        {
            byte[] thumb = new byte[w * h];
            using (Bitmap small = new Bitmap(w, h))
            {
                using (Graphics g = Graphics.FromImage(small))
                {
                    g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.NearestNeighbor;
                    g.DrawImage(src, 0, 0, w, h);
                }

                for (int y = 0; y < h; y++)
                {
                    for (int x = 0; x < w; x++)
                    {
                        Color c = small.GetPixel(x, y);
                        thumb[y * w + x] = (byte)((c.R * 299 + c.G * 587 + c.B * 114) / 1000);
                    }
                }
            }
            return thumb;
        }

        private static bool HasVisualDifference(byte[] a, byte[] b, int thresholdDiff)
        {
            if (a == null || b == null || a.Length != b.Length) return true;
            long diffSum = 0;
            for (int i = 0; i < a.Length; i++)
            {
                diffSum += Math.Abs(a[i] - b[i]);
            }
            double avgDiff = (double)diffSum / a.Length;
            return avgDiff > thresholdDiff;
        }
    }
}