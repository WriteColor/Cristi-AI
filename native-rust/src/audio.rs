use std::collections::VecDeque;
use std::ffi::c_void;
use std::mem::size_of;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use aec3::nodes::audio::AudioFormat;
use aec3::pipelines::linear;
use crossbeam_channel::{bounded, Receiver, Sender};
use nnnoiseless::DenoiseState;
use wasapi::{
    initialize_mta, DeviceEnumerator, Direction, Role, SampleType, StreamMode, WaveFormat,
};

use crate::protocol::{StdoutWriter, OUT_MIC_CHUNK, OUT_MIC_VAD};

pub enum AudioCommand {
    PlayChunk(Vec<u8>),
    Flush,
    SetMute,
    Shutdown,
}

pub struct AudioHandle {
    pub cmd_tx: Sender<AudioCommand>,
    pub muted: Arc<AtomicBool>,
    pub ns_mode: Arc<AtomicU8>,  // 0 = off, 1 = balanced, 2 = aggressive
    pub gain_x10: Arc<AtomicU8>, // 0 = auto AGC, 10..80 = 1.0x..8.0x manual boost
}

// --- WinMM FFI for reliable, full-sensitivity Windows microphone capture (bypasses Intel SST WASAPI zeroing) ---
const WAVE_FORMAT_PCM: u16 = 1;
const WAVE_MAPPER: u32 = u32::MAX;
const CALLBACK_FUNCTION: u32 = 0x0003_0000;
const MM_WIM_DATA: u32 = 0x03C0;

#[repr(C, packed)]
#[derive(Clone, Copy)]
struct WinMmWaveFormatEx {
    w_format_tag: u16,
    n_channels: u16,
    n_samples_per_sec: u32,
    n_avg_bytes_per_sec: u32,
    n_block_align: u16,
    w_bits_per_sample: u16,
    cb_size: u16,
}

#[repr(C)]
struct WinMmWaveHdr {
    lp_data: *mut u8,
    dw_buffer_length: u32,
    dw_bytes_recorded: u32,
    dw_user: usize,
    dw_flags: u32,
    dw_loops: u32,
    lp_next: *mut WinMmWaveHdr,
    reserved: usize,
}

type WaveInProc = unsafe extern "system" fn(
    hwi: *mut c_void,
    u_msg: u32,
    dw_instance: usize,
    dw_param1: usize,
    dw_param2: usize,
);

#[link(name = "winmm")]
extern "system" {
    fn waveInOpen(
        phwi: *mut *mut c_void,
        u_device_id: u32,
        pwfx: *const WinMmWaveFormatEx,
        dw_callback: usize,
        dw_instance: usize,
        fdw_open: u32,
    ) -> u32;
    fn waveInPrepareHeader(hwi: *mut c_void, pwh: *mut WinMmWaveHdr, cbwh: u32) -> u32;
    fn waveInUnprepareHeader(hwi: *mut c_void, pwh: *mut WinMmWaveHdr, cbwh: u32) -> u32;
    fn waveInAddBuffer(hwi: *mut c_void, pwh: *mut WinMmWaveHdr, cbwh: u32) -> u32;
    fn waveInStart(hwi: *mut c_void) -> u32;
    fn waveInReset(hwi: *mut c_void) -> u32;
    fn waveInClose(hwi: *mut c_void) -> u32;
}

unsafe extern "system" fn wave_in_callback(
    _hwi: *mut c_void,
    u_msg: u32,
    dw_instance: usize,
    dw_param1: usize,
    _dw_param2: usize,
) {
    if u_msg == MM_WIM_DATA && dw_instance != 0 && dw_param1 != 0 {
        let tx = &*(dw_instance as *const Sender<usize>);
        let hdr = &*(dw_param1 as *const WinMmWaveHdr);
        let _ = tx.try_send(hdr.dw_user);
    }
}

