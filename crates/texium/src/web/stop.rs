//! Write live edits before the server stops. Ctrl+C and the stop of a service
//! set a flag; from then on edits are refused, so editors keep them and send
//! them after a restart. A second signal stops at once.
use super::{live, Session};
use std::{
    io,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

static STOPPING: AtomicBool = AtomicBool::new(false);

pub(super) fn stopping() -> bool {
    STOPPING.load(Ordering::SeqCst)
}

#[cfg(unix)]
fn listen() {
    extern "C" fn stop(_: libc::c_int) {
        if STOPPING.swap(true, Ordering::SeqCst) {
            // SAFETY: _exit is async-signal-safe.
            unsafe { libc::_exit(130) };
        }
    }
    for signal in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
        // SAFETY: the handler only touches an atomic and may call _exit.
        unsafe { libc::signal(signal, stop as *const () as libc::sighandler_t) };
    }
}

// Windows ends the process on Ctrl+C. At most two seconds of edits are unwritten.
#[cfg(not(unix))]
fn listen() {}

/// Run `serve` until it ends or the process is told to stop, then write the live
/// edits of the open projects that `sessions` lists.
pub(super) async fn run(
    serve: impl std::future::Future<Output = io::Result<()>> + Send + 'static,
    sessions: impl FnOnce() -> Vec<Arc<Session>> + Send + 'static,
) -> io::Result<()> {
    listen();
    let serving = tokio::spawn(serve);
    while !stopping() {
        if serving.is_finished() {
            return serving.await.map_err(io::Error::other)?;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let sessions = sessions();
    // Stop queued and running compiles before exiting. The worker keeps its
    // registration until TeX and its subprocesses are reaped.
    for session in &sessions {
        session
            .builds
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .cancel();
    }
    while sessions.iter().any(|session| {
        session
            .builds
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_active()
    }) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    tokio::task::spawn_blocking(move || {
        for session in sessions {
            let _writer = session.writer.lock().unwrap_or_else(|e| e.into_inner());
            if let Err((_, message)) = live::write_all(&session) {
                eprintln!("Could not save the last edits: {message}");
            }
        }
    })
    .await
    .map_err(io::Error::other)?;
    // Open long polls would keep the runtime waiting. Everything is on disk.
    std::process::exit(0)
}
