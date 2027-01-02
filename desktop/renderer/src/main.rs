#![forbid(unsafe_code)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let image = args.next().ok_or("usage: flick-zgui FILE.fvm MODULE")?;
    let module = args.next().ok_or("missing entry point")?;
    match args.next().as_deref() {
        Some("--smoke") => flick_zgui::smoke(image, module)?,
        Some(_) => return Err("expected --smoke".into()),
        None => flick_zgui::open(image, module)?,
    }
    Ok(())
}
