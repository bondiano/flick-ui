mod profile;
mod smoke;
use crate::{Tree, attr, disabled, input, surface, surface_node};
use flick_desktop_runner::{Inbox, Input, Runner, SendError};
pub use profile::profile_desk;
use std::cell::Cell;
use std::rc::Rc;
use std::sync::{Arc, mpsc};
use zgui::prelude::*;
use zgui::reactive::RenderEffect;

type Service = Box<dyn FnMut(String, String) -> Result<String, String> + Send>;
type Factory = Box<dyn FnOnce(Inbox) -> Service>;
type DocumentFailure = Rc<Cell<Option<flick_desktop_runner::Error>>>;

enum Source {
    Image(String, Option<Factory>),
    Document(i32, DocumentFailure),
}

pub fn open(image: String, module: String) -> Result<(), zgui::Error> {
    run(Source::Image(image, None), module, None, None)
}

pub fn open_service(
    image: String,
    module: String,
    factory: impl FnOnce(Inbox) -> Service + 'static,
) -> Result<(), zgui::Error> {
    run(
        Source::Image(image, Some(Box::new(factory))),
        module,
        None,
        None,
    )
}

pub fn document(owner: i32, title: String) -> Result<(), Box<dyn std::error::Error>> {
    let probe = (std::env::var("FLICK_DESKTOP_SMOKE").as_deref() == Ok("1"))
        .then(smoke::ResultFlag::default);
    // Closing a zgui window normally returns Ok even when its worker failed.
    // Report that failure to the VM through this subprocess's exit status.
    let failure = DocumentFailure::default();
    run(
        Source::Document(owner, failure.clone()),
        title,
        probe.clone(),
        None,
    )?;
    if let Some(error) = failure.take() {
        return Err(error.into());
    }
    if probe.is_some_and(|passed| !passed.get()) {
        return Err("document smoke scenario failed".into());
    }
    Ok(())
}

fn launch(
    image: &str,
    module: &str,
    factory: Option<Factory>,
    wake: impl Fn() + Send + Sync + 'static,
) -> Result<Runner, flick_desktop_runner::Error> {
    let Some(factory) = factory else {
        return Runner::launch(image, module, wake);
    };
    // launch_with reports readiness before the first guest instruction. The
    // service may receive a request immediately, before we have its Inbox.
    let (tx, rx) = mpsc::sync_channel::<Service>(1);
    let mut service = None;
    let runner = Runner::launch_with(image, module, wake, move |name, value| {
        if service.is_none() {
            service = Some(rx.recv().map_err(|e| e.to_string())?);
        }
        service.as_mut().unwrap()(name, value)
    })?;
    let _ = tx.send(factory(runner.inbox()));
    Ok(runner)
}

pub fn smoke(image: String, module: String) -> Result<(), Box<dyn std::error::Error>> {
    let result = smoke::ResultFlag::default();
    run(
        Source::Image(image, None),
        module,
        Some(result.clone()),
        None,
    )?;
    if !result.get() {
        return Err("window smoke scenario failed".into());
    }
    Ok(())
}

fn run(
    mut source: Source,
    module: String,
    probe: Option<smoke::ResultFlag>,
    profile: Option<Rc<profile::Probe>>,
) -> Result<(), zgui::Error> {
    let mut app = app()
        .with_title(format!("Flick · {module}"))
        .with_size(820.0, 620.0)
        .with_stylesheet(include_str!("desktop.css"));
    // Occluded windows can stop receiving display ticks. Keep automated
    // windows visible without changing the level of interactive windows.
    if probe.is_some() || profile.is_some() {
        app = app.with_level(WindowLevel::AlwaysOnTop);
    }
    if let Some(driver) = &profile {
        app = app.with_probe(driver.clone());
    }
    app.run(move || {
        let ready = RwSignal::new(0_u64);
        let ui = ui();
        let wake = move || {
            ui.post(move || {
                let _ = ready.try_update(|tick| *tick += 1);
            });
        };
        let (runner, failure) = match &mut source {
            Source::Image(image, factory) => (launch(image, &module, factory.take(), wake), None),
            Source::Document(owner, failure) => {
                (Runner::document(*owner, wake), Some(failure.clone()))
            }
        };
        match runner {
            Ok(runner) => mount(
                runner,
                ready,
                &module,
                probe.clone(),
                profile.clone(),
                failure,
            ),
            Err(error) => {
                if let Some(failure) = failure {
                    failure.set(Some(error.clone()));
                    use_window().close();
                } else {
                    eprintln!("{error}");
                    if probe.is_some() || profile.is_some() {
                        use_window().close();
                    }
                }
                AnyView::new(view! { text {{error.to_string()}} })
            }
        }
    })
}

