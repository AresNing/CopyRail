//! Read an installed application's icon only, never launch or enumerate apps.
use std::{
    sync::{LazyLock, RwLock},
    time::Instant,
};

#[allow(dead_code)]
#[path = "../../src/source_icon.rs"]
pub(crate) mod policy;

// Only encoded PNG bytes cross threads. AppKit lookups and drawing stay on
// the main thread, outside the lock.
static CACHE: LazyLock<RwLock<policy::IconCache<Vec<u8>>>> = LazyLock::new(Default::default);

fn now_ms() -> u64 {
    static START: LazyLock<Instant> = LazyLock::new(Instant::now);
    u64::try_from(START.elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// A cached miss also skips the AppKit round trip until its shorter TTL expires.
pub fn cached_result(bundle_id: &str) -> Option<Option<Vec<u8>>> {
    CACHE.read().ok()?.get(bundle_id, now_ms()).cloned()
}

/// Read-only warm-cache path for latency-sensitive drag startup.
pub fn cached(bundle_id: &str) -> Option<Vec<u8>> {
    cached_result(bundle_id).flatten()
}

#[cfg(target_os = "macos")]
pub fn load(bundle_id: &str) -> Result<Option<Vec<u8>>, String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::NSString;
    MainThreadMarker::new().ok_or("来源图标必须在主线程读取。")?;
    if !policy::valid_bundle_id(bundle_id) {
        return Ok(None);
    }
    // An earlier queued job may have populated this entry in the meantime.
    if let Some(value) = cached_result(bundle_id) {
        return Ok(value);
    }
    let workspace = NSWorkspace::sharedWorkspace();
    let bytes = if let Some(url) =
        workspace.URLForApplicationWithBundleIdentifier(&NSString::from_str(bundle_id))
        && url.isFileURL()
        && let Some(path) = url.path()
    {
        Some(render(&workspace.iconForFile(&path))?)
    } else {
        None
    };
    if let Ok(mut cache) = CACHE.write() {
        cache.insert(bundle_id.to_owned(), bytes.clone(), now_ms());
    }
    Ok(bytes)
}

#[cfg(target_os = "macos")]
fn render(icon: &objc2_app_kit::NSImage) -> Result<Vec<u8>, String> {
    use objc2::AnyThread;
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSCompositingOperation, NSDeviceRGBColorSpace,
        NSGraphicsContext,
    };
    use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize};
    let bitmap = unsafe {
        NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(), std::ptr::null_mut(), 64, 64, 8, 4, true, false, NSDeviceRGBColorSpace, 0, 0,
        )
    }.ok_or("无法创建来源图标位图。")?;
    let context = NSGraphicsContext::graphicsContextWithBitmapImageRep(&bitmap)
        .ok_or("无法创建图标绘图上下文。")?;
    NSGraphicsContext::saveGraphicsState_class();
    NSGraphicsContext::setCurrentContext(Some(&context));
    unsafe {
        icon.drawInRect_fromRect_operation_fraction_respectFlipped_hints(
            NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(64.0, 64.0)),
            NSRect::new(NSPoint::new(0.0, 0.0), icon.size()),
            NSCompositingOperation::Copy,
            1.0,
            false,
            None,
        );
    }
    NSGraphicsContext::restoreGraphicsState_class();
    let bytes = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }
    .ok_or("无法编码来源图标。")?
    .to_vec();
    if bytes.len() > policy::MAX_ICON_BYTES {
        return Err("来源图标超过显示预算。".into());
    }
    Ok(bytes)
}

#[cfg(not(target_os = "macos"))]
pub fn load(_bundle_id: &str) -> Result<Option<Vec<u8>>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn worker_reads_distinguish_warm_icons_negative_results_and_unknown_keys() {
        {
            let mut cache = CACHE.write().expect("cache write");
            cache.insert("test.icon".into(), Some(vec![1, 2, 3]), now_ms());
            cache.insert("test.absent".into(), None, now_ms());
        }
        std::thread::spawn(|| {
            assert_eq!(cached_result("test.icon"), Some(Some(vec![1, 2, 3])));
            assert_eq!(cached_result("test.absent"), Some(None));
            assert_eq!(cached_result("test.unknown"), None);
            assert_eq!(cached("test.icon"), Some(vec![1, 2, 3]));
            assert_eq!(cached("test.absent"), None);
        })
        .join()
        .expect("read-only worker");
    }
}
