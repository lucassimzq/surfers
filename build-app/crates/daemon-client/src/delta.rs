//! The window's copy of the daemon's state, kept up to date from /api/state/window: a full copy first, then only what
//! changed. The same rules as app/src/ui/state-apply.ts (applyDelta): remove, upsert in place or append, moveToEnd,
//! then a whole order; list sizes are checked after, and any mismatch asks for a full copy again.

use crate::types::*;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

/// The change can't be right for the copy it was applied to: get a full copy.
#[derive(Debug, Clone, PartialEq)]
pub struct DeltaMismatch(pub String);

impl std::fmt::Display for DeltaMismatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "state delta mismatch: {}", self.0)
    }
}
impl std::error::Error for DeltaMismatch {}

/// Lists Surfers Build reads, typed. Every other delta collection is kept as raw JSON so sizes still check.
#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    pub projects: Vec<Project>,
    pub tasks: Vec<Task>,
    pub messages: Vec<Message>,
    pub prs: Vec<PullRequest>,
    pub jobs: Vec<BackgroundJob>,
    pub groups: Vec<Group>,
    pub queued: Vec<QueuedPrompt>,
    /// notes, mcpServers, workflows, threads… by name.
    pub other_lists: HashMap<String, Vec<Value>>,
    /// Every other top-level part (settings, usage, daemon, skills…).
    pub values: Map<String, Value>,
}

trait Item {
    fn id(&self) -> &str;
}
macro_rules! item {
    ($($t:ty),*) => { $(impl Item for $t { fn id(&self) -> &str { &self.id } })* };
}
item!(Project, Task, Message, PullRequest, BackgroundJob, Group, QueuedPrompt);
impl Item for Value {
    fn id(&self) -> &str {
        self.get("id").and_then(Value::as_str).unwrap_or("")
    }
}

/// SHARED_SKILLS in types.ts: skills every crew gets.
pub const SHARED_SKILLS: &str = "__shared__";

const TYPED: [&str; 7] = ["projects", "tasks", "messages", "prs", "jobs", "groups", "queued"];

fn parse_list<T: DeserializeOwned>(key: &str, v: Value) -> Result<Vec<T>, DeltaMismatch> {
    match v {
        Value::Null => Ok(vec![]),
        Value::Array(items) => items.into_iter().map(|x| parse_one(key, x)).collect(),
        _ => Err(DeltaMismatch(format!("{key}: not a list"))),
    }
}

fn parse_one<T: DeserializeOwned>(key: &str, v: Value) -> Result<T, DeltaMismatch> {
    let id = v.get("id").and_then(Value::as_str).unwrap_or("?").to_string();
    serde_json::from_value(v).map_err(|e| DeltaMismatch(format!("{key} {id}: {e}")))
}

/// One list after its change (state-apply.ts applyCollection).
fn apply_list<T: Item + DeserializeOwned>(key: &str, list: &mut Vec<T>, d: CollectionDelta) -> Result<(), DeltaMismatch> {
    let removed: HashSet<&str> = d.remove.iter().map(String::as_str).collect();
    let mut upserts: Vec<T> = d.upsert.into_iter().map(|v| parse_one(key, v)).collect::<Result<_, _>>()?;
    if !removed.is_empty() {
        list.retain(|x| !removed.contains(x.id()));
    }
    if !upserts.is_empty() {
        let at: HashMap<String, usize> = list.iter().enumerate().map(|(i, x)| (x.id().to_string(), i)).collect();
        let mut appended = Vec::new();
        for u in upserts.drain(..) {
            match at.get(u.id()) {
                Some(&i) => list[i] = u,
                None => appended.push(u),
            }
        }
        list.extend(appended);
    }
    if !d.move_to_end.is_empty() {
        let moving: HashSet<&str> = d.move_to_end.iter().map(String::as_str).collect();
        let mut by_id: HashMap<String, T> = HashMap::new();
        let mut kept = Vec::with_capacity(list.len());
        for x in list.drain(..) {
            if moving.contains(x.id()) {
                by_id.insert(x.id().to_string(), x);
            } else {
                kept.push(x);
            }
        }
        for id in &d.move_to_end {
            let x = by_id.remove(id).ok_or_else(|| DeltaMismatch(format!("{key} moveToEnd: no {id}")))?;
            kept.push(x);
        }
        *list = kept;
    }
    if let Some(order) = d.order {
        if order.len() != list.len() {
            return Err(DeltaMismatch(format!("{key} order: wrong length")));
        }
        let mut by_id: HashMap<String, T> = list.drain(..).map(|x| (x.id().to_string(), x)).collect();
        for id in order {
            list.push(by_id.remove(&id).ok_or_else(|| DeltaMismatch(format!("{key} order: no {id}")))?);
        }
    }
    Ok(())
}

