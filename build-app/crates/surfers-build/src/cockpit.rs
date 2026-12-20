//! The three-pane cockpit's state and what it does: attach to the daemon, follow it, pick a job, load its changes
//! and checks, send words. Drawing lives in rail.rs, topbar.rs, session.rs and inspector.rs.

use crate::composer_input::{ComposerEvent, ComposerInput, MenuKey};
use crate::theme::{self, Theme};
use daemon_client::client::AgentsView;
use daemon_client::diff::{self, Row};
use daemon_client::notes::{LineNote, notes_message};
use daemon_client::runtime::{self, Launch};
use daemon_client::sse::ShellEvent;
use daemon_client::*;
use futures::StreamExt;
use futures::channel::mpsc;
use gpui::{App, AppContext, Context, Entity, FocusHandle, Focusable, ScrollHandle, SharedString, SystemNotification, UniformListScrollHandle, Window, actions};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};

actions!(cockpit, [NewJob, Palette, StopTurn, ShowChanges, ShowChecks, NextJob, PrevJob, ToggleWrap, Close, Quit, ToggleInspector]);

pub fn key_bindings() -> Vec<gpui::KeyBinding> {
    use gpui::KeyBinding as K;
    vec![
        K::new("cmd-n", NewJob, None),
        K::new("cmd-k", Palette, None),
        K::new("cmd-.", StopTurn, None),
        K::new("cmd-1", ShowChanges, None),
        K::new("cmd-2", ShowChecks, None),
        K::new("cmd-alt-down", NextJob, None),
        K::new("cmd-alt-up", PrevJob, None),
        K::new("alt-z", ToggleWrap, None),
        K::new("cmd-i", ToggleInspector, None),
        K::new("escape", Close, Some("Cockpit")),
        K::new("cmd-q", Quit, None),
    ]
}

