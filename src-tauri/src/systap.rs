//! System-audio capture without a loopback driver: a Core Audio process tap
//! (macOS 14.2+) on every process's output, wrapped in a private aggregate
//! device whose IOProc hands us the mixed audio. Needs
//! `NSAudioCaptureUsageDescription` in Info.plist; macOS asks the user once
//! ("System Audio Recording"). If access is denied the tap still runs but
//! delivers silence.

#![allow(non_upper_case_globals, clippy::missing_safety_doc)]

use std::ffi::c_void;
use std::ptr;

use core_foundation::array::CFArray;
use core_foundation::base::{CFType, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::string::{CFString, CFStringRef};
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2::msg_send;
use objc2_foundation::{NSArray, NSNumber, NSString, NSUUID};

type AudioObjectID = u32;
type OSStatus = i32;
type AudioDeviceIOProcID = Option<IoProc>;
type IoProc = unsafe extern "C" fn(
    AudioObjectID,
    *const c_void,
    *const AudioBufferList,
    *const c_void,
    *mut AudioBufferList,
    *const c_void,
    *mut c_void,
) -> OSStatus;

#[repr(C)]
struct AudioObjectPropertyAddress {
    selector: u32,
    scope: u32,
    element: u32,
}

#[repr(C)]
struct AudioBuffer {
    channels: u32,
    bytes: u32,
    data: *mut c_void,
}

#[repr(C)]
struct AudioBufferList {
    count: u32,
    buffers: [AudioBuffer; 1],
}

#[repr(C)]
#[derive(Default, Clone, Copy, Debug)]
pub struct StreamFormat {
    pub sample_rate: f64,
    pub format_id: u32,
    pub flags: u32,
    pub bytes_per_packet: u32,
    pub frames_per_packet: u32,
    pub bytes_per_frame: u32,
    pub channels: u32,
    pub bits: u32,
    reserved: u32,
}

const fn fourcc(s: &[u8; 4]) -> u32 {
    ((s[0] as u32) << 24) | ((s[1] as u32) << 16) | ((s[2] as u32) << 8) | s[3] as u32
}

const SYSTEM_OBJECT: AudioObjectID = 1;
const SCOPE_GLOBAL: u32 = fourcc(b"glob");
const DEFAULT_OUTPUT: u32 = fourcc(b"dOut");
const DEVICE_UID: u32 = fourcc(b"uid ");
const TAP_FORMAT: u32 = fourcc(b"tfmt");
const FORMAT_FLAG_FLOAT: u32 = 1;
const FORMAT_FLAG_NON_INTERLEAVED: u32 = 1 << 5;

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioHardwareCreateAggregateDevice(desc: *const c_void, out: *mut AudioObjectID) -> OSStatus;
    fn AudioHardwareDestroyAggregateDevice(id: AudioObjectID) -> OSStatus;
    fn AudioObjectGetPropertyData(
        id: AudioObjectID,
        addr: *const AudioObjectPropertyAddress,
        qual_size: u32,
        qual: *const c_void,
        size: *mut u32,
        out: *mut c_void,
    ) -> OSStatus;
    fn AudioDeviceCreateIOProcID(
        dev: AudioObjectID,
        proc_: IoProc,
        client: *mut c_void,
        out: *mut AudioDeviceIOProcID,
    ) -> OSStatus;
    fn AudioDeviceDestroyIOProcID(dev: AudioObjectID, id: AudioDeviceIOProcID) -> OSStatus;
    fn AudioDeviceStart(dev: AudioObjectID, id: AudioDeviceIOProcID) -> OSStatus;
    fn AudioDeviceStop(dev: AudioObjectID, id: AudioDeviceIOProcID) -> OSStatus;
}

// The process-tap functions only exist on macOS 14.2+; look them up at run
// time so the app still launches (and falls back to inputs) on older systems.
type CreateTapFn = unsafe extern "C" fn(*mut AnyObject, *mut AudioObjectID) -> OSStatus;
type DestroyTapFn = unsafe extern "C" fn(AudioObjectID) -> OSStatus;

extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const std::ffi::c_char) -> *mut c_void;
}
const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;

fn tap_fns() -> Option<(CreateTapFn, DestroyTapFn)> {
    unsafe {
        let c = dlsym(RTLD_DEFAULT, c"AudioHardwareCreateProcessTap".as_ptr());
        let d = dlsym(RTLD_DEFAULT, c"AudioHardwareDestroyProcessTap".as_ptr());
        if c.is_null() || d.is_null() {
            return None;
        }
        Some((std::mem::transmute::<*mut c_void, CreateTapFn>(c), std::mem::transmute::<*mut c_void, DestroyTapFn>(d)))
    }
}