pub fn start_audio(writer: StdoutWriter) -> AudioHandle {
    let (cmd_tx, cmd_rx) = bounded::<AudioCommand>(256);
    let (ref_tx, ref_rx) = bounded::<Vec<f32>>(64);
    let muted = Arc::new(AtomicBool::new(false));
    let ns_mode = Arc::new(AtomicU8::new(1));
    let gain_x10 = Arc::new(AtomicU8::new(0));
    let running = Arc::new(AtomicBool::new(true));
    let is_playing = Arc::new(AtomicBool::new(false));
    let flush_epoch = Arc::new(AtomicU64::new(0));
    let queued_pcm_bytes = Arc::new(AtomicUsize::new(0));

    // Render thread (24kHz 16-bit Mono PCM -> WASAPI Render + 48kHz Reference to AEC3)
    {
        let writer_render = writer.clone();
        let running_render = running.clone();
        let playing_render = is_playing.clone();
        let epoch_render = flush_epoch.clone();
        let queued_render = queued_pcm_bytes.clone();
        thread::Builder::new()
            .name("cristi-audio-render".to_string())
            .spawn(move || {
                render_supervisor(
                    cmd_rx,
                    ref_tx,
                    writer_render,
                    running_render,
                    playing_render,
                    epoch_render,
                    queued_render,
                );
            })
            .expect("Failed to spawn audio render thread");
    }

    // Capture thread (WinMM 48kHz Mono -> HPF -> AEC3 -> Speech-Safe AGC -> RNNoise -> 16kHz PCM)
    {
        let writer_capture = writer;
        let muted_capture = muted.clone();
        let ns_capture = ns_mode.clone();
        let gain_capture = gain_x10.clone();
        let running_capture = running;
        let playing_capture = is_playing;
        let epoch_capture = flush_epoch;
        thread::Builder::new()
            .name("cristi-audio-capture".to_string())
            .spawn(move || {
                capture_supervisor(
                    ref_rx,
                    writer_capture,
                    muted_capture,
                    ns_capture,
                    gain_capture,
                    running_capture,
                    playing_capture,
                    epoch_capture,
                );
            })
            .expect("Failed to spawn audio capture thread");
    }

    AudioHandle {
        cmd_tx,
        muted,
        ns_mode,
        gain_x10,
    }
}

fn get_preferred_device(
    enumerator: &DeviceEnumerator,
    direction: Direction,
) -> Result<wasapi::Device, wasapi::WasapiError> {
    enumerator
        .get_default_device_for_role(direction, Role::Communications)
        .or_else(|_| enumerator.get_default_device_for_role(direction, Role::Console))
}

fn render_supervisor(
    cmd_rx: Receiver<AudioCommand>,
    ref_tx: Sender<Vec<f32>>,
    writer: StdoutWriter,
    running: Arc<AtomicBool>,
    is_playing: Arc<AtomicBool>,
    flush_epoch: Arc<AtomicU64>,
    queued_pcm_bytes: Arc<AtomicUsize>,
) {
    let _ = initialize_mta();

    while running.load(Ordering::Relaxed) {
        if let Err(e) = render_session(
            &cmd_rx,
            &ref_tx,
            &writer,
            &running,
            &is_playing,
            &flush_epoch,
            &queued_pcm_bytes,
        ) {
            let pending = queued_pcm_bytes.swap(0, Ordering::Relaxed);
            eprintln!(
                "[cristi-native][audio-render] Device session ended ({}; {} bytes PCM perdidos en cola); retrying in 400ms...",
                e, pending
            );
            is_playing.store(false, Ordering::Relaxed);
            thread::sleep(Duration::from_millis(400));
        }
    }
}