#[derive(Clone, Debug, PartialEq)]
pub enum Conn {
    Connecting,
    Up,
    /// The event stream dropped; it reconnects by itself.
    Down,
    Failed(String),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Tab {
    Changes,
    Checks,
}

/// Something loaded for one key (a job and when it last changed), so a stale answer is never shown for another job.
pub struct Loaded<T> {
    pub key: String,
    pub value: Option<Result<T, String>>,
}

impl<T> Default for Loaded<T> {
    fn default() -> Self {
        Loaded { key: String::new(), value: None }
    }
}

impl<T> Loaded<T> {
    pub fn ok(&self) -> Option<&T> {
        self.value.as_ref().and_then(|v| v.as_ref().ok())
    }
    pub fn err(&self) -> Option<&str> {
        self.value.as_ref().and_then(|v| v.as_ref().err().map(String::as_str))
    }
    pub fn loading(&self) -> bool {
        !self.key.is_empty() && self.value.is_none()
    }
}

/// A file opened in the diff view.
#[derive(Clone, Debug, PartialEq)]
pub struct OpenFile {
    pub folder: String,
    pub path: String,
}

#[derive(Clone, Debug)]
pub struct Completion {
    pub items: Vec<(String, String)>,
    pub sel: usize,
    pub range: std::ops::Range<usize>,
}

#[derive(Clone, Debug)]
pub enum PaletteItem {
    Job(String),
    NewJobIn(String),
    File(OpenFile),
    Command(&'static str),
}

pub struct PaletteState {
    pub input: Entity<ComposerInput>,
    pub sel: usize,
}

pub struct Toast {
    pub text: String,
    pub error: bool,
    pub at: Instant,
}

pub struct Cockpit {
    pub focus: FocusHandle,
    pub theme: Theme,
    pub daemon: Option<Daemon>,
    follow: Option<Follow>,
    pub conn: Conn,
    pub snap: Arc<Snapshot>,
    pub live: LiveTexts,
    pub badge: u32,
    /// The job open in the centre, and the crew a new job goes to.
    pub selected: Option<String>,
    pub crew: Option<String>,
    /// ⌘N: the composer starts a new job in `crew` instead of writing to the open one.
    pub new_job: bool,
    pub composer: Entity<ComposerInput>,
    pub completion: Option<Completion>,
    pub tab: Tab,
    pub inspector_open: bool,
    pub changes: Loaded<TaskChanges>,
    pub file: Option<OpenFile>,
    pub diff: Loaded<Vec<Row>>,
    pub wrap: bool,
    pub diff_scroll: UniformListScrollHandle,
    pub log_scroll: ScrollHandle,
    /// Notes on lines, per job, until sent as one message.
    pub notes: HashMap<String, Vec<LineNote>>,
    /// The line a note is being written for, and its input.
    pub noting: Option<(LineNote, Entity<ComposerInput>)>,
    pub checks: Loaded<PrChecks>,
    pub check_log: Loaded<String>,
    pub open_runs: HashSet<String>,
    pub palette: Option<PaletteState>,
    pub model_menu: bool,
    pub agents: Option<AgentsView>,
    pub toast: Option<Toast>,
    pub images: HashMap<String, Loaded<Arc<gpui::Image>>>,
    pub docs: HashMap<String, Loaded<String>>,
    /// Notification tags → the job they open.
    pub notified: HashMap<String, String>,
    last_changes_for: Option<(String, f64)>,
    last_pr_for: Option<(String, String)>,
    stick_bottom: bool,
}

impl Focusable for Cockpit {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

pub enum Ui {
    Daemon(Update),
    Attached(Result<Daemon, String>),
    Url(String),
    NoteClicked(String),
}

impl Cockpit {
    pub fn new(window: &mut Window, cx: &mut Context<Self>, urls: mpsc::UnboundedReceiver<String>) -> Self {
        let theme = *theme::for_appearance(window.appearance());
        let composer = cx.new(|cx| ComposerInput::new("Ask for a change, /skill or @file", theme, cx));
        cx.subscribe_in(&composer, window, Self::on_composer).detach();
        cx.observe_window_appearance(window, |this, window, cx| {
            this.theme = *theme::for_appearance(window.appearance());
            let t = this.theme;
            this.composer.update(cx, |c, cx| {
                c.set_theme(t);
                cx.notify();
            });
            cx.notify();
        })
        .detach();

        let (tx, mut rx) = mpsc::unbounded::<Ui>();
        // Attach (or start the daemon) off the UI thread.
        {
            let tx = tx.clone();
            cx.background_spawn(async move {
                let data = runtime::data_dir();
                let launch = Launch::find(env!("CARGO_PKG_VERSION"));
                let log = log_path();
                let r = runtime::attach_or_spawn(&data, launch.as_ref(), &log).map(|a| Daemon::new(a.runtime.port, &a.runtime.token)).map_err(|e| e.to_string());
                let _ = tx.unbounded_send(Ui::Attached(r));
            })
            .detach();
        }
        {
            let tx = tx.clone();
            let mut urls = urls;
            cx.background_spawn(async move {
                while let Some(u) = urls.next().await {
                    if tx.unbounded_send(Ui::Url(u)).is_err() {
                        return;
                    }
                }
            })
            .detach();
        }
        {
            let tx = tx.clone();
            cx.on_system_notification_response(move |r, _| {
                let _ = tx.unbounded_send(Ui::NoteClicked(r.tag.to_string()));
            });
        }
        let ui_tx = tx;
        cx.spawn_in(window, async move |this, cx| {
            while let Some(first) = rx.next().await {
                // Everything that came in together is applied together: one redraw.
                let mut batch = vec![first];
                while let Ok(more) = rx.try_recv() {
                    batch.push(more);
                }
                let ok = this.update_in(cx, |this, window, cx| {
                    for m in batch {
                        this.take(m, &ui_tx, window, cx);
                    }
                    cx.notify();
                });
                if ok.is_err() {
                    return;
                }
            }
        })
        .detach();

        Cockpit {
            focus: cx.focus_handle(),
            theme,
            daemon: None,
            follow: None,
            conn: Conn::Connecting,
            snap: Arc::new(Snapshot::default()),
            live: LiveTexts::default(),
            badge: 0,
            selected: None,
            crew: None,
            new_job: false,
            composer,
            completion: None,
            tab: Tab::Changes,
            inspector_open: true,
            changes: Loaded::default(),
            file: None,
            diff: Loaded::default(),
            wrap: true,
            diff_scroll: UniformListScrollHandle::new(),
            log_scroll: ScrollHandle::new(),
            notes: HashMap::new(),
            noting: None,
            checks: Loaded::default(),
            check_log: Loaded::default(),
            open_runs: HashSet::new(),
            palette: None,
            model_menu: false,
            agents: None,
            toast: None,
            images: HashMap::new(),
            docs: HashMap::new(),
            notified: HashMap::new(),
            last_changes_for: None,
            last_pr_for: None,
            stick_bottom: true,
        }
    }

    fn take(&mut self, m: Ui, tx: &mpsc::UnboundedSender<Ui>, window: &mut Window, cx: &mut Context<Self>) {
        match m {
            Ui::Attached(Ok(d)) => {
                let tx = tx.clone();
                self.follow = Some(follow(d.clone(), move |u| tx.unbounded_send(Ui::Daemon(u)).is_ok()));
                self.daemon = Some(d);
                self.load_agents(cx);
            }
            Ui::Attached(Err(e)) => {
                eprintln!("surfers-build: {e}");
                self.conn = Conn::Failed(e);
            }
            Ui::Daemon(Update::Snapshot(s)) => {
                self.conn = Conn::Up;
                self.snap = s;
                self.after_snapshot(cx);
            }
            Ui::Daemon(Update::Live(ev)) => {
                self.live.take(ev);
                self.stick_to_bottom();
            }
            Ui::Daemon(Update::Connected(up)) => {
                self.conn = if up { Conn::Up } else { Conn::Down };
                if !up {
                    self.live.clear();
                }
            }
            Ui::Daemon(Update::Shell(ev)) => self.shell(ev, cx),
            Ui::Daemon(Update::Poke(_)) => {}
            Ui::Daemon(Update::Error(e)) => {
                eprintln!("surfers-build: {e}");
                if self.snap.projects.is_empty() {
                    self.conn = Conn::Failed(e);
                }
            }
            Ui::Url(u) => self.open_link(&u, window, cx),
            Ui::NoteClicked(tag) => {
                if let Some(task) = self.notified.get(&tag).cloned() {
                    self.select(Some(task), window, cx);
                    cx.activate(true);
                }
            }
        }
    }

