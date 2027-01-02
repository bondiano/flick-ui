use super::*;
use std::future::Future;
use std::sync::Arc;
use std::task::{Context, Poll, Wake, Waker};
use std::thread;

const RED: &str = "v1 flat 255 500 0 0 1000 1000 1000 16711680";

#[test]
fn validation_is_bounded_and_never_treats_data_as_shader_source() {
    assert_eq!(Scene::parse(RED).unwrap().vertices.len(), 60);
    assert_eq!(Scene::parse("v1 @fragment 0"), Err(SceneError::Pass));
    assert_eq!(Scene::parse("v1 flat 0 1"), Err(SceneError::Malformed));
    assert_eq!(Scene::parse("v1 flat 0 1001"), Err(SceneError::Bounds));
    let many = format!("v1 flat 0{}", " 0 0 1 1 2 2 3".repeat(1025));
    assert_eq!(Scene::parse(&many), Err(SceneError::Bounds));
}

#[test]
fn scroll_scale_resize_and_hit_boundaries_use_the_last_painted_box() {
    assert_eq!(
        local([30., 20.], [10., 10.], [40., 40.], 1.).as_deref(),
        Some("500 250")
    );
    assert_eq!(
        local([30., 20.], [20., 20.], [80., 80.], 2.).as_deref(),
        Some("500 250")
    );
    assert_eq!(local([30., 20.], [20., -40.], [160., 80.], 2.), None);
    assert_eq!(
        local([30., 20.], [20., -20.], [160., 80.], 2.).as_deref(),
        Some("250 750")
    );
    assert_eq!(local([0., 0.], [0., 0.], [0., 0.], 1.), None);
}

// Native wgpu adapter requests complete on a driver thread. Keep this helper
// test-local so the renderer needs no second executor.
fn wait<T>(future: impl Future<Output = T>) -> T {
    struct Notify(thread::Thread);
    impl Wake for Notify {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
    }
    let waker = Waker::from(Arc::new(Notify(thread::current())));
    let mut cx = Context::from_waker(&waker);
    let mut future = std::pin::pin!(future);
    loop {
        match future.as_mut().poll(&mut cx) {
            Poll::Ready(value) => return value,
            Poll::Pending => thread::park(),
        }
    }
}

fn pixel(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    texture: &wgpu::Texture,
    x: u32,
    y: u32,
) -> [u8; 4] {
    let dst = device.create_buffer(&wgpu::BufferDescriptor {
        label: None,
        size: 4,
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    let mut source = texture.as_image_copy();
    source.origin = wgpu::Origin3d { x, y, z: 0 };
    encoder.copy_texture_to_buffer(
        source,
        wgpu::TexelCopyBufferInfo {
            buffer: &dst,
            layout: Default::default(),
        },
        wgpu::Extent3d {
            width: 1,
            height: 1,
            depth_or_array_layers: 1,
        },
    );
    queue.submit([encoder.finish()]);
    dst.slice(..)
        .map_async(wgpu::MapMode::Read, |status| status.unwrap());
    device.poll(wgpu::PollType::wait_indefinitely()).unwrap();
    let bytes = dst.slice(..).get_mapped_range().unwrap();
    bytes[..].try_into().unwrap()
}

#[test]
#[ignore = "requires a native wgpu adapter; run explicitly on a graphics host"]
fn pixels_and_device_replacement() {
    let scene = Rc::new(RefCell::new(Scene::parse(RED).unwrap()));
    let mut renderer = Painter {
        probe: None,
        scene: scene.clone(),
        resources: None,
    };
    // Two distinct devices exercise restoration without retaining a pipeline
    // or a vertex buffer belonging to the previous device.
    for width in [64, 128] {
        let adapter = wait(wgpu::Instance::default().request_adapter(&Default::default())).unwrap();
        eprintln!("GPU adapter: {:?}", adapter.get_info());
        let (device, queue) = wait(adapter.request_device(&Default::default())).unwrap();
        let texture = device.create_texture(&wgpu::TextureDescriptor {
            label: None,
            size: wgpu::Extent3d {
                width,
                height: 64,
                depth_or_array_layers: 1,
            },
            format: wgpu::TextureFormat::Rgba8Unorm,
            dimension: wgpu::TextureDimension::D2,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            mip_level_count: 1,
            sample_count: 1,
            view_formats: &[],
        });
        let view = texture.create_view(&Default::default());
        renderer.draw(&device, &queue, &view);
        assert_eq!(
            pixel(&device, &queue, &texture, width / 2, 32),
            [255, 0, 0, 255]
        );
        assert_eq!(pixel(&device, &queue, &texture, 0, 0), [0, 0, 255, 255]);
        if width == 128 {
            scene.replace(Scene::parse(&RED.replace("flat", "invert")).unwrap());
            renderer.draw(&device, &queue, &view);
            assert_eq!(
                pixel(&device, &queue, &texture, width / 2, 32),
                [0, 255, 255, 255]
            );
            scene.replace(Scene::parse("v1 flat 255").unwrap());
            renderer.draw(&device, &queue, &view);
            assert_eq!(
                pixel(&device, &queue, &texture, width / 2, 32),
                [0, 0, 255, 255]
            );
            assert!(renderer.resources.is_none());
        }
    }
}

#[test]
fn staging_refuses_ambiguous_or_malformed_surface_nodes() {
    let mut node = Node {
        id: 1,
        parent: 0,
        tag: "stack".into(),
        text: String::new(),
        attrs: vec![(NAME.into(), RED.into())],
        events: vec![("input".into(), 5)],
    };
    assert_eq!(validate(&node), Ok(()));
    node.events[0].0 = "click".into();
    assert_eq!(validate(&node), Err(SceneError::Element));
    node.events.clear();
    node.attrs.push((NAME.into(), RED.into()));
    assert_eq!(validate(&node), Err(SceneError::Element));
    node.attrs.pop();
    node.attrs[0].1 = "v2 flat 0".into();
    assert_eq!(validate(&node), Err(SceneError::Version));
}
