# Glim Assistant brand

Glim Assistant is a product of **Glim Works**. It shares the Glim Works G icon, rounded letterforms, ink and aqua, and adds its own cobalt accent and a chat-bubble mark.

## Colour

| Name | Hex | Use |
|---|---|---|
| Ink | `#0D1117` | Text, dark surfaces |
| Glim aqua | `#83CED0` | App icon tile, highlights (shared with Glim Works) |
| Assistant cobalt | `#2F49E0` | Primary buttons, links, active nav. White text on it is 6.7:1 |
| Cobalt light | `#6B80FF` | Cobalt on dark surfaces (text, rings, the lockup's bubble on dark) |
| Cobalt deep | `#1B2A9B` | Dark text on cobalt mist |
| Cobalt mist | `#E8ECFF` | Soft fills, badges |

In code these are CSS variables in `app/globals.css` (`--primary`, `--brand`, `--brand-deep`, `--brand-light`, `--brand-mist`, `--aqua`). Amber is kept only for warning and pending states.

## Logo

- **App icon** (`svg/glim-assistant-icon.svg`): the Glim Works G on an aqua tile, with the dot turned into a cobalt chat bubble. Use the full-bleed `icon-square` files for WhatsApp profile photo and Apple icon, since the platform rounds or crops them.
- **Lockup** (`svg/glim-assistant-lockup-*.svg`): lowercase "Glim assistant" drawn from the Glim Works letter parts. The i-dot is the cobalt chat bubble, the two s letters sit tucked together, and there is no end dot. Variants for light backgrounds, dark backgrounds, and black or white mono.
- One coloured mark per logo, as in Glim Works.
- Minimum sizes: icon 16px, lockup 96px wide.

## Typography

Outfit for headings and DM Sans for text (unchanged in the app).

## Files

`svg/` holds all vectors, `png/` holds raster exports (icon 16 to 1024px, square 180 to 1024px, lockups at 2000px wide), and `favicon.ico` is the multi-size favicon. In the app: `public/assets/logo-*.svg`, `public/icon.svg`, `public/apple-icon.png`, `app/favicon.ico`.