    fn shell(&mut self, ev: ShellEvent, cx: &mut Context<Self>) {
        match ev {
            ShellEvent::Badge(n) => self.badge = n,
            ShellEvent::Notify(n) => {
                if let Some(t) = n.task_id.clone().or_else(|| n.open.as_deref().and_then(space::parse_link).and_then(|l| if let space::BuildLink::Task(t) = l { Some(t) } else { None })) {
                    self.notified.insert(n.id.clone(), t);
                }
                cx.show_system_notification(SystemNotification { tag: n.id.into(), title: n.title.into(), body: n.body.into(), actions: vec![] });
            }
            ShellEvent::Unnotify(ids) => {
                for id in ids {
                    self.notified.remove(&id);
                    cx.dismiss_system_notification(&id).detach();
                }
            }
            _ => {}
        }
    }

    /// surfers-build://task/<id> or project/<id>: open it (from Surfers' "Open in Surfers Build ↗", a notification, a link).
    pub fn open_link(&mut self, url: &str, window: &mut Window, cx: &mut Context<Self>) {
        match space::parse_link(url) {
            Some(space::BuildLink::Task(id)) => self.select(Some(id), window, cx),
            Some(space::BuildLink::Project(id)) => {
                self.crew = Some(id);
                self.new_job = true;
                window.focus(&self.composer.focus_handle(cx), cx);
            }
            None => {}
        }
        cx.activate(true);
    }

    fn after_snapshot(&mut self, cx: &mut Context<Self>) {
        let rail = meta::rail(&self.snap);
        if self.selected.as_ref().is_some_and(|id| self.snap.task(id).is_none()) && self.snap.messages.len() > 0 {
            self.selected = None;
        }
        if self.selected.is_none() {
            self.selected = rail.iter().find_map(|g| g.jobs.first().cloned());
        }
        if self.crew.is_none() || self.crew.as_ref().is_some_and(|c| self.snap.project(c).is_none()) {
            self.crew = self.selected.as_ref().and_then(|t| self.snap.task(t)).map(|t| t.project_id.clone()).or_else(|| rail.first().map(|g| g.project_id.clone()));
        }
        self.refresh_inspector(false, cx);
        self.stick_to_bottom();
    }

    fn stick_to_bottom(&mut self) {
        if self.stick_bottom {
            self.log_scroll.scroll_to_bottom();
        }
    }

    pub fn task(&self) -> Option<&Task> {
        self.selected.as_ref().and_then(|id| self.snap.task(id))
    }

    pub fn select(&mut self, id: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        if self.selected != id {
            self.selected = id.clone();
            self.file = None;
            self.diff = Loaded::default();
            self.changes = Loaded::default();
            self.checks = Loaded::default();
            self.check_log = Loaded::default();
            self.last_changes_for = None;
            self.last_pr_for = None;
            self.noting = None;
            self.model_menu = false;
            self.stick_bottom = true;
            self.log_scroll.scroll_to_bottom();
        }
        self.new_job = false;
        if let Some(t) = id.as_ref().and_then(|id| self.snap.task(id)) {
            self.crew = Some(t.project_id.clone());
            if let Some(d) = self.daemon.clone() {
                let tid = t.id.clone();
                cx.background_spawn(async move {
                    let _ = d.seen_task(&tid);
                })
                .detach();
            }
        }
        self.refresh_inspector(true, cx);
        window.focus(&self.composer.focus_handle(cx), cx);
        cx.notify();
    }

    /// Reloads what the inspector shows when the open job changed since it was loaded.
    pub fn refresh_inspector(&mut self, force: bool, cx: &mut Context<Self>) {
        let Some(t) = self.task().cloned() else { return };
        let Some(d) = self.daemon.clone() else { return };
        let stamp = (t.id.clone(), t.updated_at);
        let changed = self.last_changes_for.as_ref() != Some(&stamp);
        // While a job works its files change often: at most one reload per update, and none while one is out.
        if (force || changed) && !self.changes.loading() {
            self.last_changes_for = Some(stamp.clone());
            let key = format!("{}:{}", t.id, t.updated_at);
            self.changes.key = key.clone();
            self.changes.value = None;
            let tid = t.id.clone();
            cx.spawn(async move |this, cx| {
                let r = cx.background_spawn(async move { d.task_changes(&tid).map_err(|e| e.to_string()) }).await;
                let _ = this.update(cx, |this, cx| {
                    if this.changes.key == key {
                        this.changes.value = Some(r);
                        this.pick_first_file(cx);
                        cx.notify();
                    }
                });
            })
            .detach();
        }
        if let Some(pr) = meta::main_pr(&self.snap, &t.id).cloned() {
            let pr_stamp = (pr.id.clone(), format!("{}:{}:{}", pr.checks, pr.updated_at, pr.state));
            if (force || self.last_pr_for.as_ref() != Some(&pr_stamp)) && pr.number.is_some() {
                self.last_pr_for = Some(pr_stamp);
                self.load_checks(&pr.id, cx);
            }
        }
    }

