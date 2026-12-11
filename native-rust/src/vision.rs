use std::io::Cursor;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use image::codecs::jpeg::JpegEncoder;
use image::{ColorType, ImageEncoder};
use nokhwa::pixel_format::RgbFormat;
use nokhwa::utils::{CameraIndex, RequestedFormat, RequestedFormatType};
use nokhwa::Camera;
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAP_READ, D3D11_MAPPED_SUBRESOURCE, D3D11_SDK_VERSION,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter1, IDXGIFactory1, IDXGIOutput1, IDXGIOutputDuplication,
    DXGI_OUTDUPL_FRAME_INFO,
};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits,
    GetWindowDC, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetDesktopWindow, GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN,
};
use windows::core::Interface;

use crate::protocol::{StdoutWriter, OUT_VIDEO_FRAME};

// Video Source: 0 = Off, 1 = Screen 1 FPS, 2 = Camera 1 FPS
pub const VIDEO_OFF: u8 = 0;
pub const VIDEO_SCREEN: u8 = 1;
pub const VIDEO_CAMERA: u8 = 2;

pub struct VisionHandle {
    pub source_mode: Arc<AtomicU8>,
    pub running: Arc<AtomicBool>,
}

pub fn start_vision(writer: StdoutWriter) -> VisionHandle {
    let source_mode = Arc::new(AtomicU8::new(VIDEO_OFF));
    let running = Arc::new(AtomicBool::new(true));

    let mode_clone = source_mode.clone();
    let running_clone = running.clone();

    thread::Builder::new()
        .name("cristi-vision".to_string())
        .spawn(move || {
            vision_loop(writer, mode_clone, running_clone);
        })
        .expect("Failed to spawn vision thread");

    VisionHandle {
        source_mode,
        running,
    }
}

fn vision_loop(writer: StdoutWriter, source_mode: Arc<AtomicU8>, running: Arc<AtomicBool>) {
    let mut camera: Option<Camera> = None;
    let mut last_thumb: Option<Vec<u8>> = None;

    while running.load(Ordering::Relaxed) {
        let mode = source_mode.load(Ordering::Relaxed);
        let tick_start = Instant::now();

        match mode {
            VIDEO_SCREEN => {
                // Ensure camera is released when switching to screen
                if camera.is_some() {
                    camera = None;
                }
                if let Ok((jpeg, thumb)) = capture_screen_with_thumb() {
                    let changed = match &last_thumb {
                        Some(prev) if prev.len() == thumb.len() => {
                            let diff: u64 = prev
                                .iter()
                                .zip(thumb.iter())
                                .map(|(&a, &b)| (a as i32 - b as i32).unsigned_abs() as u64)
                                .sum();
                            diff > (thumb.len() as u64 * 3)
                        }
                        _ => true,
                    };
                    if changed {
                        last_thumb = Some(thumb);
                        writer.send_packet(OUT_VIDEO_FRAME, &jpeg);
                    }
                }
            }
            VIDEO_CAMERA => {
                last_thumb = None;
                if camera.is_none() {
                    let requested = RequestedFormat::new::<RgbFormat>(
                        RequestedFormatType::AbsoluteHighestFrameRate,
                    );
                    match Camera::new(CameraIndex::Index(0), requested) {
                        Ok(mut cam) => {
                            if cam.open_stream().is_ok() {
                                eprintln!("[cristi-native][vision] Webcam stream opened.");
                                camera = Some(cam);
                            }
                        }
                        Err(e) => {
                            eprintln!("[cristi-native][vision] Webcam error: {}", e);
                            source_mode.store(VIDEO_OFF, Ordering::Relaxed);
                        }
                    }
                }

                if let Some(cam) = camera.as_mut() {
                    if let Ok(frame) = cam.frame() {
                        if let Ok(decoded) = frame.decode_image::<RgbFormat>() {
                            let w = decoded.width();
                            let h = decoded.height();
                            if let Ok(jpeg) = encode_rgb_jpeg(decoded.as_raw(), w, h, 75) {
                                writer.send_packet(OUT_VIDEO_FRAME, &jpeg);
                            }
                        }
                    }
                }
            }
            _ => {
                if camera.is_some() {
                    camera = None;
                    eprintln!("[cristi-native][vision] Webcam stream closed.");
                }
                last_thumb = None;
            }
        }

        let elapsed = tick_start.elapsed();
        let interval = Duration::from_millis(1000);
        if elapsed < interval {
            thread::sleep(interval - elapsed);
        }
    }
}

pub fn capture_screen_once() -> Result<Vec<u8>, String> {
    let (jpeg, _) = capture_screen_with_thumb()?;
    Ok(jpeg)
}

fn capture_screen_with_thumb() -> Result<(Vec<u8>, Vec<u8>), String> {
    // Try DXGI Desktop Duplication first; fallback to GDI BitBlt if DXGI times out on static desktop
    if let Ok(res) = capture_dxgi() {
        return Ok(res);
    }
    capture_gdi_bitblt()
}

