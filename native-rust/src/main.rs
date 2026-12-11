mod audio;
mod overlay;
mod protocol;
mod vision;

use std::io;
use std::sync::atomic::Ordering;

use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};

use audio::{start_audio, AudioCommand};
use overlay::{start_overlay, GuidePayload, OverlayCommand};
use protocol::{
    read_next_packet, StdoutWriter, IN_AUDIO_CHUNK, IN_CAPTURE_SCREEN, IN_CLEAR_GUIDE,
    IN_DRAW_GUIDE, IN_FLUSH_PLAYBACK, IN_PING, IN_SET_AUDIO_CONFIG, IN_SET_MUTE,
    IN_SET_VIDEO_SOURCE, OUT_VIDEO_FRAME,
};
use vision::{capture_screen_once, start_vision};

fn main() {
    // Ensure Per-Monitor DPI Awareness v2 so 2560x1600 @ 150% uses exact physical pixel coordinates
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }

    eprintln!("[cristi-native] Starting unified Rust daemon (WASAPI+AEC3+RNNoise, DXGI+Cam, Overlay)...");

    let writer = StdoutWriter::new();
    let audio_handle = start_audio(writer.clone());
    let vision_handle = start_vision(writer.clone());
    let overlay_handle = start_overlay(writer.clone());

    let mut stdin = io::stdin().lock();

    loop {
        match read_next_packet(&mut stdin) {
            Ok(Some(pkt)) => match pkt.pkt_type {
                IN_AUDIO_CHUNK => {
                    let _ = audio_handle
                        .cmd_tx
                        .send(AudioCommand::PlayChunk(pkt.payload));
                }
                IN_FLUSH_PLAYBACK => {
                    let _ = audio_handle.cmd_tx.send(AudioCommand::Flush);
                }
                IN_SET_MUTE => {
                    let muted = pkt.payload.first().copied().unwrap_or(0) != 0;
                    audio_handle.muted.store(muted, Ordering::Relaxed);
                    let _ = audio_handle.cmd_tx.send(AudioCommand::SetMute);
                }
                IN_CAPTURE_SCREEN => {
                    let w = writer.clone();
                    std::thread::spawn(move || match capture_screen_once() {
                        Ok(jpeg) => w.send_packet(OUT_VIDEO_FRAME, &jpeg),
                        Err(e) => {
                            eprintln!("[cristi-native][vision] capture_screen_once error: {}", e);
                            w.send_status(&format!("CAPTURE_ERROR:{}", e));
                        }
                    });
                }
                IN_SET_VIDEO_SOURCE => {
                    let mode = pkt.payload.first().copied().unwrap_or(0);
                    vision_handle.source_mode.store(mode, Ordering::Relaxed);
                    eprintln!("[cristi-native][vision] Video source mode set to: {}", mode);
                }
                IN_DRAW_GUIDE => {
                    if let Ok(json_str) = std::str::from_utf8(&pkt.payload) {
                        match serde_json::from_str::<GuidePayload>(json_str) {
                            Ok(payload) => {
                                let _ = overlay_handle.cmd_tx.send(OverlayCommand::Draw(payload));
                            }
                            Err(e) => {
                                eprintln!("[cristi-native][overlay] Invalid guide JSON: {}", e);
                            }
                        }
                    }
                }
                IN_CLEAR_GUIDE => {
                    let _ = overlay_handle.cmd_tx.send(OverlayCommand::Clear);
                }
                IN_PING => {
                    writer.send_status("PONG");
                }
                IN_SET_AUDIO_CONFIG => {
                    // Payload: [ns_mode (0=off, 1=balanced, 2=aggressive), gain_x10 (0=auto, 10=1.0x..80=8.0x)]
                    let ns_mode = pkt.payload.first().copied().unwrap_or(1);
                    let gain_x10 = pkt.payload.get(1).copied().unwrap_or(0);
                    audio_handle.ns_mode.store(ns_mode, Ordering::Relaxed);
                    audio_handle.gain_x10.store(gain_x10, Ordering::Relaxed);
                    eprintln!(
                        "[cristi-native][audio] Config updated: ns_mode={}, gain_x10={}",
                        ns_mode, gain_x10
                    );
                }
                _ => {}
            },
            Ok(None) => {
                // Stdin EOF -> clean shutdown
                break;
            }
            Err(e) => {
                eprintln!("[cristi-native] Stdin read error: {}", e);
                break;
            }
        }
    }

    vision_handle.running.store(false, Ordering::Relaxed);
    let _ = overlay_handle.cmd_tx.send(OverlayCommand::Shutdown);
    let _ = audio_handle.cmd_tx.send(AudioCommand::Shutdown);
}