    fn pick_first_file(&mut self, cx: &mut Context<Self>) {
        let still_there = self.file.as_ref().is_some_and(|f| self.changes.ok().is_some_and(|c| c.repos.iter().any(|r| r.folder_name == f.folder && r.files.iter().any(|x| x.path == f.path))));
        if still_there {
            // Same file, maybe new lines: load it again.
            if let Some(f) = self.file.clone() {
                self.open_file(f, cx);
            }
            return;
        }
        let first = self.changes.ok().and_then(|c| c.repos.iter().find_map(|r| r.files.first().map(|f| OpenFile { folder: r.folder_name.clone(), path: f.path.clone() })));
        match first {
            Some(f) => self.open_file(f, cx),
            None => {
                self.file = None;
                self.diff = Loaded::default();
            }
        }
    }

    pub fn open_file(&mut self, f: OpenFile, cx: &mut Context<Self>) {
        let (Some(t), Some(d)) = (self.task().cloned(), self.daemon.clone()) else { return };
        let key = format!("{}:{}:{}:{}", t.id, f.folder, f.path, t.updated_at);
        if self.diff.key == key && self.file.as_ref() == Some(&f) {
            return;
        }
        self.file = Some(f.clone());
        self.diff.key = key.clone();
        self.diff.value = None;
        cx.spawn(async move |this, cx| {
            let r =
                cx.background_spawn(async move { d.file_diff(&t.id, &f.folder, &f.path).map(|d| if d.binary == Some(true) { vec![] } else { diff::parse(&d.diff) }).map_err(|e| e.to_string()) }).await;
            let _ = this.update(cx, |this, cx| {
                if this.diff.key == key {
                    this.diff.value = Some(r);
                    cx.notify();
                }
            });
        })
        .detach();
        cx.notify();
    }

    fn load_checks(&mut self, pr_id: &str, cx: &mut Context<Self>) {
        let Some(d) = self.daemon.clone() else { return };
        let key = pr_id.to_string();
        self.checks.key = key.clone();
        self.checks.value = None;
        let id = key.clone();
        cx.spawn(async move |this, cx| {
            let r = cx.background_spawn(async move { d.pr_checks(&id).map_err(|e| e.to_string()) }).await;
            let _ = this.update(cx, |this, cx| {
                if this.checks.key == key {
                    this.checks.value = Some(r);
                    cx.notify();
                }
            });
        })
        .detach();
    }

    pub fn open_check_log(&mut self, pr_id: String, job: u64, cx: &mut Context<Self>) {
        let Some(d) = self.daemon.clone() else { return };
        let key = format!("{pr_id}:{job}");
        if self.check_log.key == key {
            self.check_log = Loaded::default();
            return cx.notify();
        }
        self.check_log.key = key.clone();
        self.check_log.value = None;
        cx.spawn(async move |this, cx| {
            let r = cx.background_spawn(async move { d.check_log(&pr_id, job).map_err(|e| e.to_string()) }).await;
            let _ = this.update(cx, |this, cx| {
                if this.check_log.key == key {
                    this.check_log.value = Some(r);
                    cx.notify();
                }
            });
        })
        .detach();
        cx.notify();
    }

