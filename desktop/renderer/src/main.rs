#![forbid(unsafe_code)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let image = args
        .next()
        .ok_or("usage: flick-zgui FILE.fvm MODULE | --document-v1 OWNER TITLE")?;
    if image == "--document-v1" {
        let owner = args
            .next()
            .ok_or("missing document handle")?
            .parse::<i32>()?;
        let title = args.next().ok_or("missing document title")?;
        if owner <= 0 || args.next().is_some() {
            return Err("expected --document-v1 OWNER TITLE".into());
        }
        return flick_zgui::document(owner, title);
    }
    let module = args.next().ok_or("missing entry point")?;
    match args.next().as_deref() {
        Some("--smoke") => flick_zgui::smoke(image, module)?,
        Some(_) => return Err("expected --smoke".into()),
        None => flick_zgui::open(image, module)?,
    }
    Ok(())
}
