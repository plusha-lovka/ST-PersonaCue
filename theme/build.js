#!/usr/bin/env node
// Builds the Sanguine Reliquary theme for SillyTavern.
//   node theme/build.js
// Inlines every svg(name) token from src/theme.css as a data URI and writes:
//   theme/sanguine-reliquary.css    — paste into User Settings → Custom CSS
//   theme/Sanguine Reliquary.json   — import via User Settings → Theme → Import
const fs = require('fs');
const path = require('path');

const root = __dirname;
const svgDir = path.join(root, 'src', 'svg');

function svgUri(name) {
    const file = path.join(svgDir, `${name}.svg`);
    if (!fs.existsSync(file)) throw new Error(`Missing SVG: ${name}`);
    const svg = fs.readFileSync(file, 'utf8')
        .replace(/\s*\n\s*/g, ' ')
        .replace(/"/g, '\'')
        .replace(/%/g, '%25')
        .replace(/#/g, '%23')
        .replace(/</g, '%3C')
        .replace(/>/g, '%3E')
        .trim();
    return `url("data:image/svg+xml,${svg}")`;
}

const css = fs.readFileSync(path.join(root, 'src', 'theme.css'), 'utf8')
    .replace(/svg\(([a-z0-9-]+)\)/g, (_, name) => svgUri(name));

fs.writeFileSync(path.join(root, 'sanguine-reliquary.css'), css);

const theme = {
    name: 'Sanguine Reliquary',
    blur_strength: 0,
    main_text_color: 'rgba(212, 204, 192, 1)',
    italics_text_color: 'rgba(217, 138, 142, 1)',
    underline_text_color: 'rgba(196, 30, 42, 1)',
    quote_text_color: 'rgba(239, 233, 222, 1)',
    blur_tint_color: 'rgba(15, 10, 11, 0.96)',
    chat_tint_color: 'rgba(10, 7, 8, 0)',
    user_mes_blur_tint_color: 'rgba(28, 10, 14, 0.95)',
    bot_mes_blur_tint_color: 'rgba(18, 13, 14, 0.95)',
    shadow_color: 'rgba(0, 0, 0, 1)',
    shadow_width: 2,
    border_color: 'rgba(221, 214, 202, 0.28)',
    font_scale: 1,
    fast_ui_mode: false,
    waifuMode: false,
    avatar_style: 0,
    chat_display: 1,
    noShadows: false,
    chat_width: 78,
    timer_enabled: false,
    timestamps_enabled: true,
    timestamp_model_icon: false,
    mesIDDisplay_enabled: true,
    hideChatAvatars_enabled: false,
    message_token_count_enabled: true,
    expand_message_actions: false,
    enableZenSliders: false,
    enableLabMode: false,
    hotswap_enabled: true,
    custom_css: css,
    bogus_folders: false,
    reduced_motion: false,
    compact_input_area: false,
};

fs.writeFileSync(path.join(root, 'Sanguine Reliquary.json'), JSON.stringify(theme, null, 4) + '\n');
console.log(`Built: ${css.length} chars of CSS`);