impl Snapshot {
    /// A full copy, as /api/state/window sends it first.
    pub fn from_state(mut state: Map<String, Value>) -> Result<Self, DeltaMismatch> {
        let mut take = |k: &str| state.remove(k).unwrap_or(Value::Null);
        let mut s = Snapshot {
            projects: parse_list("projects", take("projects"))?,
            tasks: parse_list("tasks", take("tasks"))?,
            messages: parse_list("messages", take("messages"))?,
            prs: parse_list("prs", take("prs"))?,
            jobs: parse_list("jobs", take("jobs"))?,
            groups: parse_list("groups", take("groups"))?,
            queued: parse_list("queued", take("queued"))?,
            ..Default::default()
        };
        for key in ["notes", "mcpServers", "workflows", "threads"] {
            if let Some(Value::Array(v)) = state.remove(key) {
                s.other_lists.insert(key.to_string(), v);
            }
        }
        s.values = state;
        Ok(s)
    }

    /// The copy after one answer from the daemon. On Err the caller drops its cursor and asks for a full copy.
    pub fn apply(prev: Option<Snapshot>, d: StateDelta) -> Result<Snapshot, DeltaMismatch> {
        if d.full {
            let state = d.state.ok_or_else(|| DeltaMismatch("full answer without state".into()))?;
            return Snapshot::from_state(state);
        }
        let mut s = prev.ok_or_else(|| DeltaMismatch("a change without a snapshot".into()))?;
        if d.unchanged == Some(true) {
            return Ok(s);
        }
        for (key, cd) in d.collections {
            match key.as_str() {
                "projects" => apply_list(&key, &mut s.projects, cd)?,
                "tasks" => apply_list(&key, &mut s.tasks, cd)?,
                "messages" => apply_list(&key, &mut s.messages, cd)?,
                "prs" => apply_list(&key, &mut s.prs, cd)?,
                "jobs" => apply_list(&key, &mut s.jobs, cd)?,
                "groups" => apply_list(&key, &mut s.groups, cd)?,
                "queued" => apply_list(&key, &mut s.queued, cd)?,
                _ => apply_list(&key, s.other_lists.entry(key.clone()).or_default(), cd)?,
            }
        }
        let mut values = d.values;
        if let Some(v) = d.settings {
            values.insert("settings".into(), v);
        }
        if let Some(v) = d.usage {
            values.insert("usage".into(), v);
        }
        if let Some(v) = d.side_order {
            values.insert("sideOrder".into(), v);
        }
        for (k, v) in values {
            if v.is_null() {
                s.values.remove(&k);
            } else {
                s.values.insert(k, v);
            }
        }
        for (k, n) in d.sizes {
            let have = s.len_of(&k);
            if have != n {
                return Err(DeltaMismatch(format!("{k}: {have} items, server has {n}")));
            }
        }
        Ok(s)
    }

    fn len_of(&self, key: &str) -> usize {
        match key {
            "projects" => self.projects.len(),
            "tasks" => self.tasks.len(),
            "messages" => self.messages.len(),
            "prs" => self.prs.len(),
            "jobs" => self.jobs.len(),
            "groups" => self.groups.len(),
            "queued" => self.queued.len(),
            _ => self.other_lists.get(key).map_or(0, Vec::len),
        }
    }

    pub fn is_typed(key: &str) -> bool {
        TYPED.contains(&key)
    }

    // ----- what the cockpit asks of it -----

    pub fn project(&self, id: &str) -> Option<&Project> {
        self.projects.iter().find(|p| p.id == id)
    }
    pub fn task(&self, id: &str) -> Option<&Task> {
        self.tasks.iter().find(|t| t.id == id)
    }
    /// A task's own chat, oldest first (not the lead's, not a group thread's).
    pub fn task_messages<'a>(&'a self, task_id: &'a str) -> impl Iterator<Item = &'a Message> + 'a {
        self.messages.iter().filter(move |m| m.task_id.as_deref() == Some(task_id))
    }
    /// Pull requests a task opened or pushed to.
    pub fn task_prs<'a>(&'a self, task_id: &'a str) -> impl Iterator<Item = &'a PullRequest> + 'a {
        self.prs.iter().filter(move |p| p.task_id == task_id || p.also_tasks.iter().any(|t| t == task_id))
    }
    pub fn task_jobs<'a>(&'a self, task_id: &'a str) -> impl Iterator<Item = &'a BackgroundJob> + 'a {
        self.jobs.iter().filter(move |j| j.task_id == task_id)
    }
    pub fn task_queue<'a>(&'a self, task_id: &'a str) -> impl Iterator<Item = &'a QueuedPrompt> + 'a {
        self.queued.iter().filter(move |q| q.task_id.as_deref() == Some(task_id))
    }
    /// Plan usage per AI ("claude", "codex"…).
    pub fn usage(&self) -> HashMap<String, PlanUsage> {
        self.values.get("usage").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default()
    }
    /// Skills of a crew and the shared ones.
    pub fn skills_for(&self, project_id: &str) -> Vec<Skill> {
        let all: Vec<Skill> = self.values.get("skills").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default();
        all.into_iter().filter(|s| s.project_id == project_id || s.project_id == SHARED_SKILLS).collect()
    }
    pub fn daemon_build_id(&self) -> Option<&str> {
        self.values.get("daemon")?.get("buildId")?.as_str()
    }
}