fn render_session(
    cmd_rx: &Receiver<AudioCommand>,
    ref_tx: &Sender<Vec<f32>>,
    writer: &StdoutWriter,
    running: &Arc<AtomicBool>,
    is_playing: &Arc<AtomicBool>,
    flush_epoch: &Arc<AtomicU64>,
    queued_pcm_bytes: &Arc<AtomicUsize>,
) -> Result<(), Box<dyn std::error::Error>> {
    let enumerator = DeviceEnumerator::new()?;
    let device = get_preferred_device(&enumerator, Direction::Render)?;
    if let Ok(name) = device.get_friendlyname() {
        eprintln!("[cristi-native][audio] Render device: {}", name);
    }

    let mut audio_client = device.get_iaudioclient()?;

    // Gemini Live output format: 24kHz, 16-bit, Mono PCM.
    // Se abre el stream de render como ESTÉREO (FL|FR) y se duplica cada muestra mono en ambos
    // canales. Declarar 1 canal con `channel_mask: None` produce la máscara 0b1 (= SPEAKER_FRONT_LEFT),
    // lo que hacía que Windows enviara la voz solo al altavoz izquierdo.
    const SPEAKER_FRONT_LEFT_RIGHT: u32 = 0x3;
    let desired_format =
        WaveFormat::new(16, 16, SampleType::Int, 24000, 2, Some(SPEAKER_FRONT_LEFT_RIGHT));
    let blockalign = desired_format.get_blockalign() as usize; // 4 bytes por frame estéreo
    let mono_block = 2usize; // 2 bytes por muestra mono entrante de Gemini
    let (_def_time, min_time) = audio_client.get_device_period()?;

    let mode = StreamMode::EventsShared {
        autoconvert: true,
        buffer_duration_hns: min_time,
    };
    audio_client.initialize_client(&desired_format, Direction::Render, mode, None)?;

    let h_event = audio_client.set_get_eventhandle()?;
    let render_client = audio_client.get_audiorenderclient()?;
    let mut sample_queue: VecDeque<u8> = VecDeque::with_capacity(48000 * 2);
    let mut was_playing = false;
    let mut prev_sample = 0.0f32;
    let mut ref_accum_48k: Vec<f32> = Vec::with_capacity(960);

    audio_client.start_stream()?;
    eprintln!("[cristi-native][audio] WASAPI Render ready (24kHz 16-bit, mono duplicado a estéreo L/R).");

    while running.load(Ordering::Relaxed) {
        while let Ok(cmd) = cmd_rx.try_recv() {
            match cmd {
                AudioCommand::PlayChunk(bytes) => {
                    if !bytes.is_empty() {
                        sample_queue.extend(&bytes);
                        queued_pcm_bytes.store(sample_queue.len(), Ordering::Relaxed);
                        was_playing = true;
                        is_playing.store(true, Ordering::Relaxed);
                    }
                }
                AudioCommand::Flush => {
                    let discarded = sample_queue.len();
                    sample_queue.clear();
                    queued_pcm_bytes.store(0, Ordering::Relaxed);
                    ref_accum_48k.clear();
                    prev_sample = 0.0;
                    flush_epoch.fetch_add(1, Ordering::Relaxed);
                    let _ = audio_client.stop_stream();
                    let _ = audio_client.reset_stream();
                    let _ = audio_client.start_stream();
                    is_playing.store(false, Ordering::Relaxed);
                    if discarded > 0 {
                        eprintln!(
                            "[cristi-native][audio-render] Flush: {} bytes PCM ({:.0}ms) descartados de la cola WASAPI.",
                            discarded,
                            discarded as f64 / 48.0
                        );
                    }
                    writer.send_status(&format!("AUDIO_FLUSHED:{}", discarded));
                    if was_playing {
                        was_playing = false;
                        writer.send_status("AUDIO_DRAINED");
                    }
                }
                AudioCommand::SetMute => {}
                AudioCommand::Shutdown => {
                    running.store(false, Ordering::Relaxed);
                    let _ = audio_client.stop_stream();
                    return Ok(());
                }
            }
        }

        let avail_frames = audio_client.get_available_space_in_frames()? as usize;
        if avail_frames > 0 {
            // Bytes mono necesarios para llenar `avail_frames` frames estéreo.
            let needed_bytes = avail_frames * mono_block;
            let mut out_bytes = vec![0u8; needed_bytes];

            let available_bytes = sample_queue.len().min(needed_bytes);
            let aligned_avail = (available_bytes / mono_block) * mono_block;

            for byte in out_bytes.iter_mut().take(aligned_avail) {
                *byte = sample_queue.pop_front().unwrap_or(0);
            }
            queued_pcm_bytes.store(sample_queue.len(), Ordering::Relaxed);

            if was_playing && sample_queue.is_empty() && aligned_avail == 0 {
                was_playing = false;
                is_playing.store(false, Ordering::Relaxed);
                writer.send_status("AUDIO_DRAINED");
            }

            // Duplicar cada muestra mono (i16) en L y R.
            let mut stereo_bytes: Vec<u8> = Vec::with_capacity(avail_frames * blockalign);
            for sample in out_bytes.chunks_exact(mono_block) {
                stereo_bytes.extend_from_slice(sample); // L
                stereo_bytes.extend_from_slice(sample); // R
            }
            let mut tmp_deque = VecDeque::from(stereo_bytes);
            render_client.write_to_device_from_deque(avail_frames, &mut tmp_deque, None)?;

            if aligned_avail > 0 || is_playing.load(Ordering::Relaxed) {
                let num_samples_24k = out_bytes.len() / 2;
                for i in 0..num_samples_24k {
                    let s = i16::from_le_bytes([out_bytes[i * 2], out_bytes[i * 2 + 1]]) as f32;
                    let mid = 0.5 * (prev_sample + s);
                    ref_accum_48k.push(mid);
                    ref_accum_48k.push(s);
                    prev_sample = s;

                    while ref_accum_48k.len() >= 480 {
                        let frame: Vec<f32> = ref_accum_48k.drain(0..480).collect();
                        let _ = ref_tx.try_send(frame);
                    }
                }
            } else {
                prev_sample = 0.0;
                ref_accum_48k.clear();
            }
        }

        let _ = h_event.wait_for_event(50);
    }

    let _ = audio_client.stop_stream();
    Ok(())
}