#[allow(non_snake_case)]
unsafe fn AudioHardwareCreateProcessTap(desc: *mut AnyObject, out: *mut AudioObjectID) -> OSStatus {
    match tap_fns() {
        Some((create, _)) => create(desc, out),
        None => -1,
    }
}

#[allow(non_snake_case)]
unsafe fn AudioHardwareDestroyProcessTap(id: AudioObjectID) -> OSStatus {
    match tap_fns() {
        Some((_, destroy)) => destroy(id),
        None => -1,
    }
}

fn check(status: OSStatus, what: &str) -> Result<(), String> {
    if status == 0 {
        Ok(())
    } else {
        let b = status.to_be_bytes();
        let cc = if b.iter().all(|c| c.is_ascii_graphic()) {
            format!(" '{}'", String::from_utf8_lossy(&b))
        } else {
            String::new()
        };
        Err(format!("{what} failed (OSStatus {status}{cc})"))
    }
}

unsafe fn get<T>(id: AudioObjectID, selector: u32, out: &mut T) -> OSStatus {
    let addr = AudioObjectPropertyAddress { selector, scope: SCOPE_GLOBAL, element: 0 };
    let mut size = std::mem::size_of::<T>() as u32;
    AudioObjectGetPropertyData(id, &addr, 0, ptr::null(), &mut size, out as *mut T as *mut c_void)
}

/// True when this macOS has process taps (14.2+).
pub fn supported() -> bool {
    AnyClass::get(c"CATapDescription").is_some() && tap_fns().is_some()
}

/// Receives mono f32 samples on Core Audio's real-time thread. Keep it cheap.
pub type Sink = Box<dyn FnMut(&[f32]) + Send>;

struct Ctx {
    sink: Sink,
    format: StreamFormat,
    mono: Vec<f32>,
}

pub struct SystemTap {
    tap: AudioObjectID,
    agg: AudioObjectID,
    proc_id: AudioDeviceIOProcID,
    ctx: *mut Ctx,
    pub format: StreamFormat,
}

// The raw pointers are only touched on start/stop and by Core Audio's thread.
unsafe impl Send for SystemTap {}

impl SystemTap {
    pub fn start(sink: Sink) -> Result<SystemTap, String> {
        let cls = AnyClass::get(c"CATapDescription")
            .ok_or("System audio capture needs macOS 14.2 or later")?;
        unsafe {
            // Global stereo tap of every process; unmuted so you still hear it.
            let exclude: Retained<NSArray<NSNumber>> = NSArray::new();
            let alloc: *mut AnyObject = msg_send![cls, alloc];
            let desc: *mut AnyObject = msg_send![alloc, initStereoGlobalTapButExcludeProcesses: &*exclude];
            if desc.is_null() {
                return Err("could not create the tap description".into());
            }
            let name = NSString::from_str("SeethruHUD system tap");
            let _: () = msg_send![desc, setName: &*name];
            let _: () = msg_send![desc, setPrivate: true];
            let _: () = msg_send![desc, setMuteBehavior: 0isize];
            let uuid: *mut NSUUID = msg_send![desc, UUID];
            let tap_uid = (*uuid).UUIDString().to_string();

            let mut tap: AudioObjectID = 0;
            let status = AudioHardwareCreateProcessTap(desc, &mut tap);
            let _: () = msg_send![desc, release];
            check(status, "AudioHardwareCreateProcessTap")?;

            match Self::finish(tap, &tap_uid, sink) {
                Ok(t) => Ok(t),
                Err(e) => {
                    AudioHardwareDestroyProcessTap(tap);
                    Err(e)
                }
            }
        }
    }

