"""
Extract, clean, standardize, and composite all authentic Stocklab card assets
from C:\\Users\\ADVAN\\Downloads\\1000130088 (1).pdf into assets/.

Generates 3 QA contact sheets in the brain scratch directory for visual inspection.
"""

import io
import os
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw
from pypdf import PdfReader

PDF_CANDIDATES = [
    r"C:\Users\ADVAN\Downloads\1000130088 (1).pdf",
    r"C:\Users\ADVAN\.gemini\antigravity\brain\71bfd565-0a18-48d5-bb91-133d60750a66\.user_uploaded\media_1796544434194_a8345bba.pdf",
]

BASE_DIR = Path(r"C:\Users\ADVAN\.gemini\antigravity\scratch\stocklab-simulator")
ASSETS_DIR = BASE_DIR / "assets"
QA_DIR = Path(r"C:\Users\ADVAN\.gemini\antigravity\brain\71bfd565-0a18-48d5-bb91-133d60750a66\scratch")


def get_pdf_reader():
    for p in PDF_CANDIDATES:
        if os.path.exists(p):
            return PdfReader(p)
    raise FileNotFoundError("Could not find 1000130088 (1).pdf")


def get_page_image(reader, page_num_1based, rotate_ccw=0):
    page = reader.pages[page_num_1based - 1]
    img_bytes = list(page.images)[0].data
    img = Image.open(io.BytesIO(img_bytes)).convert("RGB")
    if rotate_ccw:
        img = img.rotate(rotate_ccw, expand=True)
    return img


def round_corners(img, radius=16, target_size=None):
    im = img.convert("RGBA")
    if target_size:
        im = im.resize(target_size, Image.Resampling.LANCZOS)
    w, h = im.size
    mask = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle([(0, 0), (w - 1, h - 1)], radius=radius, fill=255)
    im.putalpha(mask)
    return im


def auto_white_balance_card(img):
    """Subtly brighten the white border/background of photographed cards for crisp digital presentation."""
    arr = np.array(img).astype(np.float32)
    gray = arr.mean(axis=2)
    sat = arr.max(axis=2) - arr.min(axis=2)
    white_mask = (gray > 165) & (sat < 22)
    if white_mask.sum() > 200:
        ref = np.percentile(arr[white_mask], 88, axis=0)
        ref = np.clip(ref, 175, 250)
        scale = np.clip(246.0 / ref, 0.98, 1.32)
        arr = np.clip(arr * scale, 0, 255)
    return Image.fromarray(arr.astype(np.uint8))


def extract_page1_action_cards(reader):
    """Page 1 (1240x459): 5 Saham Tambang Action Cards."""
    img = get_page_image(reader, 1)
    specs = [
        ("trading_fee", (16, 62, 260, 428)),
        ("quickbuy", (257, 63, 498, 428)),
        ("akuisisi", (496, 62, 736, 426)),
        ("rumor", (731, 63, 971, 427)),
        ("info_bursa", (970, 64, 1209, 429)),
    ]
    out = {}
    for action_id, box in specs:
        crop = auto_white_balance_card(img.crop(box))
        out[action_id] = crop
        save_path = ASSETS_DIR / "cards" / f"action_tambang_{action_id}.png"
        round_corners(crop, radius=16, target_size=(320, 448)).save(save_path)
    return out


def extract_page13_action_cards(reader):
    """Page 13 (1240x930): 5 distinct Sector Action Cards."""
    img = get_page_image(reader, 13)
    specs = [
        ("konsumer", "akuisisi", (26, 336, 254, 696)),
        ("agrikultur", "info_bursa", (242, 336, 476, 698)),
        ("tambang", "trading_fee", (476, 338, 709, 698)),
        ("reksadana", "akuisisi", (734, 340, 970, 702)),
        ("keuangan", "info_bursa", (978, 341, 1216, 704)),
    ]
    out = {}
    for sector_id, action_id, box in specs:
        crop = auto_white_balance_card(img.crop(box))
        out[sector_id] = crop
        if sector_id != "tambang":
            save_path = ASSETS_DIR / "cards" / f"action_{sector_id}_{action_id}.png"
            round_corners(crop, radius=16, target_size=(320, 448)).save(save_path)
    return out


