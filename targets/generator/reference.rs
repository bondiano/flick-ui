//! Test-only independent renderer for the portable v1 operation stream.
use std::{collections::HashSet, env, process::ExitCode};

fn label(text: &str) -> bool {
    !text.is_empty() && !text.contains(['"', '$', '\\']) && !text.chars().any(char::is_control)
}

fn render(args: &[&str]) -> Option<String> {
    let [platform, "ui-v1", "count", prefix, "if-detail", ops @ ..] = args else {
        return None;
    };
    if !label(prefix) {
        return None;
    }
    let apple = match *platform {
        "apple" => true,
        "android" => false,
        _ => return None,
    };
    let mut source = if apple {
        r#"import SwiftUI

struct GeneratedView: View {
    @ObservedObject var store: FlickStore

    var body: some View {
        VStack(spacing: 16) {
            Text("PREFIX\(store.snapshot.count)").accessibilityIdentifier("count")
            if store.snapshot.detail {
"#
        .replace("PREFIX", prefix)
    } else {
        r#"package dev.flick.ui

import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable

@Composable
fun GeneratedScreen(snapshot: Snapshot, send: (Message) -> Unit) {
    NativePage {
        item { Label("PREFIX${snapshot.count}") }
        if (snapshot.detail) {
"#
        .replace("PREFIX", prefix)
    };
    let mut ops = ops;
    let mut detail = true;
    let mut rows = false;
    let mut keys = HashSet::from(["count", "status"]);
    loop {
        let line = match ops {
            ["status", tail @ ..] if detail => {
                ops = tail;
                if apple {
                    r#"                Text(store.snapshot.status).accessibilityIdentifier("status")"#
                } else {
                    "            item { Label(snapshot.status) }"
                }
            }
            ["button", msg, key, title, tail @ ..] => {
                if !matches!(
                    *msg,
                    "Increment" | "Reorder" | "Open" | "Back" | "Load" | "Cancel"
                ) || !label(title)
                    || !key.starts_with(|c: char| c.is_ascii_lowercase())
                    || !key
                        .bytes()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
                    || key.starts_with("item-")
                    || !keys.insert(*key)
                {
                    return None;
                }
                ops = tail;
                if apple {
                    let action = msg.to_ascii_lowercase();
                    source.push_str(&format!("                Button(\"{title}\") {{ store.send(.{action}) }}.accessibilityIdentifier(\"{key}\")\n"));
                } else {
                    source.push_str(&format!(
                        "            item {{ Action(\"{title}\") {{ send(Message.{msg}) }} }}\n"
                    ));
                }
                continue;
            }
            ["else", tail @ ..] if detail => {
                detail = false;
                ops = tail;
                if apple {
                    "            } else {"
                } else {
                    "        } else {"
                }
            }
            ["edit-rows", tail @ ..] if !detail && !rows => {
                rows = true;
                ops = tail;
                if apple {
                    r#"                List(store.snapshot.items) { item in
                    TextField("Item \(item.id)", text: store.binding(for: item.id))
                        .accessibilityLabel("Item \(item.id)")
                        .accessibilityIdentifier("item-\(item.id)")
                }"#
                } else {
                    r#"            items(snapshot.items, key = { it.id }) { row ->
                Editor("Item ${row.id}", row.title) { send(Message.Edit(row.id, it)) }
            }"#
                }
            }
            ["end"] if !detail && rows => {
                source.push_str(if apple {
                    "            }\n        }\n        .padding()\n    }\n}\n"
                } else {
                    "        }\n    }\n}\n"
                });
                return Some(source);
            }
            _ => return None,
        };
        source.push_str(line);
        source.push('\n');
    }
}

fn main() -> ExitCode {
    let args: Vec<_> = env::args().skip(1).collect();
    let tokens: Vec<_> = args.iter().map(String::as_str).collect();
    if let Some(source) = render(&tokens) {
        print!("{source}");
        ExitCode::SUCCESS
    } else {
        eprintln!("Invalid native UI operations");
        ExitCode::FAILURE
    }
}
