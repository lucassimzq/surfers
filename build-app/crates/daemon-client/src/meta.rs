//! What the cockpit says about jobs: the rail's groups and order, and each job's one-line meta
//! ("#134 · checks ✓ · 2/4"). Pure, so it is tested without a window.

use crate::delta::Snapshot;
use crate::space::space_of;
use crate::types::{PullRequest, Space, Task, TaskStatus};

/// One crew in the rail: its repos, and its open jobs in the order shown.
#[derive(Debug, Clone, PartialEq)]
pub struct RailGroup {
    pub project_id: String,
    pub name: String,
    pub repos: Vec<String>,
    pub jobs: Vec<String>,
    /// Resolved jobs, folded under the group.
    pub resolved: usize,
}

fn status_rank(s: TaskStatus) -> u8 {
    match s {
        TaskStatus::Needs => 0,
        TaskStatus::Working => 1,
        TaskStatus::Ready => 2,
        TaskStatus::Done => 3,
    }
}

/// Build crews only (spaceOf), latest worked first; jobs that need you first, then working, then ready.
pub fn rail(s: &Snapshot) -> Vec<RailGroup> {
    let mut groups: Vec<(f64, RailGroup)> = s
        .projects
        .iter()
        .filter(|p| space_of(p) == Space::Build)
        .map(|p| {
            let mut jobs: Vec<&Task> = s.tasks.iter().filter(|t| t.project_id == p.id && t.thread_id.is_none() && t.status != TaskStatus::Done).collect();
            jobs.sort_by(|a, b| status_rank(a.status).cmp(&status_rank(b.status)).then(b.updated_at.total_cmp(&a.updated_at)));
            let resolved = s.tasks.iter().filter(|t| t.project_id == p.id && t.thread_id.is_none() && t.status == TaskStatus::Done).count();
            let latest = jobs.iter().map(|t| t.updated_at).fold(p.last_activity, f64::max);
            (
                latest,
                RailGroup {
                    project_id: p.id.clone(),
                    name: p.name.clone(),
                    repos: p.folders.iter().filter(|f| f.is_git).map(|f| f.name.clone()).collect(),
                    jobs: jobs.iter().map(|t| t.id.clone()).collect(),
                    resolved,
                },
            )
        })
        .collect();
    groups.sort_by(|a, b| b.0.total_cmp(&a.0));
    groups.into_iter().map(|(_, g)| g).collect()
}

/// The PR a job's meta talks about: an open one first, else the newest.
pub fn main_pr<'a>(s: &'a Snapshot, task_id: &'a str) -> Option<&'a PullRequest> {
    let mut prs: Vec<&PullRequest> = s.task_prs(task_id).filter(|p| p.state != "untracked").collect();
    prs.sort_by(|a, b| (b.state == "open").cmp(&(a.state == "open")).then(b.updated_at.total_cmp(&a.updated_at)));
    prs.into_iter().next()
}

pub fn checks_mark(checks: &str) -> &'static str {
    match checks {
        "pass" => "✓",
        "fail" => "✗",
        "pending" => "…",
        _ => "",
    }
}

/// "#134 · checks ✓ · 2/4": the PR, its checks, and how far the Fixed and left list got.
pub fn job_meta(s: &Snapshot, t: &Task) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(pr) = main_pr(s, &t.id) {
        let n = pr.number.map(|n| format!("#{n}")).unwrap_or_else(|| "PR".into());
        match pr.state.as_str() {
            "merged" => parts.push(format!("{n} merged")),
            "closed" => parts.push(format!("{n} closed")),
            _ => {
                let mark = checks_mark(&pr.checks);
                parts.push(if mark.is_empty() { n } else { format!("{n} · checks {mark}") });
            }
        }
    }
    if !t.checklist.is_empty() {
        let done = t.checklist.iter().filter(|c| c.done).count();
        parts.push(format!("{done}/{}", t.checklist.len()));
    }
    parts.join(" · ")
}

/// The live line under a job's title: what it is doing, else its question, else its last line.
pub fn job_line(t: &Task) -> String {
    if t.status == TaskStatus::Needs {
        if let Some(q) = &t.question {
            return q.text.clone();
        }
    }
    t.app_step.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| crate::reply::plain_line(&t.line))
}

/// Fuzzy match for the ⌘K palette: every typed character in order, case-insensitive. Lower scores rank first.
pub fn fuzzy(query: &str, text: &str) -> Option<usize> {
    let q: Vec<char> = query.to_lowercase().chars().filter(|c| !c.is_whitespace()).collect();
    if q.is_empty() {
        return Some(0);
    }
    let t: Vec<char> = text.to_lowercase().chars().collect();
    let (mut qi, mut score, mut last) = (0, 0usize, None::<usize>);
    for (i, c) in t.iter().enumerate() {
        if qi < q.len() && *c == q[qi] {
            score += match last {
                Some(l) => i - l - 1,
                None => i,
            };
            last = Some(i);
            qi += 1;
        }
    }
    (qi == q.len()).then_some(score)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::ChecklistItem;

    fn snap() -> Snapshot {
        let raw = include_str!("../../../../app/test/fixtures/daemon/state-window-full.json");
        let d: crate::types::StateDelta = serde_json::from_str(raw).unwrap();
        Snapshot::apply(None, d).unwrap()
    }

    #[test]
    fn rail_lists_build_crews_and_their_open_jobs() {
        let s = snap();
        let r = rail(&s);
        assert_eq!(r.len(), 1, "the personal crew stays out of Surfers Build");
        assert_eq!(r[0].name, "Surfers Dev");
        assert_eq!(r[0].repos, vec!["surfers"]);
        assert_eq!(r[0].jobs, vec!["t_gpui"]);
    }

    #[test]
    fn job_meta_reads_pr_checks_and_checklist() {
        let s = snap();
        let t = s.task("t_gpui").unwrap();
        assert_eq!(job_meta(&s, t), "#134 · checks ✓ · 1/2");
        let mut t2 = t.clone();
        t2.id = "t_other".into();
        t2.checklist = vec![ChecklistItem { text: "a".into(), done: true }];
        assert_eq!(job_meta(&s, &t2), "1/1");
    }

    #[test]
    fn fuzzy_ranks_tighter_matches_first() {
        assert!(fuzzy("gpui", "Build Surfers Build in GPUI").is_some());
        assert!(fuzzy("xyz", "Build").is_none());
        assert!(fuzzy("sb", "surfers build").unwrap() > fuzzy("su", "surfers build").unwrap());
    }
}
