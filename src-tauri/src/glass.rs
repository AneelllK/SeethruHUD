//! EXPERIMENTAL native "liquid glass" inside the lyric letters (macOS 26+).
//!
//! The HUD webview is transparent, so a real macOS glass view placed *below* it in the window's content view shows
//! through wherever the web view draws nothing. We make that view glass only inside the letters:
//! - JS rasterises the current lyric line's words into an alpha mask (white glyphs on transparent, device-pixel
//!   resolution, PNG) and sends it, with the line rect in CSS px, via [`set_lyric_glass_mask`] (at most ~12 / s);
//! - here the PNG is decoded (`NSImage` -> `CGImage`, no extra crates) and set as the contents of a `CALayer` used as
//!   the `mask` of an `NSGlassEffectView` that sits at the line rect. Only the letters show glass.
//! - The class is looked up at runtime (older systems do not have it): [`lyric_glass_supported`] tells JS, which then
//!   falls back to its CSS "liquid" glass.
//!
//! Limits (hence "experimental"): the mask is a snapshot of the line, so it can lag the words while they animate (the
//! web side therefore keeps the words static for this material and only fades the line); whether a layer mask on an
//! `NSGlassEffectView` clips its private glass rendering is an AppKit implementation detail and may differ between
//! OS builds. The view is created on first use, identified by `IDENT` (so there is never more than one), and is a
//! child of the HUD's content view: destroying the HUD window destroys the glass with it. All AppKit access
//! happens on the main thread.

use serde::Deserialize;
use tauri::ipc::{InvokeBody, Request};
use tauri::AppHandle;

/// The mask's rect, in CSS px relative to the HUD window (top-left origin).
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub struct GlassRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Largest rect edge accepted (px); anything beyond is a measuring bug.
const MAX_EDGE: f64 = 20_000.0;
/// Largest PNG accepted (bytes).
const MAX_PNG: usize = 12 * 1024 * 1024;
/// Fade duration, seconds.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const ANIM_SECS: f64 = 0.25;
const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

/// Validates a rect from JS: finite, at least 1 px each way, bounded.
pub fn sanitize(r: GlassRect) -> Option<GlassRect> {
    let ok = [r.x, r.y, r.w, r.h].iter().all(|v| v.is_finite());
    if !ok || r.w < 1.0 || r.h < 1.0 || r.w > MAX_EDGE || r.h > MAX_EDGE || r.x.abs() > MAX_EDGE || r.y.abs() > MAX_EDGE {
        return None;
    }
    Some(r)
}

/// "x,y,w,h" (the `x-glass-rect` header) -> a validated rect.
pub fn parse_rect(s: &str) -> Option<GlassRect> {
    let mut it = s.split(',').map(|p| p.trim().parse::<f64>());
    let (x, y, w, h) = (it.next()?.ok()?, it.next()?.ok()?, it.next()?.ok()?, it.next()?.ok()?);
    if it.next().is_some() {
        return None;
    }
    sanitize(GlassRect { x, y, w, h })
}

/// Strength 0..1 from JS (`x-glass-strength`); out-of-range is clamped, garbage becomes the default 0.6.
pub fn parse_strength(s: Option<&str>) -> f64 {
    match s.and_then(|v| v.trim().parse::<f64>().ok()) {
        Some(v) if v.is_finite() => v.clamp(0.0, 1.0),
        _ => 0.6,
    }
}

/// Strength 0..1 -> alpha of the whole glass view: a faint glass at 0, fully present at 1.
pub fn view_alpha(strength: f64) -> f64 {
    0.35 + 0.65 * strength.clamp(0.0, 1.0)
}

/// True when `png` starts with the PNG signature and is within the size limit.
pub fn looks_like_png(png: &[u8]) -> bool {
    png.len() > PNG_MAGIC.len() && png.len() <= MAX_PNG && png[..8] == PNG_MAGIC
}

/// A frame in the glass view's parent coordinates: (x, y, w, h).
pub type Frame4 = (f64, f64, f64, f64);

