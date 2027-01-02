struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) color: vec3f,
}

@vertex
fn vertex(@location(0) point: vec2f, @location(1) color: vec3f) -> Vertex {
  return Vertex(vec4f(point.x * 0.002 - 1., 1. - point.y * 0.002, 0., 1.), color);
}

@fragment
fn flat_color(input: Vertex) -> @location(0) vec4f {
  return vec4f(input.color, 1.);
}

@fragment
fn invert(input: Vertex) -> @location(0) vec4f {
  return vec4f(vec3f(1.) - input.color, 1.);
}
