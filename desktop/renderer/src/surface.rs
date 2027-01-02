//! A versioned, bounded scene per keyed zgui element. No GPU handle enters Flick.
use crate::{attr, input};
use flick_desktop_runner::{Input, Node};
use std::cell::RefCell;
use std::rc::Rc;
use zgui::prelude::*;
use zgui::reactive::RenderEffect;
use zgui::surface::{SurfaceInvalidator, SurfaceRenderCx, wgpu};

const LIMIT: usize = 1024;
const NAME: &str = "data-gpu-scene";

#[derive(Debug, PartialEq, Eq)]
pub enum SceneError {
    Element,
    Version,
    Pass,
    Bounds,
    Malformed,
}

#[derive(Debug, PartialEq)]
struct Scene {
    clear: [f32; 3],
    pass: &'static str,
    vertices: Vec<u8>,
}

fn color(field: &str) -> Result<[f32; 3], SceneError> {
    let n: u32 = field.parse().map_err(|_| SceneError::Malformed)?;
    if n > 0xffffff {
        return Err(SceneError::Bounds);
    }
    Ok([16, 8, 0].map(|shift| ((n >> shift) & 255u32) as f32 / 255.))
}

impl Scene {
    // v1 pass background [x0 y0 x1 y1 x2 y2 rgb]... in local thousandths.
    fn parse(source: &str) -> Result<Self, SceneError> {
        if source.len() > 40 * LIMIT {
            return Err(SceneError::Bounds);
        }
        let mut words = source.split_whitespace();
        if words.next() != Some("v1") {
            return Err(SceneError::Version);
        }
        let pass = match words.next() {
            Some("flat") => "flat_color",
            Some("invert") => "invert",
            _ => return Err(SceneError::Pass),
        };
        let clear = color(words.next().ok_or(SceneError::Malformed)?)?;
        let mut vertices = Vec::new();
        while let Some(x) = words.next() {
            if vertices.len() >= LIMIT * 60 {
                return Err(SceneError::Bounds);
            }
            let mut coords = [0f32; 6];
            for (i, coord) in coords.iter_mut().enumerate() {
                let field = if i == 0 {
                    x
                } else {
                    words.next().ok_or(SceneError::Malformed)?
                };
                let n: u16 = field.parse().map_err(|_| SceneError::Malformed)?;
                if n > 1000 {
                    return Err(SceneError::Bounds);
                }
                *coord = f32::from(n);
            }
            let rgb = color(words.next().ok_or(SceneError::Malformed)?)?;
            for point in coords.chunks_exact(2) {
                for value in point.iter().chain(&rgb) {
                    vertices.extend_from_slice(&value.to_le_bytes());
                }
            }
        }
        Ok(Self {
            clear,
            pass,
            vertices,
        })
    }
}

/// Validate before acknowledging the VM batch. No GPU work during staging.
pub fn validate(node: &Node) -> Result<(), SceneError> {
    let Some(source) = attr(node, NAME) else {
        return Ok(());
    };
    if node.tag != "stack"
        || node.attrs.iter().filter(|(k, _)| k == NAME).count() != 1
        || node.events.len() > 1
        || node.events.iter().any(|(key, _)| key != "input")
    {
        return Err(SceneError::Element);
    }
    Scene::parse(source).map(drop)
}

struct Resources {
    pipeline: wgpu::RenderPipeline,
    buffer: wgpu::Buffer,
}

impl Resources {
    fn new(device: &wgpu::Device, pass: &'static str) -> Self {
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Ui.Gpu"),
            source: wgpu::ShaderSource::Wgsl(include_str!("surface.wgsl").into()),
        });
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some(pass),
            layout: None,
            vertex: wgpu::VertexState {
                module: &module,
                entry_point: Some("vertex"),
                compilation_options: Default::default(),
                buffers: &[Some(wgpu::VertexBufferLayout {
                    array_stride: 20,
                    step_mode: wgpu::VertexStepMode::Vertex,
                    attributes: &wgpu::vertex_attr_array![0 => Float32x2, 1 => Float32x3],
                })],
            },
            fragment: Some(wgpu::FragmentState {
                module: &module,
                entry_point: Some(pass),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::TextureFormat::Rgba8Unorm.into())],
            }),
            primitive: Default::default(),
            multisample: Default::default(),
            depth_stencil: None,
            multiview_mask: None,
            cache: None,
        });
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Ui.Gpu triangles"),
            size: (LIMIT * 60) as u64,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        Self { pipeline, buffer }
    }
}