fn capture_supervisor(
    ref_rx: Receiver<Vec<f32>>,
    writer: StdoutWriter,
    muted: Arc<AtomicBool>,
    ns_mode: Arc<AtomicU8>,
    gain_x10: Arc<AtomicU8>,
    running: Arc<AtomicBool>,
    is_playing: Arc<AtomicBool>,
    flush_epoch: Arc<AtomicU64>,
) {
    let mut ready_sent = false;

    while running.load(Ordering::Relaxed) {
        if let Err(e) = winmm_capture_session(
            &ref_rx,
            &writer,
            &muted,
            &ns_mode,
            &gain_x10,
            &running,
            &is_playing,
            &flush_epoch,
            &mut ready_sent,
        ) {
            eprintln!(
                "[cristi-native][audio-capture] WinMM capture session ended ({}); retrying in 400ms...",
                e
            );
            thread::sleep(Duration::from_millis(400));
        }
    }
}

/// 2nd-order Butterworth High-Pass Filter (80 Hz @ 48kHz)
struct HighPassBiquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    x1: f32,
    x2: f32,
    y1: f32,
    y2: f32,
}

impl HighPassBiquad {
    fn new(cutoff_hz: f32, sample_rate_hz: f32) -> Self {
        let omega = 2.0 * std::f32::consts::PI * cutoff_hz / sample_rate_hz;
        let cos_w = omega.cos();
        let sin_w = omega.sin();
        let alpha = sin_w / std::f32::consts::SQRT_2;

        let a0 = 1.0 + alpha;
        let b0 = ((1.0 + cos_w) * 0.5) / a0;
        let b1 = -(1.0 + cos_w) / a0;
        let b2 = ((1.0 + cos_w) * 0.5) / a0;
        let a1 = (-2.0 * cos_w) / a0;
        let a2 = (1.0 - alpha) / a0;

        Self {
            b0,
            b1,
            b2,
            a1,
            a2,
            x1: 0.0,
            x2: 0.0,
            y1: 0.0,
            y2: 0.0,
        }
    }

    fn process_in_place(&mut self, samples: &mut [f32]) {
        for x in samples.iter_mut() {
            let x0 = *x;
            let y0 = self.b0 * x0 + self.b1 * self.x1 + self.b2 * self.x2
                - self.a1 * self.y1
                - self.a2 * self.y2;
            self.x2 = self.x1;
            self.x1 = x0;
            self.y2 = self.y1;
            self.y1 = y0;
            *x = y0;
        }
    }
}

/// Speech-safe adaptive pre-gain + soft-knee limiter (runs before RNNoise so quiet mics are never suppressed)
struct SpeechSafeAgc {
    noise_floor_rms: f32,
    current_gain: f32,
}

impl SpeechSafeAgc {
    fn new() -> Self {
        Self {
            noise_floor_rms: 80.0,
            current_gain: 2.2,
        }
    }

