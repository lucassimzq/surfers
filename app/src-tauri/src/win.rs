// Windows only: the two things the shell does differently around the processes it starts.
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::process::{Child, Command};

use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

/// Start a console program without a console window. What it starts in turn shares that hidden console, so
/// Node, git and the agents' programs never flash a black window either.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn quiet(command: &mut Command) -> &mut Command {
    command.creation_flags(CREATE_NO_WINDOW)
}

/// Puts the sidecar in a job that Windows ends when this app goes, however it goes (quit, crash, Task Manager).
/// Everything the sidecar starts joins the job by itself, so no agent, dev server or tool is left running.
/// The job's handle is never closed on purpose: Windows closes it when the app's process ends, and that ends the job.
pub fn end_with_app(child: &Child) {
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let size = std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
        if SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info as *const _ as *const core::ffi::c_void, size) != 0 {
            AssignProcessToJobObject(job, child.as_raw_handle() as _);
        }
    }
}

/// Windows' own "pick a folder" window, over the app's window. None when it was cancelled.
/// Call from a thread of its own: it waits until the window closes.
pub fn pick_folder(window: Option<&tauri::WebviewWindow>, title: &str) -> Option<std::path::PathBuf> {
    let dialog = rfd::FileDialog::new().set_title(title);
    match window {
        Some(w) => dialog.set_parent(w).pick_folder(),
        None => dialog.pick_folder(),
    }
}

/// A small red dot for the taskbar icon, shown while something needs you. Windows has no number badge like the
/// Dock's; an overlay picture on the taskbar button is its way of saying the same.
pub fn needs_you_dot() -> tauri::image::Image<'static> {
    const SIZE: u32 = 32;
    let (centre, radius) = ((SIZE as f32 - 1.0) / 2.0, SIZE as f32 / 2.0 - 1.0);
    let mut rgba = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    for y in 0..SIZE {
        for x in 0..SIZE {
            let d = ((x as f32 - centre).powi(2) + (y as f32 - centre).powi(2)).sqrt();
            // One soft pixel at the edge, so the circle isn't jagged.
            let alpha = ((radius - d + 0.5).clamp(0.0, 1.0) * 255.0) as u8;
            rgba.extend_from_slice(&[0xE5, 0x39, 0x35, alpha]);
        }
    }
    tauri::image::Image::new_owned(rgba, SIZE, SIZE)
}