#[derive(Clone, Copy)]
struct Window {
    tree: RwSignal<Arc<Tree>>,
    inbox: StoredValue<Inbox>,
    status: RwSignal<String>,
    submissions: Option<StoredValue<surface::Submissions>>,
}

fn mount(
    mut runner: Runner,
    ready: RwSignal<u64>,
    module: &str,
    probe: Option<smoke::ResultFlag>,
    profile: Option<Rc<profile::Probe>>,
    failure: Option<DocumentFailure>,
) -> AnyView {
    let document = failure.is_some();
    let window = Window {
        tree: RwSignal::new(Arc::new(Tree::default())),
        inbox: StoredValue::new(runner.inbox()),
        status: RwSignal::new(String::new()),
        submissions: probe
            .as_ref()
            .map(|_| StoredValue::new(surface::Submissions::default())),
    };
    let receipt = profile
        .as_ref()
        .map(|_| RwSignal::new(None::<std::time::Instant>));
    let desktop = use_window();
    let effect = RenderEffect::new(move |_| {
        ready.track();
        if let Some(frame) = runner.try_frame() {
            if let Some(receipt) = receipt {
                receipt.set(Some(std::time::Instant::now()));
            }
            match window.tree.get_untracked().stage(&frame.nodes) {
                Ok(mut next) => {
                    // The view may lag the field by several queued edits.
                    for node in next.nodes.values_mut().filter(|n| n.tag == "input") {
                        if let Some((_, id)) = node.events.iter().find(|(name, _)| name == "input")
                        {
                            if let Some(draft) = frame.pending_edit(*id) {
                                if let Some((_, text)) =
                                    node.attrs.iter_mut().find(|(key, _)| key == "value")
                                {
                                    *text = draft;
                                }
                            }
                        }
                    }
                    window.tree.set(Arc::new(next));
                    frame.accept();
                }
                Err(reason) => {
                    window.status.set(reason.clone());
                    frame.reject(reason);
                    window.tree.set(Arc::new(Tree::default()));
                }
            }
        } else if runner.is_closed() {
            window.tree.set(Arc::new(Tree::default()));
            if let Err(error) = runner.close() {
                window.status.set(error.to_string());
                if let Some(failure) = &failure {
                    failure.set(Some(error));
                } else {
                    eprintln!("{error}");
                }
            }
            if document {
                desktop.close();
            }
        }
    });
    on_cleanup_local(move || drop(effect));
    let root = NodeRef::new();
    if let (Some(driver), Some(receipt)) = (profile, receipt) {
        driver.mount(window, root, receipt);
    }
    if let Some(probe) = probe {
        smoke::check(module, window, root, probe, document);
    }
    AnyView::new(view! {
        column(class = "root", node_ref = root) {
            {window.children(-1)}
            text(class = "error") {{move || window.status.get()}}
        }
    })
}

impl Window {
    fn send(self, input: Input) {
        if let Some(inbox) = self.inbox.try_get_value() {
            if let Err(SendError::Full) = inbox.send(input) {
                self.status
                    .set("Input queue is full. The last event was rejected.".into());
            }
        }
    }

