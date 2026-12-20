//! The daemon's JSON, as Surfers Build reads it. The TypeScript side is app/src/shared/types.ts; the keys every struct
//! here needs are listed in app/test/fixtures/daemon/contract.json and checked against the running daemon by
//! app/test/daemon-contract.test.ts. Everything else is optional or defaulted, so a newer daemon never breaks this.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;

/// `<dataDir>/runtime.json`, written by the daemon once it listens.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    pub port: u16,
    pub token: String,
    pub pid: u32,
    #[serde(default)]
    pub build_id: Option<String>,
    #[serde(default)]
    pub persistent: Option<bool>,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Space {
    Personal,
    Build,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub path: String,
    pub name: String,
    pub is_git: bool,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub repo: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub folders: Vec<Folder>,
    pub lead_busy: bool,
    pub created_at: f64,
    pub last_activity: f64,
    pub last_line: String,
    #[serde(default)]
    pub space: Option<Space>,
    #[serde(default)]
    pub job: Option<String>,
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub lead_step: Option<String>,
    #[serde(default)]
    pub pinned_at: Option<f64>,
    /// The computer its jobs use: "local:<id>", "mac", or an Ego Lite space.
    #[serde(default)]
    pub computer: Option<String>,
}

/// The four status words. 'done' is shown as Resolved.
#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum TaskStatus {
    Working,
    Needs,
    Ready,
    Done,
}

