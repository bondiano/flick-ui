//! Validate an entire VM frame before publishing any part of it to zgui.
#![forbid(unsafe_code)]
use flick_desktop_runner::{Input, Node};
use std::collections::{HashMap, HashSet};

pub mod surface;
mod window;
pub use window::{document, open, open_service, profile_desk, smoke};

#[derive(Default)]
struct Tree {
    nodes: HashMap<i32, Node>,
    children: HashMap<i32, Vec<i32>>,
    last_binding: Option<i32>,
}

fn attr<'a>(node: &'a Node, name: &str) -> Option<&'a str> {
    node.attrs
        .iter()
        .find(|pair| pair.0 == name)
        .map(|pair| pair.1.as_str())
}

fn disabled(node: &Node) -> bool {
    attr(node, "disabled").is_some_and(|value| value != "false")
}

fn input(node: &Node, event: &str, value: String) -> Option<Input> {
    if disabled(node) {
        return None;
    }
    let (_, binding) = node.events.iter().find(|(name, _)| name == event)?;
    Some(Input {
        binding: *binding,
        event: event.into(),
        value,
    })
}

fn surface_node(node: &Node) -> bool {
    attr(node, "data-gpu-scene").is_some()
}

impl Tree {
    fn stage(&self, nodes: &[Node]) -> Result<Self, String> {
        let mut next = Self {
            last_binding: self.last_binding,
            ..Self::default()
        };
        let mut ancestry = vec![-1];
        let mut bindings = HashSet::new();
        for node in nodes {
            surface::validate(node).map_err(|error| format!("surface {}: {error:?}", node.id))?;
            let id = node.id;
            if id < 0 || next.nodes.contains_key(&id) {
                return Err(format!("invalid or repeated node {id}"));
            }
            if !matches!(
                node.tag.as_str(),
                "stack"
                    | "list"
                    | "row"
                    | "scroll"
                    | "text"
                    | "button"
                    | "link"
                    | "image"
                    | "input"
            ) {
                return Err(format!("unsupported desktop element {}", node.tag));
            }
            if let Some(old) = self.nodes.get(&id) {
                if old.tag != node.tag
                    || old.parent != node.parent
                    || surface_node(old) != surface_node(node)
                {
                    return Err(format!("node {id} changed identity"));
                }
            }
            while ancestry.last().is_some_and(|parent| *parent != node.parent) {
                ancestry.pop();
            }
            if ancestry.is_empty()
                || ancestry.len() > 256
                || (node.parent == -1 && !next.nodes.is_empty())
            {
                return Err(format!("invalid preorder at {id}"));
            }
            for (event, binding) in &node.events {
                if *binding < 0
                    || !matches!(
                        event.as_str(),
                        "click" | "input" | "submit" | "key" | "enter" | "leave" | "focus" | "blur"
                    )
                    || !bindings.insert(*binding)
                {
                    return Err(format!("invalid binding {binding} on {id}"));
                }
                // Ui.Host allocates monotonically. A callback captured by a
                // former control can never be redirected or resurrected.
                if self.last_binding.is_some_and(|last| *binding <= last)
                    && !self.nodes.get(&id).is_some_and(|old| {
                        old.events
                            .iter()
                            .any(|(name, b)| b == binding && name == event)
                    })
                {
                    return Err(format!("reused binding {binding} on {id}"));
                }
                next.last_binding = next.last_binding.max(Some(*binding));
            }
            if !matches!(node.tag.as_str(), "text" | "input" | "image") && !surface_node(node) {
                ancestry.push(id);
            }
            next.children.entry(node.parent).or_default().push(id);
            next.nodes.insert(id, node.clone());
        }
        if next.nodes.is_empty() {
            return Err("missing desktop root".into());
        }
        Ok(next)
    }

    fn label(&self, id: i32) -> String {
        let Some(node) = self.nodes.get(&id) else {
            return String::new();
        };
        if let Some(label) = attr(node, "aria-label").or_else(|| attr(node, "alt")) {
            return label.into();
        }
        if node.tag == "text" {
            return node.text.clone();
        }
        self.children
            .get(&id)
            .into_iter()
            .flatten()
            .map(|child| self.label(*child))
            .collect::<Vec<_>>()
            .join(" ")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn node(id: i32, parent: i32, tag: &str) -> Node {
        Node {
            id,
            parent,
            tag: tag.into(),
            attrs: vec![],
            text: String::new(),
            events: vec![],
        }
    }
    #[test]
    fn bindings_cannot_be_reassigned_or_restored_after_revocation() {
        let mut parent = node(0, -1, "stack");
        let mut child = node(1, 0, "button");
        child.events.push(("click".into(), 5));
        let tree = Tree::default()
            .stage(&[parent.clone(), child.clone()])
            .unwrap();
        let removed = tree.stage(&[parent.clone()]).unwrap();
        assert!(removed.stage(&[parent.clone(), child.clone()]).is_err());
        parent.events = child.events.clone();
        assert!(tree.stage(&[parent]).is_err());
        child.events[0].0 = "focus".into();
        assert!(tree.stage(&[node(0, -1, "stack"), child]).is_err());
    }

    #[test]
    fn reorder_changes_order_and_routes_only_current_bindings() {
        let list = node(0, -1, "list");
        let mut a = node(1, 0, "input");
        a.events.push(("input".into(), 11));
        let b = node(2, 0, "input");
        let tree = Tree::default()
            .stage(&[list.clone(), a.clone(), b.clone()])
            .unwrap();
        a.events[0].1 = 22;
        let next = tree.stage(&[list, b, a]).unwrap();
        assert_eq!(next.children[&0], [2, 1]);
        assert_eq!(
            input(&next.nodes[&1], "input", "я".into()).unwrap().binding,
            22
        );
        assert!(input(&next.nodes[&2], "input", "α".into()).is_none());
    }
    #[test]
    fn invalid_frame_cannot_partially_replace_a_control() {
        let mut button = node(1, -1, "button");
        button.events.push(("click".into(), 7));
        let mut caption = node(2, 1, "text");
        caption.text = "Send".into();
        let tree = Tree::default()
            .stage(&[button.clone(), caption.clone()])
            .unwrap();
        assert_eq!(tree.label(1), "Send");
        for bad in [
            node(1, 1, "text"),
            node(3, 2, "text"),
            node(9, -1, "button"),
            node(4, 1, "html:div"),
            node(2, 1, "input"),
        ] {
            assert!(tree.stage(&[button.clone(), caption.clone(), bad]).is_err());
        }
        assert_eq!(tree.children[&1], [2]);
        button.attrs.push(("disabled".into(), "true".into()));
        assert!(input(&button, "click", String::new()).is_none());
        assert_eq!(
            input(&tree.nodes[&1], "click", String::new())
                .unwrap()
                .binding,
            7
        );
    }
}
