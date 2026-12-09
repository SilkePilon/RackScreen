//! glibc malloc tuning for a small board. By default glibc gives every
//! thread that allocates its own arena (up to eight per core) and grows the
//! mmap threshold after big frees, so freed buffers (a GIF decode, a k8s
//! list) stay as fragmented heap in many arenas instead of going back to the
//! OS. On the Pi that was most of the service's RSS.

/// Cap the arenas and fix the mmap threshold. Call first thing in `main`,
/// before any other thread starts.
pub fn tune() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: mallopt only sets allocator parameters.
    unsafe {
        // One arena: the render threads' small allocations stay in glibc's
        // per-thread cache, the rest is a few hundred locks a second. An
        // explicit MALLOC_ARENA_MAX in the environment wins.
        if std::env::var_os("MALLOC_ARENA_MAX").is_none() {
            libc::mallopt(libc::M_ARENA_MAX, 1);
        }
        // Buffers of 256 KB and up (decode canvases, big responses) get
        // their own mapping and go back to the OS when freed. A fixed value
        // also turns off glibc's threshold growth. Frames (230 KB) stay on
        // the heap and are reused.
        libc::mallopt(libc::M_MMAP_THRESHOLD, 256 * 1024);
        libc::mallopt(libc::M_TRIM_THRESHOLD, 512 * 1024);
    }
}

/// Hand free heap pages back to the OS, after a burst of big allocations.
pub fn trim() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: malloc_trim only releases free memory.
    unsafe {
        libc::malloc_trim(0);
    }
}

/// Tighten the calling thread's kernel timer slack (nanoseconds) so 60 Hz
/// sleeps wake on schedule instead of coalescing by the default 50 µs+.
pub fn set_timer_slack_ns(ns: u64) {
    #[cfg(target_os = "linux")]
    // SAFETY: prctl(PR_SET_TIMERSLACK) adjusts only this thread's sleep slack.
    unsafe {
        libc::prctl(libc::PR_SET_TIMERSLACK, ns as libc::c_ulong, 0, 0, 0);
    }
    #[cfg(not(target_os = "linux"))]
    let _ = ns;
}