def extract_action_icon_cutout(p1_card_resized):
    """Extract the central dark+white action icon from a 320x448 Page 1 card."""
    arr = np.array(p1_card_resized.convert("RGB"))
    zone = arr[115:270, 55:265].astype(np.int16)
    red_diff = zone[:, :, 0] - zone[:, :, 1]
    is_icon = red_diff < 26
    ys, xs = np.where(is_icon)
    if len(xs) == 0:
        return None
    x0, x1 = max(0, xs.min() - 2), min(zone.shape[1], xs.max() + 3)
    y0, y1 = max(0, ys.min() - 2), min(zone.shape[0], ys.max() + 3)

    sub = zone[y0:y1, x0:x1]
    sub_red = red_diff[y0:y1, x0:x1]
    rgba = np.zeros((y1 - y0, x1 - x0, 4), dtype=np.uint8)
    rgba[:, :, :3] = np.clip(sub, 0, 255).astype(np.uint8)
    alpha = np.clip((32 - sub_red) / 14.0 * 255.0, 0, 255).astype(np.uint8)
    gray = sub.mean(axis=2)
    white_edge = (gray > 140) & (alpha > 30)
    for c in range(3):
        rgba[:, :, c] = np.where(white_edge, np.clip(gray + 18, 0, 255).astype(np.uint8), rgba[:, :, c])
    rgba[:, :, 3] = alpha
    return Image.fromarray(rgba, mode="RGBA")


def extract_footer_wave_cutout(p1_card_resized):
    """
    Extract ONLY the curved white rule panel (and white outer edges) from Page 1's bottom,
    making the red crescent area at the top of the footer transparent so it overlays cleanly
    onto any sector color with zero red halo.
    """
    arr = np.array(p1_card_resized.convert("RGB")).astype(np.int16)
    H_f = 448 - 266
    sub = arr[266:448, :].copy()
    red_diff = sub[:, :, 0] - sub[:, :, 1]
    rgba = np.zeros((H_f, 320, 4), dtype=np.uint8)
    rgba[:, :, :3] = np.clip(sub, 0, 255).astype(np.uint8)
    alpha = np.full((H_f, 320), 255, dtype=np.uint8)
    for y in range(min(54, H_f)):
        for x in range(18, 302):
            if red_diff[y, x] > 18:
                a = int(np.clip((30 - red_diff[y, x]) / 12.0 * 255.0, 0, 255))
                alpha[y, x] = a
    rgba[:, :, 3] = alpha
    return Image.fromarray(rgba, mode="RGBA")


def clean_sector_middle_band(sec_base):
    """
    Preserve the real photographed card texture/border of the Page 13 card while cleanly
    removing the existing central icon AND old action title inside (x=36..284, y=120..308)
    by interpolating per-row color from the clean outer sector strips of the same card.
    """
    arr = np.array(sec_base.convert("RGB")).astype(np.float32)
    # Sample clean left & right sector color above y=268; below y=268 reuse the clean sector color from y=250
    for y in range(120, 310):
        ref_y = min(y, 248)
        left_rgb = np.median(arr[ref_y, 24:46], axis=0)
        right_rgb = np.median(arr[ref_y, 274:296], axis=0)
        x_lo = 58 if y < 260 else 28
        x_hi = 262 if y < 260 else 292
        for x in range(x_lo, x_hi):
            t = (x - x_lo) / float(x_hi - x_lo)
            interp_rgb = left_rgb * (1.0 - t) + right_rgb * t
            edge_dist = min(x - x_lo, x_hi - 1 - x, y - 120, 309 - y)
            blend = min(1.0, edge_dist / 10.0)
            arr[y, x] = arr[y, x] * (1.0 - blend) + interp_rgb * blend
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))


