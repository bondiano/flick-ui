//! The package VM component's memory host. A run owns one instance and one
//! window at a time. Nothing in the tables points at VM heap storage.
#![forbid(unsafe_code)]

#[cfg(target_arch = "wasm32")]
mod guest;
#[cfg(any(test, target_arch = "wasm32"))]
mod host;