    fn process(&mut self, samples: &mut [f32], manual_gain_x10: u8) -> f32 {
        let rms = compute_rms(samples);
        let peak = samples.iter().fold(0.0f32, |m, &x| m.max(x.abs()));

        if rms < self.noise_floor_rms {
            self.noise_floor_rms = 0.85 * self.noise_floor_rms + 0.15 * rms.max(15.0);
        } else if rms < self.noise_floor_rms * 1.6 {
            self.noise_floor_rms = 0.992 * self.noise_floor_rms + 0.008 * rms;
        }

        let target_gain = if manual_gain_x10 >= 5 {
            (manual_gain_x10 as f32) / 10.0
        } else {
            // Auto gain: bring speech RMS toward ~3400 while capping noise floor at <= 420 RMS
            let max_noise_safe_gain = (420.0 / self.noise_floor_rms.max(20.0)).clamp(1.2, 8.0);
            let speech_desired = if rms > self.noise_floor_rms * 1.55 && rms > 30.0 {
                (3400.0 / rms).clamp(1.0, 8.0)
            } else {
                2.5f32.min(max_noise_safe_gain)
            };
            let peak_safe_gain = if peak > 1.0 {
                (26000.0 / peak).clamp(0.4, 8.0)
            } else {
                8.0
            };
            speech_desired.min(max_noise_safe_gain).min(peak_safe_gain)
        };

        if target_gain < self.current_gain {
            self.current_gain = 0.55 * self.current_gain + 0.45 * target_gain;
        } else {
            self.current_gain = 0.96 * self.current_gain + 0.04 * target_gain;
        }

        let threshold = 22000.0f32;
        let max_val = 32767.0f32;
        let margin = max_val - threshold;

        for x in samples.iter_mut() {
            let mut v = *x * self.current_gain;
            if v > threshold {
                let ex = v - threshold;
                v = threshold + margin * (ex / (margin + ex));
            } else if v < -threshold {
                let ex = -v - threshold;
                v = -(threshold + margin * (ex / (margin + ex)));
            }
            *x = v.clamp(-32768.0, 32767.0);
        }

        self.current_gain
    }
}

fn compute_rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum_sq: f32 = samples.iter().map(|&x| x * x).sum();
    (sum_sq / samples.len() as f32).sqrt()
}

struct WinMmCaptureGuard {
    h_in: *mut c_void,
    buffers: Vec<Box<[u8]>>,
    headers: Vec<Box<WinMmWaveHdr>>,
    _tx_box: Box<Sender<usize>>,
}

impl Drop for WinMmCaptureGuard {
    fn drop(&mut self) {
        unsafe {
            if !self.h_in.is_null() {
                waveInReset(self.h_in);
                let hdr_size = size_of::<WinMmWaveHdr>() as u32;
                for hdr in &mut self.headers {
                    let p_hdr: *mut WinMmWaveHdr = hdr.as_mut();
                    waveInUnprepareHeader(self.h_in, p_hdr, hdr_size);
                }
                waveInClose(self.h_in);
                self.h_in = ptr::null_mut();
            }
        }
    }
}