/// Converts a CSS rect (top-left origin, relative to the web view) to a frame in the web view's parent
/// coordinates. `web` is the web view's frame there; `flipped` says whether the parent's y axis points down
/// (AppKit default is up, with the origin bottom-left).
pub fn to_parent_frame(r: GlassRect, web: Frame4, flipped: bool) -> Frame4 {
    let (wx, wy, _ww, wh) = web;
    let y = if flipped { wy + r.y } else { wy + wh - (r.y + r.h) };
    (wx + r.x, y, r.w, r.h)
}

/// True when this system has `NSGlassEffectView` (macOS 26+).
#[cfg(target_os = "macos")]
fn glass_class_exists() -> bool {
    objc2::runtime::AnyClass::get(c"NSGlassEffectView").is_some()
}

/// True when the native glyph glass can be used (macOS 26+). JS shows its CSS "liquid" glass otherwise.
#[tauri::command]
pub fn lyric_glass_supported() -> bool {
    #[cfg(target_os = "macos")]
    {
        glass_class_exists()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Shows / updates the glass inside the letters. The raw request body is the PNG mask; headers carry
/// `x-glass-rect: x,y,w,h` (CSS px, top-left origin, relative to the HUD window) and `x-glass-strength: 0..1`.
/// An empty body or a missing / invalid rect hides it. Returns "ok" | "hidden" | "unsupported".
#[tauri::command]
pub fn set_lyric_glass_mask(app: AppHandle, request: Request<'_>) -> &'static str {
    let rect = request.headers().get("x-glass-rect").and_then(|v| v.to_str().ok()).and_then(parse_rect);
    let strength = parse_strength(request.headers().get("x-glass-strength").and_then(|v| v.to_str().ok()));
    let png = match request.body() {
        InvokeBody::Raw(bytes) if looks_like_png(bytes) => Some(bytes.clone()),
        _ => None,
    };
    apply_mask(&app, rect.zip(png), strength)
}

/// Shows the mask (rect + PNG) or hides the glass (None).
fn apply_mask(app: &AppHandle, mask: Option<(GlassRect, Vec<u8>)>, strength: f64) -> &'static str {
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        if !glass_class_exists() {
            return "unsupported";
        }
        let Some(window) = app.get_webview_window(crate::windows::HUD) else { return "unsupported" };
        let hidden = mask.is_none();
        let w = window.clone();
        let _ = window.run_on_main_thread(move || native::apply(&w, mask, strength));
        if hidden { "hidden" } else { "ok" }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, mask, strength);
        "unsupported"
    }
}

