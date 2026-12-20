//! Draws Surfers Build's icon: the Surfers cat in #8FA8FF on a #161E31 tile (design/tokens.json "build.icon"),
//! from the same geometry as app/src/shared/logo.ts. Writes <dir>/icon_<n>.png (and @2x) for iconutil, plus
//! <dir>/icon-1024.png. make build-app runs it:  cargo run --example make-icon -- <dir>
#[path = "../src/assets.rs"]
#[allow(dead_code)]
mod assets;

use resvg::{tiny_skia, usvg};

fn main() {
    let dir = std::env::args().nth(1).expect("usage: make-icon <dir>");
    std::fs::create_dir_all(&dir).unwrap();
    let tokens: serde_json::Value = serde_json::from_str(include_str!("../../../../design/tokens.json")).unwrap();
    let tile = tokens["build"]["icon"]["tile"].as_str().unwrap();
    let cat = tokens["build"]["icon"]["cat"].as_str().unwrap();
    let svg = assets::icon_svg(tile, cat);
    let tree = usvg::Tree::from_str(&svg, &usvg::Options::default()).expect("icon svg");
    let render = |px: u32, name: &str| {
        let mut pixmap = tiny_skia::Pixmap::new(px, px).unwrap();
        let s = px as f32 / 1024.;
        resvg::render(&tree, tiny_skia::Transform::from_scale(s, s), &mut pixmap.as_mut());
        pixmap.save_png(format!("{dir}/{name}")).unwrap();
    };
    for n in [16u32, 32, 128, 256, 512] {
        render(n, &format!("icon_{n}x{n}.png"));
        render(n * 2, &format!("icon_{n}x{n}@2x.png"));
    }
    render(1024, "icon-1024.png");
    println!("{dir}");
}