/// Only the explicit window smoke scenario records submissions. The live
/// renderer has no reactive counter or frame timer.
#[derive(Default, Clone, Copy)]
pub(crate) struct Submissions {
    pub count: usize,
    pub cleared: bool,
    pub panel: Option<NodeRef>,
}

struct Painter {
    probe: Option<StoredValue<Submissions>>,
    scene: Rc<RefCell<Scene>>,
    resources: Option<Resources>,
}

impl Painter {
    fn draw(&mut self, device: &wgpu::Device, queue: &wgpu::Queue, view: &wgpu::TextureView) {
        let scene = self.scene.borrow();
        let mut encoder = device.create_command_encoder(&Default::default());
        let [r, g, b] = scene.clear.map(f64::from);
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("Ui.Gpu.surface"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color { r, g, b, a: 1. }),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
            multiview_mask: None,
        });
        if !scene.vertices.is_empty() {
            // Device IDs are scoped to a wgpu Instance. Two new instances
            // can both report device 0, even when their buffers are unrelated.
            // zgui calls us only for invalidated frames and gives us no device
            // epoch, so build the batch on the device that owns this target.
            let r = self.resources.insert(Resources::new(device, scene.pass));
            queue.write_buffer(&r.buffer, 0, &scene.vertices);
            pass.set_pipeline(&r.pipeline);
            pass.set_vertex_buffer(0, r.buffer.slice(..));
            pass.draw(0..(scene.vertices.len() / 20) as u32, 0..1);
        } else {
            self.resources = None;
        }
        drop(pass);
        queue.submit([encoder.finish()]);
    }
}

impl SurfaceRenderer for Painter {
    fn render(&mut self, cx: &mut SurfaceRenderCx<'_>) {
        self.draw(cx.device, cx.queue, cx.view);
        if let Some(probe) = self.probe {
            probe.update_value(|frames| {
                frames.count += 1;
                frames.cleared = self.scene.borrow().vertices.is_empty();
            });
        }
    }
}

// Events arrive in CSS pixels. Bounds already include layout and scrolling.
fn local(pos: [f32; 2], origin: [f32; 2], size: [f32; 2], scale: f32) -> Option<String> {
    let mut point = [0; 2];
    for i in 0..2 {
        let offset = pos[i] * scale - origin[i];
        if !(0.0..size[i]).contains(&offset) {
            return None;
        }
        point[i] = (offset * 1000. / size[i]).round() as u16;
    }
    Some(format!("{} {}", point[0], point[1]))
}

// Native dispatch does not populate EventCx::bounds. The bound surface
// tracks its painted window origin, including ancestor scroll offsets.
pub(crate) fn pointer(panel: NodeRef, node: &Node, pos: [f32; 2]) -> Option<Input> {
    let rect = panel.window_bounds()?;
    let origin = [rect.origin.x.0, rect.origin.y.0];
    let size = [rect.size.width.0, rect.size.height.0];
    input(node, "input", local(pos, origin, size, panel.scale())?)
}

pub(crate) fn view(
    node: RwSignal<Node>,
    probe: Option<StoredValue<Submissions>>,
    send: impl Fn(Input) + 'static,
) -> AnyView {
    let decode = |row: &Node| {
        Scene::parse(attr(row, NAME).unwrap_or_default()).expect("validated GPU scene")
    };
    let scene = Rc::new(RefCell::new(decode(&node.get_untracked())));
    let painter = Painter {
        probe,
        scene: scene.clone(),
        resources: None,
    };
    let invalidator = SurfaceInvalidator::new();
    let wake = invalidator.clone();
    let effect = RenderEffect::new(move |_: Option<()>| {
        let next = decode(&node.get());
        if *scene.borrow() != next {
            scene.replace(next);
            wake.invalidate();
        }
    });
    on_cleanup_local(move || drop(effect));
    let panel = NodeRef::new();
    if let Some(probe) = probe {
        probe.update_value(|frames| frames.panel = Some(panel));
    }
    AnyView::new(
        zgui::elements::surface()
            .class("gpu-surface")
            .node_ref(panel)
            .renderer_with_invalidator(painter, &invalidator)
            .on(events::POINTER_DOWN, move |event| {
                if !event.primary || event.button != Some(PointerButton::Primary) {
                    return;
                }
                let pos = [event.position.x.0, event.position.y.0];
                if let Some(message) = pointer(panel, &node.get_untracked(), pos) {
                    send(message);
                }
            }),
    )
}

#[cfg(test)]
mod tests;