#[cfg(target_os = "macos")]
mod native {
    use std::ptr;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Duration;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, sel, AnyThread};
    use objc2_app_kit::{NSAnimationContext, NSImage, NSView, NSWindow, NSWindowOrderingMode};
    use objc2_foundation::{NSData, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString};
    use tauri::WebviewWindow;

    use super::{to_parent_frame, view_alpha, GlassRect, ANIM_SECS};

    /// Identifies the glass view among the content view's subviews.
    const IDENT: &str = "av-lyric-glass";
    /// Bumped by every show/hide so a delayed "set hidden" only applies if nothing changed since.
    static GENERATION: AtomicU64 = AtomicU64::new(0);

    fn rect(f: (f64, f64, f64, f64)) -> NSRect {
        NSRect::new(NSPoint::new(f.0, f.1), NSSize::new(f.2, f.3))
    }

    fn ident_of(view: &NSView) -> Option<String> {
        let id: Option<Retained<NSString>> = unsafe { msg_send![view, identifier] };
        id.map(|s| s.to_string())
    }

    /// The glass view in `content`, if it was created already.
    fn find(content: &NSView) -> Option<Retained<NSView>> {
        content.subviews().iter().find(|v| ident_of(v).as_deref() == Some(IDENT))
    }

    /// The web view (any subview that is not the glass) whose frame defines the CSS coordinate space.
    fn web_frame(content: &NSView) -> NSRect {
        for v in content.subviews().iter() {
            if ident_of(&v).as_deref() == Some(IDENT) {
                continue;
            }
            if v.class().name().to_string_lossy().contains("WebView") {
                return v.frame();
            }
        }
        content.bounds()
    }

    /// A new NSGlassEffectView below every sibling (behind the transparent web view), hidden until a mask arrives.
    fn make(content: &NSView) -> Option<Retained<NSView>> {
        let cls = AnyClass::get(c"NSGlassEffectView")?;
        // SAFETY: NSGlassEffectView is an NSView subclass; `new` returns an owned instance.
        let obj: Retained<AnyObject> = unsafe { msg_send![cls, new] };
        let view = unsafe { Retained::cast_unchecked::<NSView>(obj) };
        // Regular glass (style 0). Guarded: the selector set differs between OS builds.
        if view.respondsToSelector(sel!(setStyle:)) {
            let _: () = unsafe { msg_send![&*view, setStyle: 0isize] };
        }
        // Square corners: the glyph mask is the shape.
        if view.respondsToSelector(sel!(setCornerRadius:)) {
            let _: () = unsafe { msg_send![&*view, setCornerRadius: 0.0f64] };
        }
        view.setWantsLayer(true);
        let _: () = unsafe { msg_send![&*view, setIdentifier: &*NSString::from_str(IDENT)] };
        view.setAlphaValue(0.0);
        view.setHidden(true);
        content.addSubview_positioned_relativeTo(&view, NSWindowOrderingMode::Below, None);
        Some(view)
    }

    /// Decodes a PNG via NSImage (the caller takes the CGImage from it).
    fn decode(png: &[u8]) -> Option<Retained<NSImage>> {
        let data = NSData::with_bytes(png);
        NSImage::initWithData(NSImage::alloc(), &data)
    }

    /// Sets `png` as the contents of the layer mask of `view` (creating the mask layer on first use), framed to the
    /// view's bounds. Implicit layer animations are disabled so the mask never glides.
    fn set_mask(view: &NSView, png: &[u8], w: f64, h: f64, scale: f64) -> bool {
        let Some(img) = decode(png) else { return false };
        // SAFETY: a null proposed rect and no context / hints are valid arguments.
        let Some(cg) = (unsafe { img.CGImageForProposedRect_context_hints(ptr::null_mut(), None, None) }) else { return false };
        view.setWantsLayer(true);
        let layer: Option<Retained<AnyObject>> = unsafe { msg_send![view, layer] };
        let Some(layer) = layer else { return false };
        let Some(tx) = AnyClass::get(c"CATransaction") else { return false };
        let Some(layer_cls) = AnyClass::get(c"CALayer") else { return false };
        let _: () = unsafe { msg_send![tx, begin] };
        let _: () = unsafe { msg_send![tx, setDisableActions: Bool::YES] };
        let existing: Option<Retained<AnyObject>> = unsafe { msg_send![&*layer, mask] };
        let mask = existing.unwrap_or_else(|| {
            let m: Retained<AnyObject> = unsafe { msg_send![layer_cls, new] };
            // The glyph raster is stretched over the layer (it has exactly the layer's aspect ratio).
            let _: () = unsafe { msg_send![&*m, setContentsGravity: &*NSString::from_str("resize")] };
            let _: () = unsafe { msg_send![&*layer, setMask: &*m] };
            m
        });
        let _: () = unsafe { msg_send![&*mask, setFrame: rect((0.0, 0.0, w, h))] };
        let _: () = unsafe { msg_send![&*mask, setContentsScale: scale] };
        let cg_obj = Retained::as_ptr(&cg) as *mut AnyObject;
        let _: () = unsafe { msg_send![&*mask, setContents: cg_obj] };
        let _: () = unsafe { msg_send![tx, commit] };
        true
    }

    pub fn apply(window: &WebviewWindow, mask: Option<(GlassRect, Vec<u8>)>, strength: f64) {
        let Ok(ptr) = window.ns_window() else { return };
        // SAFETY: Tauri hands back a live NSWindow pointer; we are on the main thread.
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        let Some(content) = ns.contentView() else { return };
        let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;

        let Some((r, png)) = mask else {
            // Hide: fade out, then really hide (an alpha-0 effect view would keep rendering) unless shown again.
            let Some(view) = find(&content) else { return };
            if view.isHidden() {
                return;
            }
            let anim: Retained<AnyObject> = unsafe { msg_send![&*view, animator] };
            NSAnimationContext::beginGrouping();
            NSAnimationContext::currentContext().setDuration(ANIM_SECS * 0.8);
            let _: () = unsafe { msg_send![&*anim, setAlphaValue: 0.0f64] };
            NSAnimationContext::endGrouping();
            let w = window.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(320)).await;
                let w2 = w.clone();
                let _ = w.run_on_main_thread(move || hide_if_current(&w2, generation));
            });
            return;
        };

        let Some(view) = find(&content).or_else(|| make(&content)) else { return };
        let web = web_frame(&content);
        let frame = to_parent_frame(r, (web.origin.x, web.origin.y, web.size.width, web.size.height), content.isFlipped());
        let appear = view.isHidden();
        let scale = ns.backingScaleFactor();
        // Mask first, then reveal: the view is never visible with a stale mask.
        view.setFrame(rect(frame));
        if !set_mask(&view, &png, r.w, r.h, scale) {
            return;
        }
        let alpha = view_alpha(strength);
        if appear {
            view.setAlphaValue(0.0);
            view.setHidden(false);
        }
        NSAnimationContext::beginGrouping();
        NSAnimationContext::currentContext().setDuration(ANIM_SECS);
        let anim: Retained<AnyObject> = unsafe { msg_send![&*view, animator] };
        let _: () = unsafe { msg_send![&*anim, setAlphaValue: alpha] };
        NSAnimationContext::endGrouping();
    }

    fn hide_if_current(window: &WebviewWindow, generation: u64) {
        if GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        let Ok(ptr) = window.ns_window() else { return };
        // SAFETY: as in `apply`.
        let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        let Some(content) = ns.contentView() else { return };
        if let Some(view) = find(&content) {
            view.setHidden(true);
        }
    }
}

