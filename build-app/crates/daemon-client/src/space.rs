//! Which app a crew belongs to, and surfers-build:// links. Mirrors app/src/shared/space.ts; keep the two in step.

use crate::types::{Group, Project, Space};

/// The space you set, else Build when the crew has a git repo, else Personal.
pub fn space_of(p: &Project) -> Space {
    p.space.unwrap_or(if p.folders.iter().any(|f| f.is_git) { Space::Build } else { Space::Personal })
}

/// The space you set, else Build only when every crew in the group is a Build crew.
pub fn space_of_group(g: &Group, projects: &[Project]) -> Space {
    if let Some(s) = g.space {
        return s;
    }
    let members: Vec<&Project> = g.members.iter().filter_map(|id| projects.iter().find(|p| &p.id == id)).collect();
    if !members.is_empty() && members.iter().all(|p| space_of(p) == Space::Build) { Space::Build } else { Space::Personal }
}

pub const BUILD_SCHEME: &str = "surfers-build";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BuildLink {
    Task(String),
    Project(String),
}

pub fn task_link(id: &str) -> String {
    format!("{BUILD_SCHEME}://task/{id}")
}

/// What a surfers-build:// link points at. Ids are word characters and dashes only, as the daemon makes them.
pub fn parse_link(url: &str) -> Option<BuildLink> {
    let rest = url.trim().strip_prefix("surfers-build://")?;
    let rest = rest.split(['?', '#']).next()?;
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let (kind, id) = rest.split_once('/')?;
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return None;
    }
    match kind {
        "task" => Some(BuildLink::Task(id.into())),
        "project" => Some(BuildLink::Project(id.into())),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::Folder;

    fn project(id: &str, git: bool, space: Option<Space>) -> Project {
        Project {
            id: id.into(),
            name: id.into(),
            folders: vec![Folder { path: "/x".into(), name: "x".into(), is_git: git, host: None, owner: None, repo: None }],
            lead_busy: false,
            created_at: 0.0,
            last_activity: 0.0,
            last_line: String::new(),
            space,
            job: None,
            avatar: None,
            agent: None,
            model: String::new(),
            effort: None,
            lead_step: None,
            pinned_at: None,
            computer: None,
        }
    }

    #[test]
    fn guesses_and_keeps_spaces_like_the_daemon() {
        assert_eq!(space_of(&project("a", true, None)), Space::Build);
        assert_eq!(space_of(&project("a", false, None)), Space::Personal);
        assert_eq!(space_of(&project("a", true, Some(Space::Personal))), Space::Personal);
        let ps = vec![project("a", true, None), project("b", false, None)];
        let g = |m: &[&str]| Group { id: "g".into(), name: "g".into(), members: m.iter().map(|s| s.to_string()).collect(), space: None };
        assert_eq!(space_of_group(&g(&["a"]), &ps), Space::Build);
        assert_eq!(space_of_group(&g(&["a", "b"]), &ps), Space::Personal);
        assert_eq!(space_of_group(&g(&[]), &ps), Space::Personal);
    }

    #[test]
    fn parses_links_like_the_daemon() {
        assert_eq!(parse_link(&task_link("t_abc")), Some(BuildLink::Task("t_abc".into())));
        assert_eq!(parse_link("surfers-build://project/p_1/"), Some(BuildLink::Project("p_1".into())));
        assert_eq!(parse_link("surfers://task/t"), None);
        assert_eq!(parse_link("surfers-build://task/../../etc"), None);
        assert_eq!(parse_link("surfers-build://thing/t_1"), None);
    }
}