fn open_winmm_capture(
    sample_rate: u32,
    buf_bytes: usize,
    buf_count: usize,
) -> Result<(WinMmCaptureGuard, Receiver<usize>), String> {
    let (tx, rx) = bounded::<usize>(buf_count * 2);
    let mut tx_box = Box::new(tx);
    let tx_ptr = tx_box.as_mut() as *mut Sender<usize> as usize;

    let wfx = WinMmWaveFormatEx {
        w_format_tag: WAVE_FORMAT_PCM,
        n_channels: 1,
        n_samples_per_sec: sample_rate,
        n_avg_bytes_per_sec: sample_rate * 2,
        n_block_align: 2,
        w_bits_per_sample: 16,
        cb_size: 0,
    };

    let mut h_in: *mut c_void = ptr::null_mut();
    let cb_ptr = wave_in_callback as WaveInProc as usize;
    let res = unsafe {
        waveInOpen(
            &mut h_in,
            WAVE_MAPPER,
            &wfx,
            cb_ptr,
            tx_ptr,
            CALLBACK_FUNCTION,
        )
    };
    if res != 0 || h_in.is_null() {
        return Err(format!("waveInOpen({}Hz) failed with code {}", sample_rate, res));
    }

    let mut buffers = Vec::with_capacity(buf_count);
    let mut headers = Vec::with_capacity(buf_count);
    let hdr_size = size_of::<WinMmWaveHdr>() as u32;

    for idx in 0..buf_count {
        let mut buf = vec![0u8; buf_bytes].into_boxed_slice();
        let mut hdr = Box::new(WinMmWaveHdr {
            lp_data: buf.as_mut_ptr(),
            dw_buffer_length: buf_bytes as u32,
            dw_bytes_recorded: 0,
            dw_user: idx,
            dw_flags: 0,
            dw_loops: 0,
            lp_next: ptr::null_mut(),
            reserved: 0,
        });

        unsafe {
            let p_hdr: *mut WinMmWaveHdr = hdr.as_mut();
            let prep = waveInPrepareHeader(h_in, p_hdr, hdr_size);
            if prep != 0 {
                waveInClose(h_in);
                return Err(format!("waveInPrepareHeader failed: {}", prep));
            }
            let add = waveInAddBuffer(h_in, p_hdr, hdr_size);
            if add != 0 {
                waveInUnprepareHeader(h_in, p_hdr, hdr_size);
                waveInClose(h_in);
                return Err(format!("waveInAddBuffer failed: {}", add));
            }
        }
        buffers.push(buf);
        headers.push(hdr);
    }

    let start_res = unsafe { waveInStart(h_in) };
    if start_res != 0 {
        let _guard = WinMmCaptureGuard {
            h_in,
            buffers,
            headers,
            _tx_box: tx_box,
        };
        return Err(format!("waveInStart failed: {}", start_res));
    }

    Ok((
        WinMmCaptureGuard {
            h_in,
            buffers,
            headers,
            _tx_box: tx_box,
        },
        rx,
    ))
}

