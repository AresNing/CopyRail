//! Debug-only integration check. Events stay inside the synthetic CopyRail
//! window. The isolated command allowlist rejects restore_clip before storage.
use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType, NSWindow};
use objc2_foundation::{NSPoint, NSString};
use std::{
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};

pub fn start(window: WebviewWindow) {
    thread::spawn(move || {
        let result = exercise(&window);
        match result {
            Ok(()) => eprintln!("Native rail keyboard passed"),
            Err(reason) => eprintln!("Native rail keyboard failed: {reason}"),
        }
        window.app_handle().exit(i32::from(result.is_err()));
    });
}

fn wait_for(
    window: &WebviewWindow,
    condition: &str,
    phase: &'static str,
) -> Result<(), &'static str> {
    let end = Instant::now() + Duration::from_secs(8);
    while Instant::now() < end {
        let (tx, rx) = mpsc::channel();
        let script = format!(
            r#"(() => {{
          const list = document.getElementById('history-results');
          const search = document.getElementById('history-search');
          const cards = document.querySelectorAll('.clip-card');
          const active = list?.getAttribute('aria-activedescendant');
          return Boolean(document.hasFocus() && list && search && ({condition}));
        }})()"#
        );
        window
            .eval_with_callback(script, move |json| {
                let _ = tx.send(json == "true");
            })
            .map_err(|_| phase)?;
        if rx.recv_timeout(Duration::from_secs(2)).map_err(|_| phase)? {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(50));
    }
    Err(phase)
}

fn key(window: &WebviewWindow, code: u16, text: &'static str) -> Result<(), &'static str> {
    let (tx, rx) = mpsc::channel();
    let main = window.clone();
    window.run_on_main_thread(move || {
        if main.label() != "main" || main.state::<crate::DesktopState>().native_test.is_none() {
            return;
        }
        let Ok(pointer) = main.ns_window() else { return };
        // SAFETY: the retained main window owns this NSWindow on the AppKit thread.
        let Some(native) = (unsafe { (pointer as *const NSWindow).as_ref() }) else { return };
        if !native.isKeyWindow() || !native.isVisible() { return; }
        let chars = NSString::from_str(text);
        for kind in [NSEventType::KeyDown, NSEventType::KeyUp] {
            let Some(event) = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
                kind, NSPoint::new(0., 0.), NSEventModifierFlags::empty(), 0., native.windowNumber(), None, &chars, &chars, false, code,
            ) else {return};
            native.sendEvent(&event);
        }
        let _ = tx.send(());
    }).map_err(|_| "schedule key")?;
    rx.recv_timeout(Duration::from_secs(2))
        .map_err(|_| "key window unavailable")
}

fn exercise(window: &WebviewWindow) -> Result<(), &'static str> {
    let first = "cards.length === 5 && document.activeElement === list && active === cards[0].id";
    wait_for(window, first, "initial focus")?;
    // Exercise the same hide/reopen path as the global shortcut.
    for visible in [false, true] {
        let (tx, rx) = mpsc::channel();
        let main = window.clone();
        window
            .run_on_main_thread(move || {
                let ok = crate::window::toggle_main_window(main.app_handle()).is_ok()
                    && main.is_visible().ok() == Some(visible);
                let _ = tx.send(ok);
            })
            .map_err(|_| "schedule toggle")?;
        if rx.recv_timeout(Duration::from_secs(3)) != Ok(true) {
            return Err("shortcut toggle");
        }
    }
    wait_for(window, first, "reopen focus")?;
    key(window, 124, "\u{f703}")?;
    wait_for(window, "active === cards[1]?.id", "right")?;
    key(window, 123, "\u{f702}")?;
    wait_for(window, first, "left")?;
    key(window, 36, "\r")?;
    wait_for(
        window,
        "document.querySelector('.error-banner')?.textContent.includes('隔离验证模式')",
        "isolated Return route",
    )?;
    key(window, 48, "\t")?;
    wait_for(window, "document.activeElement === search", "search focus")?;
    key(window, 0, "a")?;
    wait_for(
        window,
        "search.value === 'a' && document.activeElement === search",
        "search input",
    )?;
    Ok(())
}