    unsafe fn finish(tap: AudioObjectID, tap_uid: &str, sink: Sink) -> Result<SystemTap, String> {
        let mut format = StreamFormat::default();
        check(get(tap, TAP_FORMAT, &mut format), "reading the tap format")?;
        if format.flags & FORMAT_FLAG_FLOAT == 0 || format.bits != 32 {
            return Err(format!("unexpected tap format {format:?}"));
        }

        let mut out_dev: AudioObjectID = 0;
        check(get(SYSTEM_OBJECT, DEFAULT_OUTPUT, &mut out_dev), "finding the output device")?;
        let mut out_uid: CFStringRef = ptr::null();
        check(get(out_dev, DEVICE_UID, &mut out_uid), "reading the output device UID")?;
        let out_uid = CFString::wrap_under_create_rule(out_uid);

        let s = |v: &str| CFString::new(v).as_CFType();
        let sub = CFDictionary::from_CFType_pairs(&[(CFString::new("uid"), out_uid.as_CFType())]);
        let tap_entry = CFDictionary::from_CFType_pairs(&[
            (CFString::new("uid"), s(tap_uid)),
            (CFString::new("drift"), CFBoolean::true_value().as_CFType()),
        ]);
        let agg_uid = NSUUID::new().UUIDString().to_string();
        let pairs: Vec<(CFString, CFType)> = vec![
            (CFString::new("name"), s("SeethruHUD capture")),
            (CFString::new("uid"), s(&agg_uid)),
            (CFString::new("master"), out_uid.as_CFType()),
            (CFString::new("private"), CFBoolean::true_value().as_CFType()),
            (CFString::new("stacked"), CFBoolean::false_value().as_CFType()),
            (CFString::new("tapautostart"), CFBoolean::true_value().as_CFType()),
            (CFString::new("subdevices"), CFArray::from_CFTypes(&[sub]).as_CFType()),
            (CFString::new("taps"), CFArray::from_CFTypes(&[tap_entry]).as_CFType()),
        ];
        let desc = CFDictionary::from_CFType_pairs(&pairs);
        let mut agg: AudioObjectID = 0;
        check(
            AudioHardwareCreateAggregateDevice(desc.as_concrete_TypeRef() as *const c_void, &mut agg),
            "creating the capture device",
        )?;

        let ctx = Box::into_raw(Box::new(Ctx { sink, format, mono: Vec::with_capacity(16384) }));
        let mut proc_id: AudioDeviceIOProcID = None;
        let mut status = AudioDeviceCreateIOProcID(agg, io_proc, ctx as *mut c_void, &mut proc_id);
        if status == 0 {
            status = AudioDeviceStart(agg, proc_id);
            if status != 0 {
                AudioDeviceDestroyIOProcID(agg, proc_id);
            }
        }
        if status != 0 {
            AudioHardwareDestroyAggregateDevice(agg);
            drop(Box::from_raw(ctx));
            check(status, "starting capture")?;
        }
        Ok(SystemTap { tap, agg, proc_id, ctx, format })
    }
}

impl Drop for SystemTap {
    fn drop(&mut self) {
        unsafe {
            AudioDeviceStop(self.agg, self.proc_id);
            AudioDeviceDestroyIOProcID(self.agg, self.proc_id);
            AudioHardwareDestroyAggregateDevice(self.agg);
            AudioHardwareDestroyProcessTap(self.tap);
            drop(Box::from_raw(self.ctx));
        }
    }
}

unsafe extern "C" fn io_proc(
    _dev: AudioObjectID,
    _now: *const c_void,
    input: *const AudioBufferList,
    _in_time: *const c_void,
    _output: *mut AudioBufferList,
    _out_time: *const c_void,
    client: *mut c_void,
) -> OSStatus {
    if input.is_null() || client.is_null() {
        return 0;
    }
    let ctx = &mut *(client as *mut Ctx);
    let list = &*input;
    let buffers = std::slice::from_raw_parts(list.buffers.as_ptr(), list.count as usize);
    if buffers.is_empty() {
        return 0;
    }
    ctx.mono.clear();
    let non_interleaved = ctx.format.flags & FORMAT_FLAG_NON_INTERLEAVED != 0;
    if non_interleaved {
        // One buffer per channel: average them.
        let n = buffers[0].bytes as usize / 4;
        let k = buffers.len() as f32;
        ctx.mono.resize(n, 0.0);
        for b in buffers {
            if b.data.is_null() {
                continue;
            }
            let src = std::slice::from_raw_parts(b.data as *const f32, (b.bytes as usize / 4).min(n));
            for (m, s) in ctx.mono.iter_mut().zip(src) {
                *m += s / k;
            }
        }
    } else {
        let b = &buffers[0];
        if b.data.is_null() {
            return 0;
        }
        let ch = b.channels.max(1) as usize;
        let src = std::slice::from_raw_parts(b.data as *const f32, b.bytes as usize / 4);
        for frame in src.chunks_exact(ch) {
            ctx.mono.push(frame.iter().sum::<f32>() / ch as f32);
        }
    }
    let Ctx { sink, mono, .. } = ctx;
    sink(mono);
    0
}