def composite_remaining_action_cards(p1_cards, p13_cards):
    """Build all 5x5 = 25 Stocklab Action Cards using ONLY real photographed card bases."""
    W, H = 320, 448
    sectors = ["konsumer", "keuangan", "agrikultur", "tambang", "reksadana"]
    actions = ["trading_fee", "quickbuy", "akuisisi", "rumor", "info_bursa"]
    already_direct = {
        ("tambang", "trading_fee"),
        ("tambang", "quickbuy"),
        ("tambang", "akuisisi"),
        ("tambang", "rumor"),
        ("tambang", "info_bursa"),
        ("konsumer", "akuisisi"),
        ("agrikultur", "info_bursa"),
        ("reksadana", "akuisisi"),
        ("keuangan", "info_bursa"),
    }

    p1_norm = {k: v.resize((W, H), Image.Resampling.LANCZOS) for k, v in p1_cards.items()}
    p13_norm = {k: v.resize((W, H), Image.Resampling.LANCZOS) for k, v in p13_cards.items()}

    action_icons = {a: extract_action_icon_cutout(p1_norm[a]) for a in actions}
    action_footers = {a: extract_footer_wave_cutout(p1_norm[a]) for a in actions}

    for sec in sectors:
        cleaned_base = clean_sector_middle_band(p13_norm[sec]).convert("RGBA")

        for act in actions:
            if (sec, act) in already_direct:
                continue

            canvas = cleaned_base.copy()
            canvas.paste(action_footers[act], (0, 266), action_footers[act])

            icon_img = action_icons[act]
            if icon_img is not None:
                iw, ih = icon_img.size
                max_h = 128
                if ih > max_h:
                    scale = max_h / ih
                    icon_img = icon_img.resize((int(iw * scale), int(ih * scale)), Image.Resampling.LANCZOS)
                    iw, ih = icon_img.size
                ix = (W - iw) // 2
                iy = 118 + (154 - ih) // 2
                canvas.paste(icon_img, (ix, iy), icon_img)

            save_path = ASSETS_DIR / "cards" / f"action_{sec}_{act}.png"
            round_corners(canvas, radius=16).save(save_path)


def extract_boards(reader):
    """Page 5 (1240x930): 5 Sector Boards."""
    img = get_page_image(reader, 5)
    specs = [
        ("konsumer", (72, 492, 290, 656), (360, 250)),
        ("keuangan", (298, 492, 524, 654), (360, 250)),
        ("reksadana", (534, 464, 686, 686), (250, 360)),
        ("agrikultur", (698, 496, 916, 656), (360, 250)),
        ("tambang", (926, 498, 1142, 658), (360, 250)),
    ]
    for bid, box, size in specs:
        crop = auto_white_balance_card(img.crop(box))
        round_corners(crop, radius=12, target_size=size).save(ASSETS_DIR / "boards" / f"board_{bid}.png")


def extract_orders(reader):
    """Page 2 (1240x930): 5 Turn Order Cards (1..5)."""
    img = get_page_image(reader, 2)
    specs = [
        (1, (8, 152, 424, 434)),
        (2, (428, 152, 845, 434)),
        (3, (848, 148, 1236, 434)),
        (4, (4, 460, 418, 742)),
        (5, (422, 460, 846, 746)),
    ]
    for rank, box in specs:
        crop = auto_white_balance_card(img.crop(box))
        round_corners(crop, radius=14, target_size=(340, 230)).save(ASSETS_DIR / "orders" / f"order_{rank}.png")


def extract_tokens(reader):
    """Page 3 (1240x1653 -> rotated 90 CCW -> 1653x1240): 5 Circular Tokens rotated upright."""
    img = get_page_image(reader, 3, rotate_ccw=90)
    specs = [
        ("token_split_x2", (286, 588, 482, 784), 0),
        ("token_coin_1", (534, 586, 728, 780), -16),
        ("token_coin_50", (778, 560, 972, 754), 54),
        ("token_coin_10", (1024, 540, 1216, 732), 144),
        ("token_coin_5", (1258, 534, 1450, 726), -30),
    ]
    for tid, box, rot in specs:
        crop = img.crop(box).resize((180, 180), Image.Resampling.LANCZOS)
        if rot:
            crop = crop.rotate(rot, resample=Image.Resampling.BICUBIC, expand=False)
        rgba = crop.convert("RGBA")
        mask = Image.new("L", (180, 180), 0)
        draw = ImageDraw.Draw(mask)
        draw.ellipse((8, 8, 171, 171), fill=255)
        rgba.putalpha(mask)
        rgba.save(ASSETS_DIR / "tokens" / f"{tid}.png")


