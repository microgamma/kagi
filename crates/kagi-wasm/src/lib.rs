//! The core as plain wasm exports, no wasm-bindgen: numbers in, numbers out,
//! and byte strings through linear memory. web/src/kagi.ts is the other side.
#![cfg_attr(target_arch = "wasm32", no_std)]

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

/// The core's version packed as `major << 16 | minor << 8 | patch`.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_version() -> u32 {
    let [major, minor, patch] = kagi_core::VERSION;
    (major as u32) << 16 | (minor as u32) << 8 | patch as u32
}
