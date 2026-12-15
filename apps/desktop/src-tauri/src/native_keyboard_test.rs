//! Debug-only integration check. Events stay inside the synthetic CopyRail
//! window. The isolated command allowlist rejects restore_clip before storage.
use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType, NSWindow};
use objc2_foundation::{NSPoint, NSString};
use std::{
    sync::{OnceLock, mpsc},
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};

// Only the isolated keyboard runner installs a receiver. Never grant a write.
static RESTORES: OnceLock<mpsc::Sender<Option<String>>> = OnceLock::new();

pub fn observe_denial(command: &str, payload: &tauri::ipc::InvokeBody) {
    if let Some(tx) = RESTORES.get()
        && matches!(command, "restore_clip" | "restore_clips")
    {
        let _ = tx.send(single_restore(command, payload));
    }
}

fn single_restore(command: &str, payload: &tauri::ipc::InvokeBody) -> Option<String> {
    let tauri::ipc::InvokeBody::Json(body) = payload else {
        return None;
    };
    let request = &body["request"];
    if command != "restore_clip" || request["paste"] != true || request["plain_text"] != false {
        return None;
    }
    request["clip_id"].as_str().map(str::to_owned)
}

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
) -> Result<String, &'static str> {
    let mut last = String::new();
    let end = Instant::now() + Duration::from_secs(8);
    while Instant::now() < end {
        let (tx, rx) = mpsc::channel();
        let script = format!(
            r#"(() => {{
          const list = document.getElementById('history-results');
          const search = document.getElementById('history-search');
          const cards = document.querySelectorAll('.clip-card');
          const active = list?.getAttribute('aria-activedescendant');
          return {{ ok: Boolean(document.hasFocus() && list && search && ({condition})),
            focused: document.hasFocus(), element: document.activeElement?.id,
            count: cards.length, index: Array.from(cards).findIndex(c => c.id === active),
            selected: document.getElementById(active)?.dataset.dropClip ?? '' }};
        }})()"#
        );
        window
            .eval_with_callback(script, move |json| {
                let _ = tx.send(json);
            })
            .map_err(|_| phase)?;
        let Ok(json) = rx.recv_timeout(Duration::from_secs(2)) else {
            continue;
        };
        last = json;
        if let Ok(state) = serde_json::from_str::<serde_json::Value>(&last)
            && state["ok"] == true
        {
            return Ok(state["selected"].as_str().unwrap_or_default().to_owned());
        }
        thread::sleep(Duration::from_millis(50));
    }
    eprintln!("Keyboard state at {phase}: {last}");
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
    let (tx, restores) = mpsc::channel();
    RESTORES.set(tx).map_err(|_| "duplicate keyboard runner")?;
    let first = "cards.length === 5 && document.activeElement === list && active === cards[0].id";
    wait_for(window, first, "initial focus")?;
    // Leave the first card so a stale pre-reopen DOM cannot pass the next wait.
    key(window, 124, "\u{f703}")?;
    wait_for(window, "active === cards[1]?.id", "initial right")?;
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
    key(window, 124, "\u{f703}")?;
    let expected = wait_for(window, "active === cards[1]?.id", "select for Return")?;
    if expected.is_empty() || restores.try_recv().is_ok() {
        return Err("invalid selection or premature restore");
    }
    key(window, 36, "\r")?;
    let actual = restores
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "Return did not reach restore IPC")?;
    if actual.as_ref() != Some(&expected) {
        return Err("Return sent the wrong item or restore options");
    }
    key(window, 48, "\t")?;
    wait_for(window, "document.activeElement === search", "search focus")?;
    key(window, 0, "a")?;
    wait_for(
        window,
        "search.value === 'a' && document.activeElement === search",
        "search input",
    )?;
    if restores.try_recv().is_ok() {
        return Err("duplicate restore");
    }
    Ok(())
}

#[test]
fn return_requires_one_selected_clip_with_normal_paste_options() {
    use tauri::ipc::InvokeBody;
    let body = |paste: bool, plain: bool| {
        InvokeBody::Json(serde_json::json!({
            "request": {"clip_id": "second", "paste": paste, "plain_text": plain}
        }))
    };
    assert_eq!(
        single_restore("restore_clip", &body(true, false)).as_deref(),
        Some("second")
    );
    assert!(single_restore("restore_clips", &body(true, false)).is_none());
    assert!(single_restore("restore_clip", &body(false, false)).is_none());
    assert!(single_restore("restore_clip", &body(true, true)).is_none());
    assert!(single_restore("restore_clip", &InvokeBody::Json(serde_json::Value::Null)).is_none());
}