fn capture_dxgi() -> Result<(Vec<u8>, Vec<u8>), String> {
    unsafe {
        let factory: IDXGIFactory1 =
            CreateDXGIFactory1().map_err(|e| format!("DXGIFactory: {}", e))?;
        let adapter: IDXGIAdapter1 = factory
            .EnumAdapters1(0)
            .map_err(|e| format!("EnumAdapters1: {}", e))?;
        let output = adapter
            .EnumOutputs(0)
            .map_err(|e| format!("EnumOutputs: {}", e))?;
        let output1: IDXGIOutput1 = output
            .cast()
            .map_err(|e| format!("Output1 cast: {}", e))?;

        let mut device: Option<ID3D11Device> = None;
        let mut context: Option<ID3D11DeviceContext> = None;
        D3D11CreateDevice(
            &adapter,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )
        .map_err(|e| format!("D3D11CreateDevice: {}", e))?;

        let device = device.ok_or("No D3D11 device")?;
        let context = context.ok_or("No D3D11 context")?;

        let dupl: IDXGIOutputDuplication = output1
            .DuplicateOutput(&device)
            .map_err(|e| format!("DuplicateOutput: {}", e))?;

        let mut frame_info = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut resource = None;
        dupl.AcquireNextFrame(120, &mut frame_info, &mut resource)
            .map_err(|e| format!("AcquireNextFrame: {}", e))?;

        let resource = resource.ok_or("No DXGI resource")?;
        let tex: ID3D11Texture2D = resource
            .cast()
            .map_err(|e| format!("Texture2D cast: {}", e))?;

        let mut desc = D3D11_TEXTURE2D_DESC::default();
        tex.GetDesc(&mut desc);
        desc.Usage = D3D11_USAGE_STAGING;
        desc.BindFlags = 0;
        desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
        desc.MiscFlags = 0;

        let mut staging: Option<ID3D11Texture2D> = None;
        device
            .CreateTexture2D(&desc, None, Some(&mut staging))
            .map_err(|e| format!("CreateTexture2D: {}", e))?;
        let staging = staging.ok_or("No staging texture")?;

        context.CopyResource(&staging, &tex);
        let _ = dupl.ReleaseFrame();

        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        context
            .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
            .map_err(|e| format!("Map: {}", e))?;

        let width = desc.Width as usize;
        let height = desc.Height as usize;
        let pitch = mapped.RowPitch as usize;
        let src_ptr = mapped.pData as *const u8;

        let mut rgb = vec![0u8; width * height * 3];
        for y in 0..height {
            let row = std::slice::from_raw_parts(src_ptr.add(y * pitch), width * 4);
            let dst_row = &mut rgb[y * width * 3..(y + 1) * width * 3];
            for x in 0..width {
                dst_row[x * 3] = row[x * 4 + 2];     // R
                dst_row[x * 3 + 1] = row[x * 4 + 1]; // G
                dst_row[x * 3 + 2] = row[x * 4];     // B
            }
        }

        context.Unmap(&staging, 0);

        let thumb = make_thumb_16x16(&rgb, width, height);
        let jpeg = encode_rgb_jpeg(&rgb, width as u32, height as u32, 75)?;
        Ok((jpeg, thumb))
    }
}

fn capture_gdi_bitblt() -> Result<(Vec<u8>, Vec<u8>), String> {
    unsafe {
        let width = GetSystemMetrics(SM_CXSCREEN);
        let height = GetSystemMetrics(SM_CYSCREEN);
        if width <= 0 || height <= 0 {
            return Err("Invalid screen dimensions".to_string());
        }

        let hwnd = GetDesktopWindow();
        let hdc_screen = GetWindowDC(Some(hwnd));
        let hdc_mem = CreateCompatibleDC(Some(hdc_screen));
        let hbm = CreateCompatibleBitmap(hdc_screen, width, height);
        let old = SelectObject(hdc_mem, hbm.into());

        let ok = BitBlt(hdc_mem, 0, 0, width, height, Some(hdc_screen), 0, 0, SRCCOPY);
        if ok.is_err() {
            SelectObject(hdc_mem, old);
            let _ = DeleteObject(hbm.into());
            let _ = DeleteDC(hdc_mem);
            ReleaseDC(Some(hwnd), hdc_screen);
            return Err("BitBlt failed".to_string());
        }

        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height, // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let mut bgra = vec![0u8; (width * height * 4) as usize];
        GetDIBits(
            hdc_mem,
            hbm,
            0,
            height as u32,
            Some(bgra.as_mut_ptr() as *mut _),
            &mut bmi,
            DIB_RGB_COLORS,
        );

        SelectObject(hdc_mem, old);
        let _ = DeleteObject(hbm.into());
        let _ = DeleteDC(hdc_mem);
        ReleaseDC(Some(hwnd), hdc_screen);

        let w = width as usize;
        let h = height as usize;
        let mut rgb = vec![0u8; w * h * 3];
        for i in 0..(w * h) {
            rgb[i * 3] = bgra[i * 4 + 2];
            rgb[i * 3 + 1] = bgra[i * 4 + 1];
            rgb[i * 3 + 2] = bgra[i * 4];
        }

        let thumb = make_thumb_16x16(&rgb, w, h);
        let jpeg = encode_rgb_jpeg(&rgb, width as u32, height as u32, 75)?;
        Ok((jpeg, thumb))
    }
}

fn make_thumb_16x16(rgb: &[u8], w: usize, h: usize) -> Vec<u8> {
    let mut thumb = Vec::with_capacity(16 * 16);
    for ty in 0..16 {
        let sy = (ty * h) / 16;
        for tx in 0..16 {
            let sx = (tx * w) / 16;
            let idx = (sy * w + sx) * 3;
            let luma = ((rgb[idx] as u16 + rgb[idx + 1] as u16 + rgb[idx + 2] as u16) / 3) as u8;
            thumb.push(luma);
        }
    }
    thumb
}

fn encode_rgb_jpeg(rgb: &[u8], width: u32, height: u32, quality: u8) -> Result<Vec<u8>, String> {
    let mut buf = Cursor::new(Vec::new());
    let encoder = JpegEncoder::new_with_quality(&mut buf, quality);
    encoder
        .write_image(rgb, width, height, ColorType::Rgb8.into())
        .map_err(|e| format!("JPEG encode error: {}", e))?;
    Ok(buf.into_inner())
}