impl TaskStatus {
    pub fn label(self) -> &'static str {
        match self {
            TaskStatus::Working => "Working",
            TaskStatus::Needs => "Needs you",
            TaskStatus::Ready => "Ready",
            TaskStatus::Done => "Resolved",
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    #[serde(default)]
    pub folder_path: String,
    #[serde(default)]
    pub folder_name: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub base_branch: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub merged: bool,
    #[serde(default)]
    pub removed: Option<bool>,
    #[serde(default)]
    pub changed: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct ChecklistItem {
    pub text: String,
    pub done: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct NextStep {
    pub label: String,
    #[serde(default)]
    pub line: Option<String>,
    #[serde(default)]
    pub recommended: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub id: String,
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub status: TaskStatus,
    pub busy: bool,
    pub branch: String,
    pub created_at: f64,
    pub updated_at: f64,
    #[serde(default)]
    pub line: String,
    #[serde(default)]
    pub app_step: Option<String>,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub worktrees: Vec<Worktree>,
    #[serde(default)]
    pub checklist: Vec<ChecklistItem>,
    #[serde(default)]
    pub next_steps: Vec<NextStep>,
    #[serde(default)]
    pub question: Option<Question>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub has_changes: Option<bool>,
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub seen_at: Option<f64>,
    #[serde(default)]
    pub ready_at: Option<f64>,
}

impl Task {
    /// The worktree's folder name and branch the rail shows ("surfers · feature/x").
    pub fn branch_name(&self) -> &str {
        if !self.branch.is_empty() {
            return &self.branch;
        }
        self.worktrees.iter().find_map(|w| w.branch.as_deref()).unwrap_or("")
    }
    pub fn base_branch(&self) -> &str {
        self.worktrees.first().map(|w| w.base_branch.as_str()).filter(|b| !b.is_empty()).unwrap_or("main")
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Attachment {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub size: f64,
    #[serde(default)]
    pub mime: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RunPhase {
    pub title: String,
    pub state: String,
    #[serde(default)]
    pub steps: Vec<String>,
    #[serde(default)]
    pub step_count: Option<u32>,
    #[serde(default)]
    pub thinking: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    #[serde(default)]
    pub phases: Vec<RunPhase>,
    #[serde(default)]
    pub live: bool,
    #[serde(default)]
    pub started_at: f64,
    #[serde(default)]
    pub ended_at: Option<f64>,
    #[serde(default)]
    pub cut: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct ModelStamp {
    pub agent: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub project_id: String,
    pub role: String,
    pub text: String,
    pub at: f64,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default)]
    pub run: Option<Run>,
    #[serde(default)]
    pub attachments: Vec<Attachment>,
    #[serde(default)]
    pub artifact: Option<Value>,
    #[serde(default)]
    pub progress: Option<bool>,
    #[serde(default)]
    pub quiet: Option<bool>,
    #[serde(default)]
    pub delivery: Option<String>,
    #[serde(default)]
    pub by: Option<ModelStamp>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub id: String,
    pub project_id: String,
    pub task_id: String,
    pub url: String,
    pub title: String,
    pub state: String,
    pub checks: String,
    pub updated_at: f64,
    #[serde(default)]
    pub number: Option<u32>,
    #[serde(default)]
    pub folder_name: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub base: Option<String>,
    #[serde(default)]
    pub mergeable: Option<String>,
    #[serde(default)]
    pub draft: Option<bool>,
    #[serde(default)]
    pub auto_merge: Option<Value>,
    #[serde(default)]
    pub also_tasks: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundJob {
    pub id: String,
    pub project_id: String,
    pub task_id: String,
    pub label: String,
    pub command: String,
    pub status: String,
    pub started_at: f64,
    #[serde(default)]
    pub ended_at: Option<f64>,
    #[serde(default)]
    pub exit_code: Option<i64>,
    #[serde(default)]
    pub tail: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: String,
    pub name: String,
    pub members: Vec<String>,
    #[serde(default)]
    pub space: Option<Space>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueuedPrompt {
    pub id: String,
    pub project_id: String,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub kind: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub id: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub slug: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub summary: String,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanWindow {
    pub pct: f64,
    #[serde(default)]
    pub resets_at: Option<f64>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanUsage {
    #[serde(default)]
    pub session: Option<PlanWindow>,
    #[serde(default)]
    pub week: Option<PlanWindow>,
    #[serde(default)]
    pub limited_until: Option<f64>,
    #[serde(default)]
    pub checked_at: Option<f64>,
}

impl PlanUsage {
    /// The fuller window, as a 0..=100 percentage (a window that already reset counts as 0).
    pub fn fullest(&self, now_ms: f64) -> f64 {
        [self.session, self.week].into_iter().flatten().map(|w| if w.resets_at.is_some_and(|r| r <= now_ms) { 0.0 } else { w.pct }).fold(0.0, f64::max)
    }
}

/// One `live` event on /api/events: words of a reply still being written.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LiveText {
    pub key: String,
    pub turn: String,
    pub text: String,
    #[serde(default)]
    pub replaced_by: Option<String>,
    #[serde(default)]
    pub clear: Option<bool>,
    #[serde(default)]
    pub end: Option<bool>,
}

/// A notification the daemon routed to this app on /api/shell/events.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub id: String,
    pub kind: String,
    pub project_id: String,
    pub title: String,
    pub body: String,
    #[serde(default)]
    pub task_id: Option<String>,
    #[serde(default)]
    pub ask_id: Option<String>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub space: Option<Space>,
    #[serde(default)]
    pub open: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChangeFile {
    pub path: String,
    pub added: u32,
    pub removed: u32,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub from: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RepoChanges {
    pub folder_name: String,
    pub base_branch: String,
    pub files: Vec<ChangeFile>,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub uncommitted: Option<u32>,
    #[serde(default)]
    pub behind: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskChanges {
    pub task_id: String,
    pub repos: Vec<RepoChanges>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct DiffText {
    pub diff: String,
    #[serde(default)]
    pub binary: Option<bool>,
    #[serde(default)]
    pub truncated: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PrCheck {
    pub id: String,
    pub name: String,
    pub state: String,
    #[serde(default)]
    pub app: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub job: Option<u64>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct PrChecks {
    pub checks: Vec<PrCheck>,
    pub summary: String,
    #[serde(default)]
    pub at: f64,
}

/// GET /api/daemon/status
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonStatus {
    #[serde(default)]
    pub pid: Option<u32>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub build_id: Option<String>,
    #[serde(default)]
    pub persistent: Option<bool>,
    #[serde(default)]
    pub active_count: Option<u32>,
}

/// One list's change in a state delta (state-delta.ts CollectionDelta).
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CollectionDelta {
    #[serde(default)]
    pub upsert: Vec<Value>,
    #[serde(default)]
    pub remove: Vec<String>,
    #[serde(default)]
    pub move_to_end: Vec<String>,
    #[serde(default)]
    pub order: Option<Vec<String>>,
}

/// GET /api/state/window (state-delta.ts StateDeltaResponse).
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StateDelta {
    pub full: bool,
    pub cursor: String,
    #[serde(default)]
    pub partial: Option<bool>,
    #[serde(default)]
    pub unchanged: Option<bool>,
    #[serde(default)]
    pub state: Option<Map<String, Value>>,
    #[serde(default)]
    pub collections: HashMap<String, CollectionDelta>,
    /// `settings`, `usage` and `sideOrder` come as their own fields (null: gone), every other part in `values`.
    #[serde(default, deserialize_with = "present")]
    pub settings: Option<Value>,
    #[serde(default, deserialize_with = "present")]
    pub usage: Option<Value>,
    #[serde(default, rename = "sideOrder", deserialize_with = "present")]
    pub side_order: Option<Value>,
    #[serde(default)]
    pub values: Map<String, Value>,
    #[serde(default)]
    pub sizes: HashMap<String, usize>,
}

/// A field that is there (even as null) reads as Some(value): Some(Null) means "gone", None means "not changed".
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}
