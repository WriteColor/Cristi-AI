use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use crossbeam_channel::{bounded, Receiver, Sender};
use serde::Deserialize;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject, AC_SRC_ALPHA,
    AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, DIB_RGB_COLORS,
};
use windows::Win32::Graphics::GdiPlus::{
    GdipCreateFont, GdipCreateFontFamilyFromName, GdipCreateFromHDC, GdipCreatePen1,
    GdipCreateSolidFill, GdipCreateStringFormat, GdipDeleteBrush, GdipDeleteFont,
    GdipDeleteFontFamily, GdipDeleteGraphics, GdipDeletePen, GdipDeleteStringFormat,
    GdipDrawEllipseI, GdipDrawLineI, GdipDrawRectangleI, GdipDrawString, GdipFillEllipseI,
    GdipFillRectangleI, GdipSetSmoothingMode, GdipSetTextRenderingHint, GdiplusShutdown,
    GdiplusStartup, GdiplusStartupInput, GpBrush, GpFont, GpFontFamily, GpGraphics, GpPen,
    GpStringFormat, RectF, SmoothingModeAntiAlias, TextRenderingHintAntiAliasGridFit, UnitPixel,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetCursorPos, GetSystemMetrics,
    PeekMessageW, RegisterClassW, ShowWindow, TranslateMessage, UpdateLayeredWindow,
    CS_HREDRAW, CS_VREDRAW, MSG, PM_REMOVE, SM_CXSCREEN, SM_CYSCREEN, SW_HIDE, SW_SHOWNOACTIVATE,
    ULW_ALPHA, WM_DESTROY, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

use crate::protocol::StdoutWriter;

#[derive(Debug, Clone, Deserialize)]
pub struct GuideAnnotation {
    #[serde(rename = "type")]
    pub kind: String, // "box" | "circle" | "arrow" | "text"
    pub x: f32,       // 0..1000
    pub y: f32,       // 0..1000
    #[serde(default)]
    pub width: f32,   // 0..1000 (for box/circle)
    #[serde(default)]
    pub height: f32,  // 0..1000 (for box/circle)
    #[serde(default)]
    pub to_x: f32,    // 0..1000 (for arrow)
    #[serde(default)]
    pub to_y: f32,    // 0..1000 (for arrow)
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub color: String, // "cyan" | "magenta" | "yellow" | "green" | "red"
}

#[derive(Debug, Clone, Deserialize)]
pub struct GuidePayload {
    pub annotations: Vec<GuideAnnotation>,
    #[serde(default = "default_duration")]
    pub duration_ms: u64,
}

fn default_duration() -> u64 {
    10_000
}

pub enum OverlayCommand {
    Draw(GuidePayload),
    Clear,
    Shutdown,
}

pub struct OverlayHandle {
    pub cmd_tx: Sender<OverlayCommand>,
}

struct HitZone {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

pub fn start_overlay(writer: StdoutWriter) -> OverlayHandle {
    let (cmd_tx, cmd_rx) = bounded::<OverlayCommand>(32);

    thread::Builder::new()
        .name("cristi-overlay".to_string())
        .spawn(move || {
            overlay_thread(cmd_rx, writer);
        })
        .expect("Failed to spawn overlay thread");

    OverlayHandle { cmd_tx }
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_DESTROY {
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn parse_argb(color_name: &str) -> u32 {
    match color_name.to_lowercase().as_str() {
        "magenta" | "purple" => 0xFFE84393,
        "yellow" | "amber" => 0xFFFDCB6E,
        "green" => 0xFF00E676,
        "red" => 0xFFFF5252,
        _ => 0xFF00E5FF, // bright cyan default
    }
}

fn to_wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn overlay_thread(cmd_rx: Receiver<OverlayCommand>, writer: StdoutWriter) {
    unsafe {
        let mut gp_token: usize = 0;
        let gp_input = GdiplusStartupInput {
            GdiplusVersion: 1,
            ..Default::default()
        };
        if GdiplusStartup(&mut gp_token, &gp_input, ptr::null_mut()) != windows::Win32::Graphics::GdiPlus::Status(0) {
            eprintln!("[cristi-native][overlay] GdiplusStartup failed.");
            return;
        }

        let hinstance: HINSTANCE = GetModuleHandleW(None).unwrap_or_default().into();
        let class_name = to_wide("CristiVisualGuideOverlay");

        let wc = WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(wnd_proc),
            hInstance: hinstance,
            lpszClassName: PCWSTR(class_name.as_ptr()),
            ..Default::default()
        };
        RegisterClassW(&wc);

        let screen_w = GetSystemMetrics(SM_CXSCREEN).max(1);
        let screen_h = GetSystemMetrics(SM_CYSCREEN).max(1);

        let hwnd = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            PCWSTR(class_name.as_ptr()),
            PCWSTR(to_wide("Cristi Guide").as_ptr()),
            WS_POPUP,
            0,
            0,
            screen_w,
            screen_h,
            None,
            None,
            Some(hinstance),
            None,
        )
        .unwrap_or_default();

        if hwnd.0.is_null() {
            GdiplusShutdown(gp_token);
            eprintln!("[cristi-native][overlay] CreateWindowExW failed.");
            return;
        }

        eprintln!(
            "[cristi-native][overlay] Click-through overlay ready ({}x{} physical px).",
            screen_w, screen_h
        );

        let mut active = false;
        let mut expires_at = Instant::now();
        let mut hit_zones: Vec<HitZone> = Vec::new();
        let mut was_lbutton_down = false;
        let running = Arc::new(AtomicBool::new(true));

        while running.load(Ordering::Relaxed) {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, Some(hwnd), 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }

            while let Ok(cmd) = cmd_rx.try_recv() {
                match cmd {
                    OverlayCommand::Draw(payload) => {
                        let sw = GetSystemMetrics(SM_CXSCREEN).max(1);
                        let sh = GetSystemMetrics(SM_CYSCREEN).max(1);
                        hit_zones = render_overlay(hwnd, sw, sh, &payload.annotations);
                        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                        active = true;
                        let dur = if payload.duration_ms == 0 {
                            10_000
                        } else {
                            payload.duration_ms
                        };
                        expires_at = Instant::now() + Duration::from_millis(dur);
                        was_lbutton_down = (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0;
                    }
                    OverlayCommand::Clear => {
                        if active {
                            let _ = ShowWindow(hwnd, SW_HIDE);
                            active = false;
                            hit_zones.clear();
                            writer.send_status("OVERLAY_CLEARED");
                        }
                    }
                    OverlayCommand::Shutdown => {
                        running.store(false, Ordering::Relaxed);
                        break;
                    }
                }
            }

            if active {
                // 1. Auto-clear on timeout (e.g., 10s)
                if Instant::now() >= expires_at {
                    let _ = ShowWindow(hwnd, SW_HIDE);
                    active = false;
                    hit_zones.clear();
                    writer.send_status("OVERLAY_CLEARED");
                } else {
                    // 2. Auto-clear when user clicks inside any marked zone
                    let is_down = (GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16 & 0x8000) != 0;
                    if is_down && !was_lbutton_down {
                        let mut pt = POINT::default();
                        if GetCursorPos(&mut pt).is_ok() {
                            let clicked_zone = hit_zones.iter().any(|z| {
                                pt.x >= z.left - 16
                                    && pt.x <= z.right + 16
                                    && pt.y >= z.top - 16
                                    && pt.y <= z.bottom + 16
                            });
                            if clicked_zone {
                                let _ = ShowWindow(hwnd, SW_HIDE);
                                active = false;
                                hit_zones.clear();
                                writer.send_status("OVERLAY_CLEARED");
                            }
                        }
                    }
                    was_lbutton_down = is_down;
                }
            }

            thread::sleep(Duration::from_millis(30));
        }

        GdiplusShutdown(gp_token);
    }
}

unsafe fn render_overlay(
    hwnd: HWND,
    width: i32,
    height: i32,
    annotations: &[GuideAnnotation],
) -> Vec<HitZone> {
    let mut zones = Vec::new();

    let hdc_mem = CreateCompatibleDC(None);
    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };

    let mut bits: *mut std::ffi::c_void = ptr::null_mut();
    let hbm = CreateDIBSection(Some(hdc_mem), &bmi, DIB_RGB_COLORS, &mut bits, None, 0);
    let Ok(hbm) = hbm else {
        let _ = DeleteDC(hdc_mem);
        return zones;
    };

    if !bits.is_null() {
        ptr::write_bytes(bits, 0, (width * height * 4) as usize);
    }

    let old_bm = SelectObject(hdc_mem, hbm.into());

    let mut graphics: *mut GpGraphics = ptr::null_mut();
    if GdipCreateFromHDC(hdc_mem, &mut graphics) == windows::Win32::Graphics::GdiPlus::Status(0) && !graphics.is_null() {
        let _ = GdipSetSmoothingMode(graphics, SmoothingModeAntiAlias);
        let _ = GdipSetTextRenderingHint(graphics, TextRenderingHintAntiAliasGridFit);

        let font_family_name = to_wide("Segoe UI");
        let mut font_family: *mut GpFontFamily = ptr::null_mut();
        let _ = GdipCreateFontFamilyFromName(
            PCWSTR(font_family_name.as_ptr()),
            ptr::null_mut(),
            &mut font_family,
        );
        let mut font: *mut GpFont = ptr::null_mut();
        if !font_family.is_null() {
            let _ = GdipCreateFont(font_family, 22.0, 1, UnitPixel, &mut font); // Bold 22px (crisp on 2.5K 150%)
        }
        let mut str_fmt: *mut GpStringFormat = ptr::null_mut();
        let _ = GdipCreateStringFormat(0, 0, &mut str_fmt);

        let sx = width as f32 / 1000.0;
        let sy = height as f32 / 1000.0;

        for ann in annotations {
            let argb = parse_argb(&ann.color);
            let mut pen: *mut GpPen = ptr::null_mut();
            let _ = GdipCreatePen1(argb, 4.5, UnitPixel, &mut pen);

            let x = (ann.x * sx).round() as i32;
            let y = (ann.y * sy).round() as i32;
            let w = (ann.width * sx).round().max(16.0) as i32;
            let h = (ann.height * sy).round().max(16.0) as i32;

            match ann.kind.as_str() {
                "box" => {
                    // Subtle translucent highlight fill
                    let fill_argb = (0x24 << 24) | (argb & 0x00FF_FFFF);
                    let mut fill_brush: *mut GpBrush = ptr::null_mut();
                    let _ = GdipCreateSolidFill(fill_argb, &mut fill_brush as *mut _ as *mut _);
                    if !fill_brush.is_null() {
                        let _ = GdipFillRectangleI(graphics, fill_brush, x, y, w, h);
                        let _ = GdipDeleteBrush(fill_brush);
                    }
                    if !pen.is_null() {
                        let _ = GdipDrawRectangleI(graphics, pen, x, y, w, h);
                    }
                    zones.push(HitZone {
                        left: x,
                        top: y,
                        right: x + w,
                        bottom: y + h,
                    });
                }
                "circle" => {
                    let fill_argb = (0x24 << 24) | (argb & 0x00FF_FFFF);
                    let mut fill_brush: *mut GpBrush = ptr::null_mut();
                    let _ = GdipCreateSolidFill(fill_argb, &mut fill_brush as *mut _ as *mut _);
                    if !fill_brush.is_null() {
                        let _ = GdipFillEllipseI(graphics, fill_brush, x, y, w, h);
                        let _ = GdipDeleteBrush(fill_brush);
                    }
                    if !pen.is_null() {
                        let _ = GdipDrawEllipseI(graphics, pen, x, y, w, h);
                    }
                    zones.push(HitZone {
                        left: x,
                        top: y,
                        right: x + w,
                        bottom: y + h,
                    });
                }
                "arrow" => {
                    let tx = (ann.to_x * sx).round() as i32;
                    let ty = (ann.to_y * sy).round() as i32;
                    if !pen.is_null() {
                        let _ = GdipDrawLineI(graphics, pen, x, y, tx, ty);
                        // Arrowhead
                        let dx = (tx - x) as f32;
                        let dy = (ty - y) as f32;
                        let angle = dy.atan2(dx);
                        let head_len = 22.0f32;
                        let a1 = angle + std::f32::consts::PI * 0.82;
                        let a2 = angle - std::f32::consts::PI * 0.82;
                        let p1x = (tx as f32 + head_len * a1.cos()).round() as i32;
                        let p1y = (ty as f32 + head_len * a1.sin()).round() as i32;
                        let p2x = (tx as f32 + head_len * a2.cos()).round() as i32;
                        let p2y = (ty as f32 + head_len * a2.sin()).round() as i32;
                        let _ = GdipDrawLineI(graphics, pen, tx, ty, p1x, p1y);
                        let _ = GdipDrawLineI(graphics, pen, tx, ty, p2x, p2y);
                    }
                    zones.push(HitZone {
                        left: tx - 30,
                        top: ty - 30,
                        right: tx + 30,
                        bottom: ty + 30,
                    });
                }
                _ => {
                    zones.push(HitZone {
                        left: x,
                        top: y,
                        right: x + 160,
                        bottom: y + 40,
                    });
                }
            }

            if !ann.label.is_empty() && !font.is_null() {
                let label_y = (y - 38).max(8);
                let label_w = (ann.label.len() as i32 * 13 + 24).min(width - x - 10).max(100);
                let label_h = 34;

                let mut bg_brush: *mut GpBrush = ptr::null_mut();
                let _ = GdipCreateSolidFill(0xDD14141C, &mut bg_brush as *mut _ as *mut _);
                if !bg_brush.is_null() {
                    let _ = GdipFillRectangleI(graphics, bg_brush, x, label_y, label_w, label_h);
                    let _ = GdipDeleteBrush(bg_brush);
                }

                let mut txt_brush: *mut GpBrush = ptr::null_mut();
                let _ = GdipCreateSolidFill(0xFFFFFFFF, &mut txt_brush as *mut _ as *mut _);
                if !txt_brush.is_null() {
                    let wide_lbl = to_wide(&ann.label);
                    let layout = RectF {
                        X: (x + 10) as f32,
                        Y: (label_y + 4) as f32,
                        Width: (label_w - 16) as f32,
                        Height: label_h as f32,
                    };
                    let _ = GdipDrawString(
                        graphics,
                        PCWSTR(wide_lbl.as_ptr()),
                        -1,
                        font,
                        &layout,
                        str_fmt,
                        txt_brush,
                    );
                    let _ = GdipDeleteBrush(txt_brush);
                }
            }

            if !pen.is_null() {
                let _ = GdipDeletePen(pen);
            }
        }

        if !str_fmt.is_null() {
            let _ = GdipDeleteStringFormat(str_fmt);
        }
        if !font.is_null() {
            let _ = GdipDeleteFont(font);
        }
        if !font_family.is_null() {
            let _ = GdipDeleteFontFamily(font_family);
        }
        let _ = GdipDeleteGraphics(graphics);
    }

    let pt_dst = POINT { x: 0, y: 0 };
    let size = SIZE {
        cx: width,
        cy: height,
    };
    let pt_src = POINT { x: 0, y: 0 };
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };

    let _ = UpdateLayeredWindow(
        hwnd,
        None,
        Some(&pt_dst),
        Some(&size),
        Some(hdc_mem),
        Some(&pt_src),
        COLORREF(0),
        Some(&blend),
        ULW_ALPHA,
    );

    SelectObject(hdc_mem, old_bm);
    let _ = DeleteObject(hbm.into());
    let _ = DeleteDC(hdc_mem);

    zones
}
