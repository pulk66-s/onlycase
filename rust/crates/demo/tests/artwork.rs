//! # Feature: demo cards look like trading cards
//!
//! Each demo photo is a picture (or a colored gradient when offline) cropped to the card, with a caption laid over it:
//! dark shades, the card number in a corner, the rarity badge, the title and the collection name. Covers have no badge.
//!
//! ## What is tested
//! `render_artwork` (src/demo_creators.rs).
//!
//! ## How
//! Renders cards from a generated PNG, from nothing, and from bytes that are not an image, then decodes the JPEG.

mod common;

use demo::demo_creators::{render_artwork, Artwork, Badge};

fn card(picture: Option<Vec<u8>>, w: u32, h: u32) -> Artwork<'static> {
    Artwork { picture, w, h, title: "Chaise bancale", subtitle: "Chaises de caractère", badge: Some(Badge { label: "Trône", color: "#f5b301" }), corner: Some("#05".into()) }
}

/// A picture of another shape is cropped to the card (900×1200 here) and encoded as a JPEG.
#[test]
fn a_picture_becomes_a_jpeg_card_of_the_requested_size() {
    let out = render_artwork(&card(Some(common::png(400, 200)), 900, 1200)).unwrap();
    assert_eq!(image::guess_format(&out).unwrap(), image::ImageFormat::Jpeg);
    let img = image::load_from_memory(&out).unwrap();
    assert_eq!((img.width(), img.height()), (900, 1200));
}

/// Without a picture the card is drawn on the gradient (not black), at the requested size (a 1200×1200 cover here).
#[test]
fn without_a_picture_the_card_uses_the_gradient() {
    let out = render_artwork(&Artwork { badge: None, corner: None, ..card(None, 1200, 1200) }).unwrap();
    let img = image::load_from_memory(&out).unwrap().to_rgb8();
    assert_eq!(img.dimensions(), (1200, 1200));
    let px = img.get_pixel(100, 100);
    assert!(px[0] as u32 + px[1] as u32 + px[2] as u32 > 60, "{px:?}");
}

/// Bytes that are not an image are an error (sharp throws on them).
#[test]
fn bytes_that_are_not_an_image_are_an_error() {
    assert!(render_artwork(&card(Some(b"not an image".to_vec()), 900, 1200)).is_err());
}
