//! Built-in system-audio capture: streams the Core Audio
//! process tap (see `systap`) to every webview that subscribed, as raw
//! little-endian f32 mono PCM chunks of ~20 ms over a Tauri channel. The
//! webview plays them into its Web Audio graph (silently) and analyses them
//! exactly like a microphone input. The tap runs only while someone listens.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::systap::{self, SystemTap};

const FLUSH_EVERY: Duration = Duration::from_millis(20);
/// Drop audio rather than grow without bound if nobody drains it.
const MAX_PENDING: usize = 48_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    supported: bool,
    running: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Started {
    sample_rate: f64,
}

struct Running {
    _tap: SystemTap,
    sample_rate: f64,
    subscribers: Arc<Mutex<Vec<Channel<InvokeResponseBody>>>>,
    stop: Arc<std::sync::atomic::AtomicBool>,
}

static STATE: Mutex<Option<Running>> = Mutex::new(None);

#[tauri::command]
pub fn system_audio_status() -> Status {
    let running = STATE.lock().map(|s| s.is_some()).unwrap_or(false);
    Status { supported: systap::supported(), running }
}

/// Subscribes `on_data` to the system mix, starting the tap if needed.
#[tauri::command]
pub fn system_audio_start(on_data: Channel<InvokeResponseBody>) -> Result<Started, String> {
    let mut state = STATE.lock().map_err(|_| "audio state poisoned")?;
    if let Some(running) = state.as_ref() {
        let mut subs = running.subscribers.lock().map_err(|_| "audio state poisoned")?;
        subs.retain(|c| c.id() != on_data.id());
        subs.push(on_data);
        return Ok(Started { sample_rate: running.sample_rate });
    }

    let pending: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::with_capacity(MAX_PENDING)));
    let sink_buf = pending.clone();
    let tap = SystemTap::start(Box::new(move |mono: &[f32]| {
        // Real-time thread: never block; skip a buffer if the flusher holds the lock.
        if let Ok(mut buf) = sink_buf.try_lock() {
            if buf.len() + mono.len() <= MAX_PENDING {
                buf.extend_from_slice(mono);
            }
        }
    }))?;
    let sample_rate = tap.format.sample_rate;
    println!("[system-audio] tap started: {:.0} Hz, {} ch", sample_rate, tap.format.channels);

    let subscribers = Arc::new(Mutex::new(vec![on_data]));
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let (subs, stop) = (subscribers.clone(), stop.clone());
        std::thread::Builder::new()
            .name("system-audio-flush".into())
            .spawn(move || {
                let mut out: Vec<f32> = Vec::with_capacity(MAX_PENDING);
                while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                    std::thread::sleep(FLUSH_EVERY);
                    if let Ok(mut buf) = pending.lock() {
                        std::mem::swap(&mut *buf, &mut out);
                    }
                    if out.is_empty() {
                        continue;
                    }
                    let bytes: Vec<u8> = out.iter().flat_map(|v| v.to_le_bytes()).collect();
                    out.clear();
                    let orphaned = match subs.lock() {
                        Ok(mut subs) => {
                            // A closed webview's channel fails to send: forget it.
                            subs.retain(|c| c.send(InvokeResponseBody::Raw(bytes.clone())).is_ok());
                            subs.is_empty()
                        }
                        Err(_) => false,
                    };
                    if orphaned {
                        // Every window went away without unsubscribing: stop the tap
                        // (on another thread, which may take the STATE lock).
                        std::thread::spawn(|| system_audio_stop(u32::MAX));
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
    }
    *state = Some(Running { _tap: tap, sample_rate, subscribers, stop });
    Ok(Started { sample_rate })
}

/// Unsubscribes a channel (by id); the tap stops when nobody is left.
#[tauri::command]
pub fn system_audio_stop(channel_id: u32) {
    let Ok(mut state) = STATE.lock() else { return };
    let empty = match state.as_ref() {
        Some(r) => {
            let mut subs = r.subscribers.lock().unwrap_or_else(|e| e.into_inner());
            subs.retain(|c| c.id() != channel_id);
            subs.is_empty()
        }
        None => false,
    };
    if empty {
        if let Some(r) = state.take() {
            r.stop.store(true, std::sync::atomic::Ordering::Relaxed);
            drop(r); // stops the IOProc and destroys the tap + aggregate device
            println!("[system-audio] tap stopped");
        }
    }
}
