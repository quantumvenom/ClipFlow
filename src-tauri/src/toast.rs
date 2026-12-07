#[cfg(not(windows))]
pub fn show_clip_saved(_: &str) {}

#[cfg(windows)]
pub use native::show_clip_saved;

#[cfg(windows)]
mod native {
    use std::cell::RefCell;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use windows::core::w;
    use windows::Win32::Foundation::*;
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::{HiDpi::*, WindowsAndMessaging::*};

    const UPDATE: u32 = WM_APP + 1;
    const TIMER: usize = 1;
    const LIFETIME_MS: u32 = 3000;

    struct Request {
        file: String,
        foreground: usize,
    }

    #[derive(Default)]
    struct Mailbox {
        window: usize,
        started: bool,
        pending: Option<Request>,
    }

    static MAILBOX: Mutex<Mailbox> = Mutex::new(Mailbox {
        window: 0,
        started: false,
        pending: None,
    });

    #[derive(Default)]
    struct Toast {
        file: String,
        dpi: u32,
        expires: Option<Instant>,
    }

    thread_local! {
        static TOAST: RefCell<Toast> = RefCell::default();
    }

    pub fn show_clip_saved(file: &str) {
        let foreground = unsafe { GetForegroundWindow() }.0 as usize;
        let mut mailbox = MAILBOX.lock().unwrap();
        mailbox.pending = Some(Request { file: file.into(), foreground });
        if !mailbox.started {
            match std::thread::Builder::new().name("clipflow-toast".into()).spawn(|| {
                if let Err(error) = unsafe { run() } {
                    log::warn!("[clipflow] toast window: {error}");
                }
                let mut m = MAILBOX.lock().unwrap();
                m.window = 0;
                m.started = false;
            }) {
                Ok(_) => mailbox.started = true,
                Err(error) => log::warn!("[clipflow] toast thread: {error}"),
            }
        }
        if mailbox.window != 0 {
            let _ = unsafe { PostMessageW(HWND(mailbox.window as _), UPDATE, WPARAM(0), LPARAM(0)) };
        }
    }