// ---- self-test -----------------------------------------------------------------------------------------

#[cfg(any(debug_assertions, test))]
/// CRC-32 (IEEE, as used by PNG chunks).
fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = if crc & 1 != 0 { (crc >> 1) ^ 0xEDB8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

#[cfg(any(debug_assertions, test))]
/// Adler-32 (zlib trailer).
fn adler32(data: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for &d in data {
        a = (a + d as u32) % 65_521;
        b = (b + a) % 65_521;
    }
    (b << 16) | a
}

#[cfg(any(debug_assertions, test))]
fn png_chunk(out: &mut Vec<u8>, kind: &[u8; 4], body: &[u8]) {
    out.extend_from_slice(&(body.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(kind);
    out.extend_from_slice(body);
    let crc = crc32(&out[start..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

#[cfg(any(debug_assertions, test))]
/// Encodes 8-bit RGBA pixels (`w * h * 4` bytes) as a PNG using uncompressed (stored) deflate blocks: no crates needed.
pub fn encode_png_rgba(w: u32, h: u32, rgba: &[u8]) -> Vec<u8> {
    let mut raw = Vec::with_capacity((w as usize * 4 + 1) * h as usize);
    for row in rgba.chunks(w as usize * 4) {
        raw.push(0); // filter: none
        raw.extend_from_slice(row);
    }
    let mut z = vec![0x78, 0x01];
    let mut blocks = raw.chunks(65_535).peekable();
    while let Some(block) = blocks.next() {
        z.push(if blocks.peek().is_none() { 1 } else { 0 });
        z.extend_from_slice(&(block.len() as u16).to_le_bytes());
        z.extend_from_slice(&(!(block.len() as u16)).to_le_bytes());
        z.extend_from_slice(block);
    }
    z.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut out = PNG_MAGIC.to_vec();
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA
    png_chunk(&mut out, b"IHDR", &ihdr);
    png_chunk(&mut out, b"IDAT", &z);
    png_chunk(&mut out, b"IEND", &[]);
    out
}

#[cfg(any(debug_assertions, test))]
/// 5x7 bitmap letters for the self-test mask.
fn glyph(c: char) -> [u8; 7] {
    match c {
        'G' => [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01110],
        'L' => [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
        'A' => [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
        'S' => [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
        _ => [0; 7],
    }
}

#[cfg(any(debug_assertions, test))]
/// White letters on transparent: the word, each pixel of the 5x7 font drawn as a `scale` px square. Returns (w, h, png).
pub fn test_mask(word: &str, scale: u32) -> (u32, u32, Vec<u8>) {
    let n = word.chars().count() as u32;
    let cols = n * 6 - 1;
    let (w, h) = (cols * scale, 7 * scale);
    let mut px = vec![0u8; (w * h * 4) as usize];
    for (ci, ch) in word.chars().enumerate() {
        let g = glyph(ch);
        for (row, bits) in g.iter().enumerate() {
            for col in 0..5u32 {
                if bits & (0b10000 >> col) == 0 {
                    continue;
                }
                let (x0, y0) = ((ci as u32 * 6 + col) * scale, row as u32 * scale);
                for y in y0..y0 + scale {
                    for x in x0..x0 + scale {
                        let i = ((y * w + x) * 4) as usize;
                        px[i..i + 4].copy_from_slice(&[255, 255, 255, 255]);
                    }
                }
            }
        }
    }
    (w, h, encode_png_rgba(w, h, &px))
}

/// Manual check of the native glyph glass: with `AV_GLASS_TEST=1` (and `AV_OPEN=hud`), shows a static mask of the word
/// "GLASS" 2 s after launch, moves it at 4 s and hides it at 6 s, logging what Rust answered.
#[cfg(debug_assertions)]
pub fn maybe_selftest(app: &AppHandle) {
    if crate::test_env("AV_GLASS_TEST").map(|v| v != "1").unwrap_or(true) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let (w, h, png) = test_mask("GLASS", 24);
        let at = |x: f64, y: f64| Some((GlassRect { x, y, w: w as f64, h: h as f64 }, png.clone()));
        let steps: [(u64, Option<(GlassRect, Vec<u8>)>); 3] = [(2, at(200.0, 300.0)), (2, at(300.0, 440.0)), (2, None)];
        println!("[glass-test] supported={}", lyric_glass_supported());
        for (wait, mask) in steps {
            std::thread::sleep(std::time::Duration::from_secs(wait));
            let shown = mask.is_some();
            let answer = apply_mask(&app, mask, 0.8);
            println!("[glass-test] mask={} -> {answer}", if shown { "some" } else { "none" });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(x: f64, y: f64, w: f64, h: f64) -> GlassRect {
        GlassRect { x, y, w, h }
    }

    #[test]
    fn sanitize_rejects_bad_rects() {
        assert!(sanitize(r(0.0, 0.0, 0.5, 10.0)).is_none());
        assert!(sanitize(r(f64::NAN, 0.0, 10.0, 10.0)).is_none());
        assert!(sanitize(r(0.0, 0.0, 10.0, f64::INFINITY)).is_none());
        assert!(sanitize(r(0.0, 0.0, 1e9, 10.0)).is_none());
        assert_eq!(sanitize(r(5.0, 6.0, 100.0, 40.0)), Some(r(5.0, 6.0, 100.0, 40.0)));
    }

    #[test]
    fn parses_the_rect_header() {
        assert_eq!(parse_rect("10,20.5,300,80"), Some(r(10.0, 20.5, 300.0, 80.0)));
        assert_eq!(parse_rect(" 10, 20 ,300, 80 "), Some(r(10.0, 20.0, 300.0, 80.0)));
        assert_eq!(parse_rect("10,20,300"), None);
        assert_eq!(parse_rect("10,20,300,80,1"), None);
        assert_eq!(parse_rect("a,b,c,d"), None);
        assert_eq!(parse_rect("10,20,0,80"), None);
        assert_eq!(parse_rect(""), None);
    }

    #[test]
    fn strength_is_clamped_with_a_default() {
        assert_eq!(parse_strength(Some("0.25")), 0.25);
        assert_eq!(parse_strength(Some("7")), 1.0);
        assert_eq!(parse_strength(Some("-2")), 0.0);
        assert_eq!(parse_strength(Some("nope")), 0.6);
        assert_eq!(parse_strength(None), 0.6);
        assert!((view_alpha(0.0) - 0.35).abs() < 1e-9);
        assert!((view_alpha(1.0) - 1.0).abs() < 1e-9);
        assert!((view_alpha(9.0) - 1.0).abs() < 1e-9);
    }

    #[test]
    fn png_sniffing() {
        let (_, _, png) = test_mask("GLASS", 4);
        assert!(looks_like_png(&png));
        assert!(!looks_like_png(&[]));
        assert!(!looks_like_png(b"not a png at all"));
        assert!(!looks_like_png(&PNG_MAGIC));
    }

    #[test]
    fn checksums_match_known_values() {
        assert_eq!(crc32(b"IEND"), 0xAE42_6082);
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(adler32(b"Wikipedia"), 0x11E6_0398);
    }

    #[test]
    fn encodes_a_wellformed_png() {
        let px = vec![255u8; 3 * 2 * 4];
        let png = encode_png_rgba(3, 2, &px);
        assert_eq!(&png[..8], &PNG_MAGIC);
        // IHDR: length 13, type, width 3, height 2, 8-bit RGBA.
        assert_eq!(&png[8..12], &13u32.to_be_bytes());
        assert_eq!(&png[12..16], b"IHDR");
        assert_eq!(&png[16..20], &3u32.to_be_bytes());
        assert_eq!(&png[20..24], &2u32.to_be_bytes());
        assert_eq!(&png[24..29], &[8, 6, 0, 0, 0]);
        // Ends with an IEND chunk and its CRC.
        assert_eq!(&png[png.len() - 8..png.len() - 4], b"IEND");
        assert_eq!(&png[png.len() - 4..], &0xAE42_6082u32.to_be_bytes());
    }

    #[test]
    fn large_images_split_into_several_deflate_blocks() {
        let (w, h, png) = test_mask("GLASS", 24);
        assert_eq!((w, h), (29 * 24, 7 * 24));
        // 168 rows * (1 + 696 * 4) bytes > 65535: more than one stored block.
        assert!(png.len() > 168 * (1 + 696 * 4));
        assert!(looks_like_png(&png));
    }

    #[test]
    fn converts_to_bottom_left_origin() {
        // 1000x800 web view at the origin; a 100x50 box 20 px from the top and 30 from the left.
        let f = to_parent_frame(r(30.0, 20.0, 100.0, 50.0), (0.0, 0.0, 1000.0, 800.0), false);
        assert_eq!(f, (30.0, 730.0, 100.0, 50.0));
    }

    #[test]
    fn keeps_top_left_origin_when_flipped() {
        let f = to_parent_frame(r(30.0, 20.0, 100.0, 50.0), (0.0, 0.0, 1000.0, 800.0), true);
        assert_eq!(f, (30.0, 20.0, 100.0, 50.0));
    }

    #[test]
    fn honours_the_web_view_offset() {
        let f = to_parent_frame(r(10.0, 10.0, 20.0, 20.0), (5.0, 7.0, 400.0, 300.0), false);
        assert_eq!(f, (15.0, 7.0 + 300.0 - 30.0, 20.0, 20.0));
        let g = to_parent_frame(r(10.0, 10.0, 20.0, 20.0), (5.0, 7.0, 400.0, 300.0), true);
        assert_eq!(g, (15.0, 17.0, 20.0, 20.0));
    }
}