def extract_economy_cards(reader):
    """Extract all 17 real Economy Cards from Pages 6, 7, and 10."""
    im6 = get_page_image(reader, 6)
    p6_specs = [
        ("econ_sideways", (298, 314, 656, 784)),
        ("econ_dividen", (664, 328, 1034, 786)),
    ]
    for eid, box in p6_specs:
        crop = auto_white_balance_card(im6.crop(box))
        round_corners(crop, radius=16, target_size=(320, 448)).save(ASSETS_DIR / "economy" / f"{eid}.png")

    im10 = get_page_image(reader, 10)
    p10_specs = [
        ("econ_crash", (52, 86, 240, 362)),
        ("econ_terjun", (248, 88, 438, 364)),
        ("econ_anjlok", (444, 92, 636, 368)),
        ("econ_boom", (652, 88, 844, 368)),
        ("econ_melaju", (844, 92, 1032, 370)),
        ("econ_naik", (1030, 92, 1216, 372)),
    ]
    for eid, box in p10_specs:
        crop = auto_white_balance_card(im10.crop(box))
        round_corners(crop, radius=16, target_size=(320, 448)).save(ASSETS_DIR / "economy" / f"{eid}.png")

    im7 = get_page_image(reader, 7, rotate_ccw=90)
    p7_specs = [
        ("econ_buyback", (446, 18, 666, 316)),
        ("econ_stimulus", (30, 294, 244, 622)),
        ("econ_tax_amnesty", (238, 294, 448, 624)),
        ("econ_merger", (446, 296, 664, 624)),
        ("econ_penerbitan", (656, 296, 868, 626)),
        ("econ_restrukturisasi", (864, 296, 1084, 628)),
        ("econ_resesi", (1076, 298, 1300, 628)),
        ("econ_pajak_jalan", (1290, 298, 1516, 632)),
        ("econ_extra_fee", (1516, 300, 1744, 634)),
    ]
    for eid, box in p7_specs:
        crop = auto_white_balance_card(im7.crop(box))
        round_corners(crop, radius=16, target_size=(320, 448)).save(ASSETS_DIR / "economy" / f"{eid}.png")