    fn emit(self, id: i32, name: &str, value: String) {
        if let Some(tree) = self.tree.try_get_untracked() {
            if let Some(node) = tree.nodes.get(&id) {
                if let Some(event) = input(node, name, value) {
                    self.send(event);
                }
            }
        }
    }

    fn children(self, parent: i32) -> AnyView {
        let ids = move || {
            self.tree
                .get()
                .children
                .get(&parent)
                .cloned()
                .unwrap_or_default()
        };
        AnyView::new(view! {
            for id in ids, key = |id: &i32| *id {
                {self.render(id)}
            }
        })
    }

    fn render(self, id: i32) -> AnyView {
        let original = self.tree.get_untracked().nodes[&id].clone();
        let node = RwSignal::new(original.clone());
        let follow = RenderEffect::new(move |_| {
            if let Some(next) = self.tree.get().nodes.get(&id) {
                if node.with_untracked(|current| current != next) {
                    node.set(next.clone());
                }
            }
        });
        on_cleanup_local(move || drop(follow));
        if surface_node(&original) {
            return surface::view(node, self.submissions, move |event| self.send(event));
        }
        let label = move || self.tree.get().label(id);
        let role = match original.tag.as_str() {
            "input" => Role::TextInput,
            "link" => Role::Link,
            _ => Role::Button,
        };
        let off = move || node.with(disabled);
        let attrs = Attrs::new()
            .state(UiState::DISABLED, off)
            .a11y_from(A11yBinding::new(role).label(label).disabled(off));
        let key = move |ev: &mut EventCx<'_, events::KeyDown>| {
            if ev.key == Key::Named(NamedKey::Enter)
                && node.with_untracked(|n| n.events.iter().any(|(name, _)| name == "submit"))
            {
                self.emit(id, "submit", String::new());
            } else {
                self.emit(
                    id,
                    "key",
                    ev.key.as_str().unwrap_or("Unidentified").to_owned(),
                );
            }
        };
        match original.tag.as_str() {
            "input" => {
                let element = NodeRef::new();
                let follow = RenderEffect::new(move |_| {
                    let current = node.get();
                    if element.get().is_some() {
                        if let Some(value) = attr(&current, "value") {
                            element.set_value(value);
                        }
                    }
                });
                on_cleanup_local(move || drop(follow));
                AnyView::new(view! {
                    field(node_ref = element, tabindex = Focus::Sequential, {..attrs},
                        on:input = move |ev| self.emit(id, "input", ev.value.to_string()),
                        on:key_down = key,
                        on:focus_in = move |_| self.emit(id, "focus", String::new()),
                        on:focus_out = move |_| self.emit(id, "blur", String::new()),
                        on:pointer_enter = move |_| self.emit(id, "enter", String::new()),
                        on:pointer_leave = move |_| self.emit(id, "leave", String::new())
                    ) {{attr(&original, "value").unwrap_or_default().to_owned()}}
                })
            }
            "button" | "link" => AnyView::new(view! {
                control(tabindex = Focus::Sequential, {..attrs},
                    on:click = move |_| self.emit(id, "click", String::new()),
                    on:key_down = key,
                    on:focus_in = move |_| self.emit(id, "focus", String::new()),
                    on:focus_out = move |_| self.emit(id, "blur", String::new()),
                    on:pointer_enter = move |_| self.emit(id, "enter", String::new()),
                    on:pointer_leave = move |_| self.emit(id, "leave", String::new())
                ) {{self.children(id)}}
            }),
            "image" => AnyView::new(view! { label {{label}} }),
            "text" => AnyView::new(view! { text {{move || node.get().text}} }),
            "row" => AnyView::new(view! { row {{self.children(id)}} }),
            "scroll" => AnyView::new(view! { scroll {{self.children(id)}} }),
            _ => AnyView::new(view! { column {{self.children(id)}} }),
        }
    }
}