    unsafe fn run() -> windows::core::Result<()> {
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let instance = HINSTANCE(GetModuleHandleW(None)?.0);
        let class = w!("ClipFlowSavedToast");
        if RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(window_proc),
            hInstance: instance,
            lpszClassName: class,
            ..Default::default()
        }) == 0
        {
            let err = windows::core::Error::from_win32();
            if err.code() != ERROR_CLASS_ALREADY_EXISTS.to_hresult() {
                return Err(err);
            }
        }
        let hwnd = CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_LAYERED,
            class, w!("Clip saved"), WS_POPUP | WS_DISABLED, 0, 0, 0, 0,
            None, None, instance, None,
        )?;
        SetLayeredWindowAttributes(hwnd, COLORREF(0), 242, LWA_ALPHA)?;
        MAILBOX.lock().unwrap().window = hwnd.0 as usize;
        PostMessageW(hwnd, UPDATE, WPARAM(0), LPARAM(0))?;
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            DispatchMessageW(&msg);
        }
        Ok(())
    }

    fn placement(work: RECT, width: i32, height: i32, margin: i32) -> RECT {
        let right = (work.right - margin).max(work.left + width.min(work.right - work.left));
        let bottom = (work.bottom - margin).max(work.top + height.min(work.bottom - work.top));
        RECT {
            left: (right - width).max(work.left),
            top: (bottom - height).max(work.top),
            right,
            bottom,
        }
    }

    fn scale(px: i32, dpi: u32) -> i32 {
        (px * dpi as i32 + 48) / 96
    }

    unsafe fn show(hwnd: HWND, request: Request) {
        let monitor = MonitorFromWindow(HWND(request.foreground as _), MONITOR_DEFAULTTOPRIMARY);
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(monitor, &mut info).as_bool() {
            return;
        }
        let (mut dpi, mut y_dpi) = (96, 96);
        let _ = GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi, &mut y_dpi);
        let area = placement(info.rcWork, scale(328, dpi), scale(72, dpi), scale(20, dpi));
        let (width, height) = (area.right - area.left, area.bottom - area.top);
        TOAST.with(|toast| {
            *toast.borrow_mut() = Toast { file: request.file, dpi, expires: None };
        });
        let radius = scale(12, dpi);
        let region = CreateRoundRectRgn(0, 0, width + 1, height + 1, radius, radius);
        if !region.is_invalid() && SetWindowRgn(hwnd, region, false) == 0 {
            let _ = DeleteObject(region);
        }
        if SetWindowPos(hwnd, HWND_TOPMOST, area.left, area.top, width, height, SWP_NOACTIVATE | SWP_SHOWWINDOW).is_ok() {
            TOAST.with(|toast| toast.borrow_mut().expires = Some(Instant::now() + Duration::from_millis(LIFETIME_MS.into())));
            let _ = KillTimer(hwnd, TIMER);
            if SetTimer(hwnd, TIMER, LIFETIME_MS, None) == 0 {
                let _ = ShowWindow(hwnd, SW_HIDE);
            }
            let _ = InvalidateRect(hwnd, None, false);
        }
    }

    unsafe fn paint(hwnd: HWND) {
        let mut ps = PAINTSTRUCT::default();
        let dc = BeginPaint(hwnd, &mut ps);
        let mut client = RECT::default();
        let _ = GetClientRect(hwnd, &mut client);
        TOAST.with(|state| {
            let state = state.borrow();
            let px = |value| scale(value, state.dpi.max(96));
            let region = CreateRoundRectRgn(0, 0, client.right + 1, client.bottom + 1, px(12), px(12));
            let fill = CreateSolidBrush(COLORREF(0x00f0f2f1));
            let border = CreateSolidBrush(COLORREF(0x00c0c5c2));
            let dot = CreateSolidBrush(COLORREF(0x004e6f2f));
            let dot_region = CreateEllipticRgn(px(16), px(21), px(24), px(29));
            let _ = FillRgn(dc, region, fill);
            let _ = FrameRgn(dc, region, border, 1, 1);
            let _ = FillRgn(dc, dot_region, dot);
            let _ = SetBkMode(dc, TRANSPARENT);
            for (text, color, top, size, weight) in [
                ("Clip saved", 0x002b2724, 13, 17, 600),
                (state.file.as_str(), 0x006d6762, 37, 14, 400),
            ] {
                let font = CreateFontW(-px(size), 0, 0, 0, weight, 0, 0, 0, 1, 0, 0, 4, 0, w!("Segoe UI"));
                let old = SelectObject(dc, font);
                SetTextColor(dc, COLORREF(color));
                let mut bounds = RECT { left: px(36), top: px(top), right: client.right - px(16), bottom: client.bottom };
                let mut text: Vec<u16> = text.encode_utf16().collect();
                DrawTextW(dc, &mut text, &mut bounds, DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX);
                SelectObject(dc, old);
                let _ = DeleteObject(font);
            }
            let _ = DeleteObject(dot_region);
            let _ = DeleteObject(region);
            let _ = DeleteObject(fill);
            let _ = DeleteObject(border);
            let _ = DeleteObject(dot);
        });
        let _ = EndPaint(hwnd, &ps);
    }

    unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
        match msg {
            UPDATE => {
                let request = MAILBOX.lock().unwrap().pending.take();
                if let Some(request) = request {
                    show(hwnd, request);
                }
            }
            WM_PAINT => paint(hwnd),
            WM_NCHITTEST => return LRESULT(HTTRANSPARENT as isize),
            WM_MOUSEACTIVATE => return LRESULT(MA_NOACTIVATE as isize),
            WM_TIMER if wp.0 == TIMER => {
                let expires = TOAST.with(|toast| toast.borrow().expires);
                if let Some(expires) = expires {
                    let remaining = expires.saturating_duration_since(Instant::now());
                    if remaining.is_zero()
                        || SetTimer(hwnd, TIMER, remaining.as_nanos().div_ceil(1_000_000) as u32, None) == 0
                    {
                        let _ = KillTimer(hwnd, TIMER);
                        TOAST.with(|toast| toast.borrow_mut().expires = None);
                        let _ = ShowWindow(hwnd, SW_HIDE);
                    }
                }
            }
            _ => return DefWindowProcW(hwnd, msg, wp, lp),
        }
        LRESULT(0)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn places_and_clamps_to_work_area_on_negative_coordinate_monitor() {
            let work = RECT { left: -1920, top: 0, right: 0, bottom: 1040 };
            assert_eq!(placement(work, 328, 72, 20), RECT { left: -348, top: 948, right: -20, bottom: 1020 });
            assert_eq!(placement(work, 2000, 1100, 20), work);
        }
    }
}