def extract_special_and_reference(reader):
    """Page 11 (Kartu Utang) & Page 12 (2 Reference Rule Cards + StockLab Brand Logo)."""
    im11 = get_page_image(reader, 11)
    utang = auto_white_balance_card(im11.crop((334, 554, 882, 1308)))
    round_corners(utang, radius=20, target_size=(320, 448)).save(ASSETS_DIR / "special" / "kartu_utang.png")

    im12 = get_page_image(reader, 12)
    ref_phases = auto_white_balance_card(im12.crop((246, 248, 624, 804)))
    ref_actions = auto_white_balance_card(im12.crop((632, 242, 1028, 796)))
    round_corners(ref_phases, radius=16, target_size=(380, 560)).save(ASSETS_DIR / "reference" / "ref_phases.png")
    round_corners(ref_actions, radius=16, target_size=(380, 560)).save(ASSETS_DIR / "reference" / "ref_actions.png")

    logo_crop = auto_white_balance_card(im12.crop((344, 260, 554, 326))).convert("RGBA")
    arr = np.array(logo_crop).astype(np.float32)
    gray = arr[:, :, :3].mean(axis=2)
    sat = arr[:, :, :3].max(axis=2) - arr[:, :, :3].min(axis=2)
    # Smooth transparent background for clean logo rendering on dark header
    neutral = sat < 24
    alpha = np.where(neutral, np.clip((215.0 - gray) / 45.0 * 255.0, 0, 255), 255)
    arr[:, :, 3] = alpha
    Image.fromarray(arr.astype(np.uint8), mode="RGBA").save(ASSETS_DIR / "brand" / "stocklab_logo.png")

    W, H = 320, 448
    back = Image.new("RGBA", (W, H), (15, 23, 42, 255))
    draw = ImageDraw.Draw(back)
    draw.rounded_rectangle([(0, 0), (W - 1, H - 1)], radius=16, fill=(244, 245, 247, 255))
    draw.rounded_rectangle([(12, 12), (W - 13, H - 13)], radius=12, fill=(14, 20, 36, 255))
    draw.rounded_rectangle([(20, 20), (W - 21, H - 21)], radius=8, outline=(129, 140, 248, 95), width=2)
    for offset in range(-H, W + H, 28):
        draw.line([(offset, 24), (offset + H, H - 24)], fill=(255, 255, 255, 14), width=1)
    draw.rounded_rectangle([(38, 166), (W - 39, 282)], radius=14, fill=(248, 250, 252, 255))
    logo_rgba = Image.open(ASSETS_DIR / "brand" / "stocklab_logo.png").convert("RGBA")
    lw, lh = logo_rgba.size
    scale = 204 / lw
    logo_sm = logo_rgba.resize((int(lw * scale), int(lh * scale)), Image.Resampling.LANCZOS)
    back.paste(logo_sm, ((W - logo_sm.width) // 2, (H - logo_sm.height) // 2), logo_sm)
    round_corners(back, radius=16).save(ASSETS_DIR / "cards" / "card_back.png")


def build_contact_sheet(image_paths_with_labels, cols, thumb_size, out_path):
    rows = (len(image_paths_with_labels) + cols - 1) // cols
    pad = 16
    label_h = 24
    tw, th = thumb_size
    sheet = Image.new("RGB", (cols * (tw + pad) + pad, rows * (th + label_h + pad) + pad), (24, 24, 28))
    draw = ImageDraw.Draw(sheet)
    for idx, (label, path) in enumerate(image_paths_with_labels):
        r = idx // cols
        c = idx % cols
        x = pad + c * (tw + pad)
        y = pad + r * (th + label_h + pad)
        if os.path.exists(path):
            im = Image.open(path).convert("RGBA")
            im.thumbnail((tw, th), Image.Resampling.LANCZOS)
            ox = x + (tw - im.width) // 2
            oy = y + (th - im.height) // 2
            sheet.paste(im, (ox, oy), im)
        draw.text((x, y + th + 4), label[:26], fill=(220, 220, 230))
    sheet.save(out_path)


def main():
    for sub in ["cards", "boards", "orders", "tokens", "economy", "special", "reference", "brand"]:
        (ASSETS_DIR / sub).mkdir(parents=True, exist_ok=True)
    QA_DIR.mkdir(parents=True, exist_ok=True)

    reader = get_pdf_reader()
    p1 = extract_page1_action_cards(reader)
    p13 = extract_page13_action_cards(reader)
    composite_remaining_action_cards(p1, p13)
    extract_boards(reader)
    extract_orders(reader)
    extract_tokens(reader)
    extract_economy_cards(reader)
    extract_special_and_reference(reader)

    sectors = ["konsumer", "keuangan", "agrikultur", "tambang", "reksadana"]
    actions = ["trading_fee", "quickbuy", "akuisisi", "rumor", "info_bursa"]
    qa1 = [(f"{s[:4]}_{a}", ASSETS_DIR / "cards" / f"action_{s}_{a}.png") for s in sectors for a in actions]
    build_contact_sheet(qa1, 5, (180, 252), QA_DIR / "qa_actions.png")

    econ_files = sorted((ASSETS_DIR / "economy").glob("*.png"))
    qa2 = [(p.stem, p) for p in econ_files] + [
        ("kartu_utang", ASSETS_DIR / "special" / "kartu_utang.png"),
        ("card_back", ASSETS_DIR / "cards" / "card_back.png"),
    ]
    build_contact_sheet(qa2, 5, (180, 252), QA_DIR / "qa_economy.png")

    qa3 = (
        [(p.stem, p) for p in sorted((ASSETS_DIR / "boards").glob("*.png"))]
        + [(p.stem, p) for p in sorted((ASSETS_DIR / "orders").glob("*.png"))]
        + [(p.stem, p) for p in sorted((ASSETS_DIR / "tokens").glob("*.png"))]
        + [(p.stem, p) for p in sorted((ASSETS_DIR / "reference").glob("*.png"))]
        + [("stocklab_logo", ASSETS_DIR / "brand" / "stocklab_logo.png")]
    )
    build_contact_sheet(qa3, 5, (200, 180), QA_DIR / "qa_boards_orders_tokens.png")
    print("Asset extraction & QA contact sheets complete (v2).")


if __name__ == "__main__":
    main()