    /// Fetches an artifact's file (image bytes or Markdown text) once.
    pub fn load_artifact(&mut self, m: &Message, cx: &mut Context<Self>) {
        let (Some(d), Some(file)) = (self.daemon.clone(), m.attachments.first().cloned()) else { return };
        let key = m.id.clone();
        let image = file.mime.starts_with("image/");
        if image && self.images.contains_key(&key) || !image && self.docs.contains_key(&key) {
            return;
        }
        if image {
            self.images.insert(key.clone(), Loaded { key: key.clone(), value: None });
        } else {
            self.docs.insert(key.clone(), Loaded { key: key.clone(), value: None });
        }
        let project = m.project_id.clone();
        cx.spawn(async move |this, cx| {
            let r = cx.background_spawn(async move { d.file_bytes(&project, &file).map_err(|e| e.to_string()).map(|b| (b, file.mime)) }).await;
            let _ = this.update(cx, |this, cx| {
                match r {
                    Ok((bytes, mime)) if image => {
                        let fmt = match mime.as_str() {
                            "image/jpeg" => gpui::ImageFormat::Jpeg,
                            "image/webp" => gpui::ImageFormat::Webp,
                            "image/gif" => gpui::ImageFormat::Gif,
                            _ => gpui::ImageFormat::Png,
                        };
                        this.images.insert(key.clone(), Loaded { key, value: Some(Ok(Arc::new(gpui::Image::from_bytes(fmt, bytes)))) });
                    }
                    Ok((bytes, _)) => {
                        this.docs.insert(key.clone(), Loaded { key, value: Some(Ok(String::from_utf8_lossy(&bytes).into_owned())) });
                    }
                    Err(e) if image => {
                        this.images.insert(key.clone(), Loaded { key, value: Some(Err(e)) });
                    }
                    Err(e) => {
                        this.docs.insert(key.clone(), Loaded { key, value: Some(Err(e)) });
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Runs a daemon call off the UI thread; a failure shows as a red toast that stays until closed.
    pub fn call(&mut self, cx: &mut Context<Self>, ok: Option<&'static str>, f: impl FnOnce(&Daemon) -> anyhow::Result<serde_json::Value> + Send + 'static) {
        let Some(d) = self.daemon.clone() else {
            return self.say("Not connected to the Surfers daemon yet.", true, cx);
        };
        let refresh = self.follow.as_ref().map(|_| ());
        cx.spawn(async move |this, cx| {
            let r = cx.background_spawn(async move { f(&d).map_err(|e| e.to_string()) }).await;
            let _ = this.update(cx, |this, cx| match r {
                Ok(_) => {
                    if let Some(msg) = ok {
                        this.say(msg, false, cx);
                    }
                    if refresh.is_some() {
                        if let Some(f) = &this.follow {
                            f.refresh();
                        }
                    }
                }
                Err(e) => this.say(&e, true, cx),
            });
        })
        .detach();
    }

    pub fn say(&mut self, text: &str, error: bool, cx: &mut Context<Self>) {
        self.toast = Some(Toast { text: text.to_string(), error, at: Instant::now() });
        if !error {
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(Duration::from_secs(3)).await;
                let _ = this.update(cx, |this, cx| {
                    if this.toast.as_ref().is_some_and(|t| !t.error && t.at.elapsed() >= Duration::from_secs(3)) {
                        this.toast = None;
                        cx.notify();
                    }
                });
            })
            .detach();
        }
        cx.notify();
    }

    /// Your words to the open job (or, in new-job mode, to its crew's lead, which starts the job).
    pub fn send_words(&mut self, text: String, interject: bool, cx: &mut Context<Self>) {
        let text = text.trim().to_string();
        if text.is_empty() {
            return;
        }
        self.stick_bottom = true;
        if self.new_job || self.selected.is_none() {
            let Some(crew) = self.crew.clone() else {
                return self.say("Pick a crew in the rail first.", true, cx);
            };
            self.new_job = false;
            return self.call(cx, Some("Sent. The crew starts the job in a moment."), move |d| d.send_lead(&crew, &text));
        }
        let id = self.selected.clone().unwrap();
        self.call(cx, None, move |d| d.send_task(&id, &text, interject));
    }

    fn on_composer(&mut self, input: &Entity<ComposerInput>, ev: &ComposerEvent, window: &mut Window, cx: &mut Context<Self>) {
        match ev {
            ComposerEvent::Submit { interject } => {
                let notes = self.selected.as_ref().and_then(|id| self.notes.get(id)).cloned().unwrap_or_default();
                let typed = input.update(cx, |i, cx| i.take(window, cx));
                if !notes.is_empty() && !self.new_job {
                    let id = self.selected.clone().unwrap();
                    self.notes.remove(&id);
                    let text = notes_message(&notes, &typed);
                    self.send_words(text, *interject, cx);
                } else {
                    self.send_words(typed, *interject, cx);
                }
                self.completion = None;
            }
            ComposerEvent::Edited => self.update_completion(cx),
            ComposerEvent::MenuKey(k) => self.menu_key(*k, window, cx),
        }
    }

    fn update_completion(&mut self, cx: &mut Context<Self>) {
        let c = self.composer.read(cx).buf.completing();
        self.completion = c.map(|c| {
            let items: Vec<(String, String)> = match c.sigil {
                '/' => {
                    let crew = self.crew.clone().unwrap_or_default();
                    let mut skills: Vec<(usize, (String, String))> = self
                        .snap
                        .skills_for(&crew)
                        .into_iter()
                        .filter_map(|s| meta::fuzzy(&c.query, &s.slug).map(|score| (score, (format!("/{} ", s.slug), if s.summary.is_empty() { s.title } else { s.summary }))))
                        .collect();
                    skills.sort_by_key(|(s, _)| *s);
                    skills.into_iter().map(|(_, i)| i).take(8).collect()
                }
                _ => {
                    let mut files: Vec<(usize, (String, String))> = self
                        .changes
                        .ok()
                        .into_iter()
                        .flat_map(|ch| ch.repos.iter().flat_map(|r| r.files.iter().map(move |f| (r.folder_name.clone(), f.path.clone()))))
                        .chain(self.task().into_iter().flat_map(|t| t.worktrees.iter().flat_map(|w| w.changed.iter().map(move |p| (w.folder_name.clone(), p.clone())))))
                        .filter_map(|(folder, p)| meta::fuzzy(&c.query, &p).map(|s| (s, (format!("@{p} "), folder))))
                        .collect();
                    files.sort_by_key(|(s, _)| *s);
                    files.dedup_by(|a, b| a.1.0 == b.1.0);
                    files.into_iter().map(|(_, i)| i).take(8).collect()
                }
            };
            Completion { items, sel: 0, range: c.range }
        });
        if self.completion.as_ref().is_some_and(|c| c.items.is_empty()) {
            self.completion = None;
        }
        let open = self.completion.is_some();
        self.composer.update(cx, |c, _| c.menu_open = open);
        cx.notify();
    }

    fn menu_key(&mut self, k: MenuKey, window: &mut Window, cx: &mut Context<Self>) {
        let Some(c) = self.completion.as_mut() else { return };
        match k {
            MenuKey::Up => c.sel = c.sel.checked_sub(1).unwrap_or(c.items.len() - 1),
            MenuKey::Down => c.sel = (c.sel + 1) % c.items.len(),
            MenuKey::Accept => {
                let i = c.sel;
                return self.accept_completion(i, window, cx);
            }
            MenuKey::Close => {
                self.completion = None;
                self.composer.update(cx, |c, _| c.menu_open = false);
            }
        }
        cx.notify();
    }

    pub fn accept_completion(&mut self, i: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(c) = self.completion.take() else { return };
        if let Some((insert, _)) = c.items.get(i) {
            let insert = insert.clone();
            self.composer.update(cx, |input, cx| {
                input.menu_open = false;
                input.replace_range(c.range.clone(), &insert, window, cx);
            });
        }
        self.completion = None;
        self.composer.update(cx, |c, _| c.menu_open = false);
        cx.notify();
    }

    /// A tap on a [!CHOOSE] option, a Next step or a top-bar action: said to the job in words (actions stay with the
    /// agent, docs product principle).
    pub fn say_to_job(&mut self, words: &str, cx: &mut Context<Self>) {
        self.send_words(words.to_string(), false, cx);
    }

    pub fn answer(&mut self, q: &Question, option: &str, cx: &mut Context<Self>) {
        let (Some(t), qid, opt) = (self.selected.clone(), q.id.clone(), option.to_string()) else { return };
        self.call(cx, None, move |d| d.answer(&t, &qid, &opt));
    }

    pub fn stop(&mut self, cx: &mut Context<Self>) {
        if let Some(t) = self.selected.clone() {
            self.call(cx, Some("Stopped."), move |d| d.stop_task(&t));
        }
    }

    pub fn stop_job(&mut self, job: String, cx: &mut Context<Self>) {
        self.call(cx, Some("Stopping the job."), move |d| d.stop_job(&job));
    }

    pub fn copy(&mut self, text: &str, what: &str, cx: &mut Context<Self>) {
        cx.write_to_clipboard(gpui::ClipboardItem::new_string(text.to_string()));
        self.say(&format!("Copied {what}."), false, cx);
    }

    pub fn toggle_model_menu(&mut self, cx: &mut Context<Self>) {
        self.model_menu = !self.model_menu;
        self.completion = None;
        if self.model_menu {
            self.load_agents(cx);
        }
        cx.notify();
    }

    /// Your AIs and their models (names for the chip, the picker's list). Asked again on every menu open.
    fn load_agents(&mut self, cx: &mut Context<Self>) {
        let Some(d) = self.daemon.clone() else { return };
        cx.spawn(async move |this, cx| {
            let r = cx.background_spawn(async move { d.agents() }).await;
            let _ = this.update(cx, |this, cx| {
                if let Ok(a) = r {
                    this.agents = Some(a);
                }
                cx.notify();
            });
        })
        .detach();
    }

    pub fn pick_model(&mut self, agent: String, model: String, cx: &mut Context<Self>) {
        self.model_menu = false;
        if let Some(t) = self.selected.clone() {
            self.call(cx, Some("Model changed for this job."), move |d| d.set_task_model(&t, &agent, &model));
        }
    }

    // ----- notes on diff lines -----

    pub fn start_note(&mut self, row: &Row, window: &mut Window, cx: &mut Context<Self>) {
        let (Some(f), Some((_, line))) = (self.file.clone(), row.anchor()) else { return };
        let t = self.theme;
        let input = cx.new(|cx| ComposerInput::new("Note on this line", t, cx));
        cx.subscribe_in(&input, window, |this, input, ev: &ComposerEvent, window, cx| match ev {
            ComposerEvent::Submit { .. } => {
                let body = input.update(cx, |i, cx| i.take(window, cx));
                this.add_note(body, window, cx);
            }
            ComposerEvent::MenuKey(MenuKey::Close) => {
                this.noting = None;
                window.focus(&this.composer.focus_handle(cx), cx);
                cx.notify();
            }
            _ => {}
        })
        .detach();
        window.focus(&input.focus_handle(cx), cx);
        self.noting = Some((LineNote { path: f.path, line, code: row.text.clone(), body: String::new() }, input));
        cx.notify();
    }

    pub fn add_note(&mut self, body: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some((mut n, _)) = self.noting.take() else { return };
        if body.trim().is_empty() {
            return cx.notify();
        }
        n.body = body;
        if let Some(id) = self.selected.clone() {
            self.notes.entry(id).or_default().push(n);
        }
        window.focus(&self.composer.focus_handle(cx), cx);
        cx.notify();
    }

    pub fn drop_note(&mut self, i: usize, cx: &mut Context<Self>) {
        if let Some(id) = self.selected.clone() {
            if let Some(list) = self.notes.get_mut(&id) {
                if i < list.len() {
                    list.remove(i);
                }
            }
        }
        cx.notify();
    }

    pub fn send_notes(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let typed = self.composer.update(cx, |i, cx| i.take(window, cx));
        if let Some(id) = self.selected.clone() {
            if let Some(list) = self.notes.remove(&id) {
                if !list.is_empty() {
                    return self.send_words(notes_message(&list, &typed), false, cx);
                }
            }
        }
        self.send_words(typed, false, cx);
    }

    pub fn job_notes(&self) -> &[LineNote] {
        self.selected.as_ref().and_then(|id| self.notes.get(id)).map(Vec::as_slice).unwrap_or(&[])
    }

    // ----- palette -----

    pub fn open_palette(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.palette.is_some() {
            self.palette = None;
            window.focus(&self.composer.focus_handle(cx), cx);
            return cx.notify();
        }
        let t = self.theme;
        let input = cx.new(|cx| {
            let mut i = ComposerInput::new("Jump to a job, crew or file", t, cx);
            i.menu_open = true;
            i
        });
        cx.subscribe_in(&input, window, |this, _, ev: &ComposerEvent, window, cx| match ev {
            ComposerEvent::MenuKey(MenuKey::Up) => {
                if let Some(p) = this.palette.as_mut() {
                    p.sel = p.sel.saturating_sub(1);
                }
                cx.notify();
            }
            ComposerEvent::MenuKey(MenuKey::Down) => {
                let n = this.palette_items(cx).len();
                if let Some(p) = this.palette.as_mut() {
                    p.sel = (p.sel + 1).min(n.saturating_sub(1));
                }
                cx.notify();
            }
            ComposerEvent::MenuKey(MenuKey::Accept) | ComposerEvent::Submit { .. } => {
                let sel = this.palette.as_ref().map_or(0, |p| p.sel);
                this.pick_palette(sel, window, cx);
            }
            ComposerEvent::MenuKey(MenuKey::Close) => {
                this.palette = None;
                window.focus(&this.composer.focus_handle(cx), cx);
                cx.notify();
            }
            ComposerEvent::Edited => {
                if let Some(p) = this.palette.as_mut() {
                    p.sel = 0;
                }
                cx.notify();
            }
        })
        .detach();
        window.focus(&input.focus_handle(cx), cx);
        self.palette = Some(PaletteState { input, sel: 0 });
        cx.notify();
    }

    pub fn palette_items(&self, cx: &App) -> Vec<(PaletteItem, String, String)> {
        let Some(p) = &self.palette else { return vec![] };
        let q = p.input.read(cx).text().to_string();
        let mut out: Vec<(usize, (PaletteItem, String, String))> = Vec::new();
        for g in meta::rail(&self.snap) {
            for id in &g.jobs {
                if let Some(t) = self.snap.task(id) {
                    if let Some(s) = meta::fuzzy(&q, &t.title) {
                        out.push((s, (PaletteItem::Job(id.clone()), t.title.clone(), format!("{} · {}", t.status.label(), g.name))));
                    }
                }
            }
            if let Some(s) = meta::fuzzy(&q, &format!("new job {}", g.name)) {
                out.push((s + 2, (PaletteItem::NewJobIn(g.project_id.clone()), format!("New job in {}", g.name), "⌘N".into())));
            }
        }
        if let Some(c) = self.changes.ok() {
            for r in &c.repos {
                for f in &r.files {
                    if let Some(s) = meta::fuzzy(&q, &f.path) {
                        out.push((s + 1, (PaletteItem::File(OpenFile { folder: r.folder_name.clone(), path: f.path.clone() }), f.path.clone(), format!("+{} −{}", f.added, f.removed))));
                    }
                }
            }
        }
        for (cmd, hint) in [("Show changes", "⌘1"), ("Show checks and terminal", "⌘2"), ("Stop the turn", "⌘."), ("Wrap or scroll long lines", "⌥Z")] {
            if let Some(s) = meta::fuzzy(&q, cmd) {
                out.push((s + 3, (PaletteItem::Command(cmd), cmd.to_string(), hint.to_string())));
            }
        }
        out.sort_by_key(|(s, _)| *s);
        out.into_iter().map(|(_, i)| i).take(12).collect()
    }

    pub fn pick_palette(&mut self, i: usize, window: &mut Window, cx: &mut Context<Self>) {
        let items = self.palette_items(cx);
        self.palette = None;
        match items.into_iter().nth(i).map(|x| x.0) {
            Some(PaletteItem::Job(id)) => self.select(Some(id), window, cx),
            Some(PaletteItem::NewJobIn(p)) => {
                self.crew = Some(p);
                self.new_job = true;
                window.focus(&self.composer.focus_handle(cx), cx);
            }
            Some(PaletteItem::File(f)) => {
                self.tab = Tab::Changes;
                self.inspector_open = true;
                self.open_file(f, cx);
                window.focus(&self.composer.focus_handle(cx), cx);
            }
            Some(PaletteItem::Command(c)) => {
                match c {
                    "Show changes" => self.tab = Tab::Changes,
                    "Show checks and terminal" => self.tab = Tab::Checks,
                    "Stop the turn" => self.stop(cx),
                    _ => self.wrap = !self.wrap,
                }
                window.focus(&self.composer.focus_handle(cx), cx);
            }
            None => window.focus(&self.composer.focus_handle(cx), cx),
        }
        cx.notify();
    }

    // ----- actions -----

    pub fn on_new_job(&mut self, _: &NewJob, window: &mut Window, cx: &mut Context<Self>) {
        if self.crew.is_none() {
            self.crew = meta::rail(&self.snap).first().map(|g| g.project_id.clone());
        }
        self.new_job = true;
        window.focus(&self.composer.focus_handle(cx), cx);
        cx.notify();
    }
    pub fn on_palette(&mut self, _: &Palette, window: &mut Window, cx: &mut Context<Self>) {
        self.open_palette(window, cx);
    }
    pub fn on_stop(&mut self, _: &StopTurn, _: &mut Window, cx: &mut Context<Self>) {
        self.stop(cx);
    }
    pub fn on_changes(&mut self, _: &ShowChanges, _: &mut Window, cx: &mut Context<Self>) {
        self.tab = Tab::Changes;
        self.inspector_open = true;
        cx.notify();
    }
    pub fn on_checks(&mut self, _: &ShowChecks, _: &mut Window, cx: &mut Context<Self>) {
        self.tab = Tab::Checks;
        self.inspector_open = true;
        cx.notify();
    }
    pub fn on_wrap(&mut self, _: &ToggleWrap, _: &mut Window, cx: &mut Context<Self>) {
        self.wrap = !self.wrap;
        cx.notify();
    }
    pub fn on_inspector(&mut self, _: &ToggleInspector, _: &mut Window, cx: &mut Context<Self>) {
        self.inspector_open = !self.inspector_open;
        cx.notify();
    }
    fn step_job(&mut self, by: isize, window: &mut Window, cx: &mut Context<Self>) {
        let all: Vec<String> = meta::rail(&self.snap).into_iter().flat_map(|g| g.jobs).collect();
        if all.is_empty() {
            return;
        }
        let at = self.selected.as_ref().and_then(|s| all.iter().position(|x| x == s)).unwrap_or(0) as isize;
        let next = (at + by).rem_euclid(all.len() as isize) as usize;
        self.select(Some(all[next].clone()), window, cx);
    }
    pub fn on_next(&mut self, _: &NextJob, window: &mut Window, cx: &mut Context<Self>) {
        self.step_job(1, window, cx);
    }
    pub fn on_prev(&mut self, _: &PrevJob, window: &mut Window, cx: &mut Context<Self>) {
        self.step_job(-1, window, cx);
    }
    pub fn on_close(&mut self, _: &Close, window: &mut Window, cx: &mut Context<Self>) {
        if self.palette.is_some() || self.model_menu || self.noting.is_some() || self.new_job {
            self.palette = None;
            self.model_menu = false;
            self.noting = None;
            self.new_job = false;
            window.focus(&self.composer.focus_handle(cx), cx);
        } else if self.toast.is_some() {
            self.toast = None;
        }
        cx.notify();
    }

    pub fn set_stick_bottom(&mut self, v: bool) {
        self.stick_bottom = v;
    }
}

pub fn log_path() -> std::path::PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
    if cfg!(target_os = "macos") { std::path::PathBuf::from(home).join("Library/Logs/com.heysurfers.build/daemon.log") } else { runtime::data_dir().join("logs").join("build-daemon.log") }
}

/// Plain one-line labels for a few things the UI repeats.
pub fn short(s: &str, n: usize) -> SharedString {
    let mut out: String = s.chars().take(n).collect();
    if s.chars().count() > n {
        out.push('…');
    }
    out.into()
}