fn winmm_capture_session(
    ref_rx: &Receiver<Vec<f32>>,
    writer: &StdoutWriter,
    muted: &Arc<AtomicBool>,
    ns_mode: &Arc<AtomicU8>,
    gain_x10: &Arc<AtomicU8>,
    running: &Arc<AtomicBool>,
    is_playing: &Arc<AtomicBool>,
    flush_epoch: &Arc<AtomicU64>,
    ready_sent: &mut bool,
) -> Result<(), Box<dyn std::error::Error>> {
    // Open WinMM at 16kHz 16-bit Mono (20ms = 640 bytes; matches Intel SST voice APO & CristiAudioBridge).
    // Fallback to 48kHz if 16kHz fails.
    let (capture_rate, buf_bytes, mut guard, buf_rx) =
        match open_winmm_capture(16_000, 640, 10) {
            Ok((g, rx)) => (16_000u32, 640usize, g, rx),
            Err(e16) => {
                eprintln!(
                    "[cristi-native][audio] 16kHz WinMM unavailable ({}), trying 48kHz...",
                    e16
                );
                let (g, rx) = open_winmm_capture(48_000, 960, 16)?;
                (48_000u32, 960usize, g, rx)
            }
        };

    let aec_format = AudioFormat::ten_ms(48_000, 1);
    let mut aec_pipeline = linear::builder(aec_format, aec_format)
        .initial_delay_ms(40)
        .enable_high_pass_filter(false)
        .enable_noise_suppression(false)
        .enable_gain_controller2(false)
        .enable_post_filter(false)
        .build()?;

    let mut denoise = DenoiseState::new();
    let mut hpf = HighPassBiquad::new(80.0, 48_000.0);
    let mut agc = SpeechSafeAgc::new();

    let mut sample_queue: VecDeque<f32> = VecDeque::with_capacity(4800);
    let mut pcm16k_batch: Vec<u8> = Vec::with_capacity(1280); // 40ms @ 16kHz 16-bit mono
    let mut mono_48k = [0.0f32; 480];
    let mut aec_out = vec![0.0f32; 480];
    let mut rn_out = vec![0.0f32; 480];
    let mut first_rn_frame = true;
    let mut aec_tail_frames: u32 = 0;
    let mut last_epoch = flush_epoch.load(Ordering::Relaxed);
    // Telemetría por ventanas de ~5 s (500 frames de 10 ms): refleja el nivel real durante el habla,
    // no un único frame casi siempre en silencio.
    let mut tm_frames: u32 = 0;
    let mut tm_speech_frames: u32 = 0;
    let mut tm_clip_frames: u32 = 0;
    let mut tm_raw_rms_max: f32 = 0.0;
    let mut tm_raw_peak_max: f32 = 0.0;
    let mut tm_out_rms_max: f32 = 0.0;
    let mut tm_vad_max: f32 = 0.0;
    let mut tm_gain_sum: f32 = 0.0;
    let mut tm_windows: u32 = 0;
    let mut batch_vad_max: f32 = 0.0;
    let mut prev_16k_sample = 0.0f32;
    let hdr_size = size_of::<WinMmWaveHdr>() as u32;

    if !*ready_sent {
        writer.send_status("READY");
        *ready_sent = true;
    }
    eprintln!(
        "[cristi-native][audio] WinMM Capture ready ({} Hz 16-bit Mono, {}B buffers -> HPF + AEC3 + AGC + RNNoise -> 16kHz).",
        capture_rate, buf_bytes
    );

    while running.load(Ordering::Relaxed) {
        let cur_epoch = flush_epoch.load(Ordering::Relaxed);
        if cur_epoch != last_epoch {
            last_epoch = cur_epoch;
            while ref_rx.try_recv().is_ok() {}
            let _ = aec_pipeline.reset_aec3();
            aec_tail_frames = 0;
        }

        let mut drained_ref = 0usize;
        while let Ok(ref_frame) = ref_rx.try_recv() {
            let _ = aec_pipeline.handle_render_frame(&ref_frame);
            drained_ref += 1;
            if drained_ref >= 16 {
                break;
            }
        }

        match buf_rx.recv_timeout(Duration::from_millis(60)) {
            Ok(first_idx) => {
                let mut indices = vec![first_idx];
                while let Ok(next_idx) = buf_rx.try_recv() {
                    indices.push(next_idx);
                }

                for idx in indices {
                    if idx >= guard.headers.len() {
                        continue;
                    }
                    let recorded = guard.headers[idx].dw_bytes_recorded as usize;
                    let valid_bytes = recorded.min(guard.buffers[idx].len());
                    let data = &guard.buffers[idx][..valid_bytes];

                    if capture_rate == 48_000 {
                        for chunk in data.chunks_exact(2) {
                            let s = i16::from_le_bytes([chunk[0], chunk[1]]) as f32;
                            sample_queue.push_back(s);
                        }
                    } else {
                        // 16kHz -> 48kHz 3x linear upsample
                        for chunk in data.chunks_exact(2) {
                            let s = i16::from_le_bytes([chunk[0], chunk[1]]) as f32;
                            let step = (s - prev_16k_sample) / 3.0;
                            sample_queue.push_back(prev_16k_sample + step);
                            sample_queue.push_back(prev_16k_sample + step * 2.0);
                            sample_queue.push_back(s);
                            prev_16k_sample = s;
                        }
                    }

                    if running.load(Ordering::Relaxed) {
                        unsafe {
                            let p_hdr: *mut WinMmWaveHdr = guard.headers[idx].as_mut();
                            let _ = waveInAddBuffer(guard.h_in, p_hdr, hdr_size);
                        }
                    }
                }
            }
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => continue,
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                return Err("WinMM capture channel disconnected".into());
            }
        }

        while sample_queue.len() >= 480 {
            for dst in mono_48k.iter_mut() {
                *dst = sample_queue.pop_front().unwrap_or(0.0);
            }

            let raw_rms = compute_rms(&mono_48k);
            let raw_peak = mono_48k.iter().fold(0.0f32, |m, &x| m.max(x.abs()));

            // 1. High-pass filter (80 Hz)
            hpf.process_in_place(&mut mono_48k);

            // 2. AEC3 echo cancellation (engaged during playback + 350ms acoustic tail)
            let playing_now = is_playing.load(Ordering::Relaxed);
            if playing_now {
                aec_tail_frames = 35;
            } else if aec_tail_frames > 0 {
                aec_tail_frames -= 1;
            }
            let aec_produced = aec_pipeline
                .process_capture_frame(&mono_48k, &mut aec_out)
                .unwrap_or(false);
            let aec_engaged = aec_tail_frames > 0 && aec_produced;
            if aec_engaged {
                mono_48k.copy_from_slice(&aec_out);
            }

            // 3. Speech-safe adaptive pre-gain BEFORE RNNoise
            let manual_gain = gain_x10.load(Ordering::Relaxed);
            let applied_gain = agc.process(&mut mono_48k, manual_gain);

            // 4. RNNoise neural noise suppression with voice-preserving wet/dry blend
            let mode_val = ns_mode.load(Ordering::Relaxed);
            let vad_prob = denoise.process_frame(&mut rn_out, &mono_48k);
            if first_rn_frame {
                first_rn_frame = false;
            } else {
                match mode_val {
                    0 => {}
                    2 => mono_48k.copy_from_slice(&rn_out),
                    _ => {
                        let wet = if vad_prob >= 0.30 { 0.78 } else { 0.94 };
                        let dry = 1.0 - wet;
                        for i in 0..480 {
                            mono_48k[i] = rn_out[i] * wet + mono_48k[i] * dry;
                        }
                    }
                }
            }

            let out_rms = compute_rms(&mono_48k);

            tm_frames += 1;
            if vad_prob >= 0.5 {
                tm_speech_frames += 1;
            }
            if raw_peak >= 32000.0 {
                tm_clip_frames += 1;
            }
            tm_raw_rms_max = tm_raw_rms_max.max(raw_rms);
            tm_raw_peak_max = tm_raw_peak_max.max(raw_peak);
            tm_out_rms_max = tm_out_rms_max.max(out_rms);
            tm_vad_max = tm_vad_max.max(vad_prob);
            batch_vad_max = batch_vad_max.max(vad_prob);
            tm_gain_sum += applied_gain;

            if tm_frames >= 500 {
                tm_windows += 1;
                // Solo se registra si hubo actividad (o como latido cada ~60 s) para no saturar el log.
                if tm_speech_frames > 0 || tm_raw_rms_max >= 150.0 || tm_windows % 12 == 1 {
                    eprintln!(
                        "[cristi-native][audio-telemetry] 5s capture={}Hz raw_rms_max={:.0} raw_peak_max={:.0} clip_frames={} out_rms_max={:.0} vad_max={:.2} speech_frames={}/{} gain_avg={:.2}x aec={} ns_mode={}",
                        capture_rate,
                        tm_raw_rms_max,
                        tm_raw_peak_max,
                        tm_clip_frames,
                        tm_out_rms_max,
                        tm_vad_max,
                        tm_speech_frames,
                        tm_frames,
                        tm_gain_sum / tm_frames as f32,
                        aec_engaged,
                        mode_val
                    );
                }
                tm_frames = 0;
                tm_speech_frames = 0;
                tm_clip_frames = 0;
                tm_raw_rms_max = 0.0;
                tm_raw_peak_max = 0.0;
                tm_out_rms_max = 0.0;
                tm_vad_max = 0.0;
                tm_gain_sum = 0.0;
            }

            // 5. Anti-aliased 48kHz -> 16kHz decimation & 40ms packetization (1280 bytes = 640 samples)
            if !muted.load(Ordering::Relaxed) {
                for i in (0..480).step_by(3) {
                    let avg = (mono_48k[i] + mono_48k[i + 1] + mono_48k[i + 2]) / 3.0;
                    let s16 = avg.clamp(-32768.0, 32767.0) as i16;
                    pcm16k_batch.extend_from_slice(&s16.to_le_bytes());
                }

                if pcm16k_batch.len() >= 1280 {
                    let vad_pct = (batch_vad_max.clamp(0.0, 1.0) * 100.0).round() as u8;
                    let rms_u16 = out_rms.clamp(0.0, 65535.0).round() as u16;
                    let mut meta = [0u8; 3];
                    meta[0] = vad_pct;
                    meta[1..3].copy_from_slice(&rms_u16.to_le_bytes());
                    writer.send_packet(OUT_MIC_VAD, &meta);
                    writer.send_packet(OUT_MIC_CHUNK, &pcm16k_batch[..1280]);
                    pcm16k_batch.drain(0..1280);
                    batch_vad_max = 0.0;
                }
            } else {
                pcm16k_batch.clear();
                batch_vad_max = 0.0;
            }
        }
    }

    Ok(())
}
