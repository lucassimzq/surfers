//! Surfers Build's link to the shared Surfers daemon (app/src/server/daemon.ts). No UI here: the GPUI app in
//! crates/surfers-build draws what this crate reads. See docs/surfers-build-gpui.md.

pub mod client;
pub mod delta;
pub mod diff;
pub mod highlight;
pub mod http;
pub mod meta;
pub mod notes;
pub mod reply;
pub mod runtime;
pub mod space;
pub mod sse;
pub mod types;

pub use client::{Daemon, Follow, LiveTexts, Update, follow};
pub use delta::{DeltaMismatch, Snapshot};
pub use types::*;
