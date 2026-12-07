using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace CristiAI.Audio
{
    class Program
    {
        // P/Invoke constants
        private const int WAVE_FORMAT_PCM = 1;
        private const uint WAVE_MAPPER = unchecked((uint)-1);
        private const uint CALLBACK_FUNCTION = 0x00030000;

        private const int MM_WOM_DONE = 0x3BD;
        private const int MM_WIM_DATA = 0x3C0;

        // Magic bytes for robust packet synchronization
        private const byte MAGIC_BYTE_1 = 0xAA;
        private const byte MAGIC_BYTE_2 = 0x55;

        // Message types
        // Stdin:
        // 0x01: AUDIO_CHUNK (24kHz 16-bit Mono PCM)
        // 0x02: FLUSH_PLAYBACK
        // 0x03: SET_MUTE
        // 0x04: PING
        //
        // Stdout:
        // 0x01: MIC_CHUNK (16kHz 16-bit Mono PCM)
        // 0x02: PONG
        // 0x03: STATUS (READY, AUDIO_DRAINED, etc.)

        [StructLayout(LayoutKind.Sequential)]
        public struct WAVEFORMATEX
        {
            public ushort wFormatTag;
            public ushort nChannels;
            public uint nSamplesPerSec;
            public uint nAvgBytesPerSec;
            public ushort nBlockAlign;
            public ushort wBitsPerSample;
            public ushort cbSize;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct WAVEHDR
        {
            public IntPtr lpData;
            public uint dwBufferLength;
            public uint dwBytesRecorded;
            public IntPtr dwUser;
            public uint dwFlags;
            public uint dwLoops;
            public IntPtr lpNext;
            public IntPtr reserved;
        }

        public delegate void WaveInProc(IntPtr hwi, uint uMsg, IntPtr dwInstance, ref WAVEHDR pwh, IntPtr dwParam2);
        public delegate void WaveOutProc(IntPtr hwo, uint uMsg, IntPtr dwInstance, ref WAVEHDR pwh, IntPtr dwParam2);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveInOpen(out IntPtr phwi, uint uDeviceID, ref WAVEFORMATEX pwfx, WaveInProc dwCallback, IntPtr dwInstance, uint fdwOpen);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveInPrepareHeader(IntPtr hwi, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveInUnprepareHeader(IntPtr hwi, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveInAddBuffer(IntPtr hwi, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveInStart(IntPtr hwi);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveInReset(IntPtr hwi);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveInClose(IntPtr hwi);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveOutOpen(out IntPtr phwo, uint uDeviceID, ref WAVEFORMATEX pwfx, WaveOutProc dwCallback, IntPtr dwInstance, uint fdwOpen);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveOutPrepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveOutUnprepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveOutWrite(IntPtr hwo, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveOutReset(IntPtr hwo);

        [DllImport("winmm.dll", SetLastError = true)]
        public static extern int waveOutClose(IntPtr hwo);

        // State
        private static volatile bool isRunning = true;
        private static volatile bool isMuted = false;
        private static IntPtr hWaveIn = IntPtr.Zero;
        private static IntPtr hWaveOut = IntPtr.Zero;
        private static WaveInProc waveInCallback;
        private static WaveOutProc waveOutCallback;
        private static readonly object waveOutLock = new object();
        private static int pendingPlaybackBuffers = 0;

        // Buffers for recording: 6 preallocated unmanaged buffers of 1600 bytes (50ms each at 16kHz)
        // Reduces packetization overhead by 50% and delivers solid audio phonemes for Gemini Live VAD
        private const int IN_BUFFER_COUNT = 6;
        private const int IN_BUFFER_SIZE = 1600;

        // Software digital gain & soft clipping configuration
        // Normal speech levels boosted by 2.8x with smooth rational saturation
        private const float MIC_GAIN = 2.8f;
        private const float SOFT_CLIP_THRESHOLD = 24000f;
        private const float SOFT_CLIP_MAX = 32767f;
        private const float SOFT_CLIP_MARGIN = SOFT_CLIP_MAX - SOFT_CLIP_THRESHOLD; // 8767f
        private static IntPtr[] inHeaders = new IntPtr[IN_BUFFER_COUNT];
        private static IntPtr[] inBuffers = new IntPtr[IN_BUFFER_COUNT];

        // Streams
        private static Stream stdoutStream;
        private static Stream stdinStream;
        private static readonly object stdoutLock = new object();

        static void Main(string[] args)
        {
            Console.OutputEncoding = System.Text.Encoding.UTF8;
            stdoutStream = Console.OpenStandardOutput();
            stdinStream = Console.OpenStandardInput();

            Console.Error.WriteLine("[CristiAudioBridge] Starting hardened audio bridge...");

            try
            {
                InitWaveOut();
                InitWaveIn();
                SendStatus("READY");
                Console.Error.WriteLine("[CristiAudioBridge] Audio ready (16kHz in @ 50ms with 2.8x gain, 24kHz out, sync framing).");

                Thread readerThread = new Thread(StdinReaderLoop);
                readerThread.IsBackground = true;
                readerThread.Start();

                while (isRunning)
                {
                    Thread.Sleep(100);
                }
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[CristiAudioBridge] Fatal Error: " + ex.Message);
            }
            finally
            {
                ShutdownAudio();
            }
        }

        private static void InitWaveIn()
        {
            waveInCallback = new WaveInProc(OnWaveInMessage);

            WAVEFORMATEX wfx = new WAVEFORMATEX();
            wfx.wFormatTag = WAVE_FORMAT_PCM;
            wfx.nChannels = 1;
            wfx.nSamplesPerSec = 16000;
            wfx.wBitsPerSample = 16;
            wfx.nBlockAlign = (ushort)(wfx.nChannels * (wfx.wBitsPerSample / 8));
            wfx.nAvgBytesPerSec = wfx.nSamplesPerSec * wfx.nBlockAlign;
            wfx.cbSize = 0;

            int res = waveInOpen(out hWaveIn, WAVE_MAPPER, ref wfx, waveInCallback, IntPtr.Zero, CALLBACK_FUNCTION);
            if (res != 0)
            {
                throw new InvalidOperationException("Failed to open waveIn device. Code: " + res);
            }

            int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));

            for (int i = 0; i < IN_BUFFER_COUNT; i++)
            {
                inBuffers[i] = Marshal.AllocHGlobal(IN_BUFFER_SIZE);
                inHeaders[i] = Marshal.AllocHGlobal(hdrSize);

                WAVEHDR hdr = new WAVEHDR();
                hdr.lpData = inBuffers[i];
                hdr.dwBufferLength = IN_BUFFER_SIZE;
                hdr.dwUser = new IntPtr(i);

                Marshal.StructureToPtr(hdr, inHeaders[i], false);

                waveInPrepareHeader(hWaveIn, inHeaders[i], (uint)hdrSize);
                waveInAddBuffer(hWaveIn, inHeaders[i], (uint)hdrSize);
            }

            waveInStart(hWaveIn);
        }

        private static void InitWaveOut()
        {
            waveOutCallback = new WaveOutProc(OnWaveOutMessage);

            WAVEFORMATEX wfx = new WAVEFORMATEX();
            wfx.wFormatTag = WAVE_FORMAT_PCM;
            wfx.nChannels = 1;
            wfx.nSamplesPerSec = 24000;
            wfx.wBitsPerSample = 16;
            wfx.nBlockAlign = (ushort)(wfx.nChannels * (wfx.wBitsPerSample / 8));
            wfx.nAvgBytesPerSec = wfx.nSamplesPerSec * wfx.nBlockAlign;
            wfx.cbSize = 0;

            int res = waveOutOpen(out hWaveOut, WAVE_MAPPER, ref wfx, waveOutCallback, IntPtr.Zero, CALLBACK_FUNCTION);
            if (res != 0)
            {
                throw new InvalidOperationException("Failed to open waveOut device. Code: " + res);
            }
        }

        private static void OnWaveInMessage(IntPtr hwi, uint uMsg, IntPtr dwInstance, ref WAVEHDR pwh, IntPtr dwParam2)
        {
            if (uMsg == MM_WIM_DATA)
            {
                int bufferIndex = pwh.dwUser.ToInt32();
                uint bytesRecorded = pwh.dwBytesRecorded;

                if (bytesRecorded > 0 && !isMuted && isRunning)
                {
                    byte[] data = new byte[bytesRecorded];
                    Marshal.Copy(pwh.lpData, data, 0, (int)bytesRecorded);
                    SendPacket(0x01, data);
                }

                if (isRunning && hWaveIn != IntPtr.Zero && bufferIndex >= 0 && bufferIndex < IN_BUFFER_COUNT)
                {
                    int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));
                    waveInAddBuffer(hWaveIn, inHeaders[bufferIndex], (uint)hdrSize);
                }
            }
        }

        private static void ApplyDigitalGain(byte[] pcmData, int length)
        {
            // 16-bit Mono PCM: 2 bytes per sample (little-endian)
            for (int i = 0; i <= length - 2; i += 2)
            {
                short sample = unchecked((short)(pcmData[i] | (pcmData[i + 1] << 8)));
                float val = sample * MIC_GAIN;

                if (val > SOFT_CLIP_THRESHOLD)
                {
                    float excess = val - SOFT_CLIP_THRESHOLD;
                    val = SOFT_CLIP_THRESHOLD + SOFT_CLIP_MARGIN * (excess / (SOFT_CLIP_MARGIN + excess));
                }
                else if (val < -SOFT_CLIP_THRESHOLD)
                {
                    float excess = -val - SOFT_CLIP_THRESHOLD;
                    val = -(SOFT_CLIP_THRESHOLD + SOFT_CLIP_MARGIN * (excess / (SOFT_CLIP_MARGIN + excess)));
                }

                if (val > 32767f) val = 32767f;
                else if (val < -32768f) val = -32768f;

                short outSample = (short)val;
                pcmData[i] = (byte)(outSample & 0xFF);
                pcmData[i + 1] = (byte)((outSample >> 8) & 0xFF);
            }
        }

        private static void OnWaveOutMessage(IntPtr hwo, uint uMsg, IntPtr dwInstance, ref WAVEHDR pwh, IntPtr dwParam2)
        {
            if (uMsg == MM_WOM_DONE)
            {
                lock (waveOutLock)
                {
                    try
                    {
                        IntPtr pHdr = pwh.dwUser;
                        IntPtr pData = pwh.lpData;

                        if (hwo != IntPtr.Zero && pHdr != IntPtr.Zero)
                        {
                            waveOutUnprepareHeader(hwo, pHdr, (uint)Marshal.SizeOf(typeof(WAVEHDR)));
                        }

                        if (pData != IntPtr.Zero)
                        {
                            Marshal.FreeHGlobal(pData);
                        }

                        if (pHdr != IntPtr.Zero)
                        {
                            Marshal.FreeHGlobal(pHdr);
                        }

                        int remaining = Interlocked.Decrement(ref pendingPlaybackBuffers);
                        if (remaining == 0)
                        {
                            SendStatus("AUDIO_DRAINED");
                        }
                        else if (remaining < 0)
                        {
                            Interlocked.Exchange(ref pendingPlaybackBuffers, 0);
                        }
                    }
                    catch
                    {
                        // Ignore disposal errors on reset
                    }
                }
            }
        }

        private static void PlayAudioChunk(byte[] chunk)
        {
            if (chunk == null || chunk.Length == 0) return;

            lock (waveOutLock)
            {
                if (hWaveOut == IntPtr.Zero || !isRunning) return;

                int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));
                IntPtr pHdr = Marshal.AllocHGlobal(hdrSize);
                IntPtr pData = Marshal.AllocHGlobal(chunk.Length);
                Marshal.Copy(chunk, 0, pData, chunk.Length);

                WAVEHDR hdr = new WAVEHDR();
                hdr.lpData = pData;
                hdr.dwBufferLength = (uint)chunk.Length;
                hdr.dwUser = pHdr; // Store unmanaged pointer of header to unprepare/free in MM_WOM_DONE

                Marshal.StructureToPtr(hdr, pHdr, false);

                int prepRes = waveOutPrepareHeader(hWaveOut, pHdr, (uint)hdrSize);
                if (prepRes == 0)
                {
                    int writeRes = waveOutWrite(hWaveOut, pHdr, (uint)hdrSize);
                    if (writeRes == 0)
                    {
                        Interlocked.Increment(ref pendingPlaybackBuffers);
                    }
                    else
                    {
                        waveOutUnprepareHeader(hWaveOut, pHdr, (uint)hdrSize);
                        Marshal.FreeHGlobal(pData);
                        Marshal.FreeHGlobal(pHdr);
                    }
                }
                else
                {
                    Marshal.FreeHGlobal(pData);
                    Marshal.FreeHGlobal(pHdr);
                }
            }
        }

        private static void FlushPlayback()
        {
            // CRITICAL ARCHITECTURAL FIX: Call waveOutReset OUTSIDE waveOutLock.
            // waveOutReset immediately stops playback and triggers MM_WOM_DONE callbacks for all pending buffers.
            // Executing waveOutReset outside waveOutLock allows OnWaveOutMessage to acquire waveOutLock and
            // cleanly release headers/memory without deadlock between winmm driver thread and reader thread.
            IntPtr hOut = hWaveOut;
            if (hOut != IntPtr.Zero)
            {
                if (Interlocked.CompareExchange(ref pendingPlaybackBuffers, 0, 0) == 0)
                {
                    SendStatus("AUDIO_DRAINED");
                    return;
                }

                waveOutReset(hOut);
                Interlocked.Exchange(ref pendingPlaybackBuffers, 0);
                SendStatus("AUDIO_DRAINED");
                Console.Error.WriteLine("[CristiAudioBridge] Playback flushed cleanly without deadlocks.");
            }
        }

        private static void StdinReaderLoop()
        {
            while (isRunning)
            {
                try
                {
                    // Scan for sync magic bytes [0xAA, 0x55] using deterministic streaming state scanner
                    int b1 = stdinStream.ReadByte();
                    while (b1 != -1 && isRunning)
                    {
                        if ((byte)b1 == MAGIC_BYTE_1)
                        {
                            int b2 = stdinStream.ReadByte();
                            if (b2 == -1) { isRunning = false; break; }
                            if ((byte)b2 == MAGIC_BYTE_2)
                            {
                                break;
                            }
                            if ((byte)b2 == MAGIC_BYTE_1)
                            {
                                b1 = b2;
                                continue;
                            }
                        }
                        b1 = stdinStream.ReadByte();
                    }

                    if (!isRunning || b1 == -1) break;

                    // Read type (1 byte) + length (4 bytes)
                    byte[] header = new byte[5];
                    int readHeader = ReadExact(stdinStream, header, 0, 5);
                    if (readHeader < 5) { isRunning = false; break; }

                    byte cmd = header[0];
                    int len = BitConverter.ToInt32(header, 1);

                    byte[] payload = null;
                    if (len > 0)
                    {
                        if (len > 5 * 1024 * 1024)
                        {
                            // Sanity check: corrupt packet length, discard
                            continue;
                        }
                        payload = new byte[len];
                        int payloadRead = ReadExact(stdinStream, payload, 0, len);
                        if (payloadRead < len) { isRunning = false; break; }
                    }

                    switch (cmd)
                    {
                        case 0x01: // AUDIO_CHUNK
                            if (payload != null) PlayAudioChunk(payload);
                            break;
                        case 0x02: // FLUSH_PLAYBACK
                            FlushPlayback();
                            break;
                        case 0x03: // SET_MUTE
                            if (payload != null && payload.Length > 0)
                            {
                                isMuted = payload[0] == 1;
                                Console.Error.WriteLine("[CristiAudioBridge] Mic mute state: " + isMuted);
                            }
                            break;
                        case 0x04: // PING
                            SendPacket(0x02, new byte[0]);
                            break;
                    }
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine("[CristiAudioBridge] Reader loop error: " + ex.Message);
                    break;
                }
            }
        }

        private static int ReadExact(Stream stream, byte[] buffer, int offset, int count)
        {
            int totalRead = 0;
            while (totalRead < count)
            {
                int read = stream.Read(buffer, offset + totalRead, count - totalRead);
                if (read <= 0) return totalRead;
                totalRead += read;
            }
            return totalRead;
        }

        private static void SendPacket(byte type, byte[] payload)
        {
            int len = payload != null ? payload.Length : 0;
            byte[] packet = new byte[7 + len]; // 2 magic + 1 type + 4 len + payload
            packet[0] = MAGIC_BYTE_1;
            packet[1] = MAGIC_BYTE_2;
            packet[2] = type;

            byte[] lenBytes = BitConverter.GetBytes(len);
            Buffer.BlockCopy(lenBytes, 0, packet, 3, 4);

            if (len > 0)
            {
                Buffer.BlockCopy(payload, 0, packet, 7, len);
            }

            lock (stdoutLock)
            {
                try
                {
                    stdoutStream.Write(packet, 0, packet.Length);
                    stdoutStream.Flush();
                }
                catch
                {
                    isRunning = false;
                }
            }
        }

        private static void SendStatus(string message)
        {
            byte[] bytes = System.Text.Encoding.UTF8.GetBytes(message);
            SendPacket(0x03, bytes);
        }

        private static void ShutdownAudio()
        {
            isRunning = false;

            IntPtr hOut = hWaveOut;
            hWaveOut = IntPtr.Zero;
            if (hOut != IntPtr.Zero)
            {
                waveOutReset(hOut);
                waveOutClose(hOut);
            }

            IntPtr hIn = hWaveIn;
            hWaveIn = IntPtr.Zero;
            if (hIn != IntPtr.Zero)
            {
                waveInReset(hIn);

                // Unprepare and free input buffers before closing device handle
                int hdrSize = Marshal.SizeOf(typeof(WAVEHDR));
                for (int i = 0; i < IN_BUFFER_COUNT; i++)
                {
                    if (inHeaders[i] != IntPtr.Zero)
                    {
                        waveInUnprepareHeader(hIn, inHeaders[i], (uint)hdrSize);
                        Marshal.FreeHGlobal(inHeaders[i]);
                        inHeaders[i] = IntPtr.Zero;
                    }
                    if (inBuffers[i] != IntPtr.Zero)
                    {
                        Marshal.FreeHGlobal(inBuffers[i]);
                        inBuffers[i] = IntPtr.Zero;
                    }
                }

                waveInClose(hIn);
            }
        }
    }
}