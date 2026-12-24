import fs from "node:fs";
import { promises as files } from "node:fs";
import { createHash } from "node:crypto";
import markdownit from "markdown-it";
import markdownitFootnote from "markdown-it-footnote";
import markdownitTaskLists from "markdown-it-task-lists";
import { full as markdownitEmoji } from "markdown-it-emoji";
import markdownitKatex from "@ruanyf/markdown-it-katex";
import { align as markdownitAlign } from "@mdit/plugin-align";
import markdownitSup from "markdown-it-sup";
import markdownitSub from "markdown-it-sub";
import markdownitAbbr from "markdown-it-abbr";
import hljs from "highlight.js";

const blogPath = "../../content/blog.json";
const cachePath = "./blog-cache.json";
const template = await files.readFile("../../assets/templates/blog/post.html", "utf8");
const topbar = await files.readFile("../../assets/templates/topbar-reader.html", "utf8");
const favicon = await files.readFile("../../assets/templates/favicon.html", "utf8");
const googleAnalytics = await files.readFile("../../assets/templates/googleAnalytics.html", "utf8");
const stringsSource = await files.readFile("../../assets/data/reader-strings.json", "utf8");
const strings = JSON.parse(stringsSource);
const generatorSource = await files.readFile(new URL(import.meta.url), "utf8");
const renderSignature = createHash("sha256")
    .update(generatorSource).update(template).update(topbar).update(favicon).update(googleAnalytics)
    .update(stringsSource)
    .digest("hex");

const markdown = markdownit({
    html: true,
    highlight(source, language) {
        if (language && hljs.getLanguage(language)) {
            try {
                return hljs.highlight(source, { language }).value;
            } catch (_) {
                // Let markdown-it escape unrecognized code blocks.
            }
        }
        return "";
    }
})
    .use(markdownitFootnote)
    .use(markdownitTaskLists)
    .use(markdownitEmoji)
    .use(markdownitKatex)
    .use(markdownitAlign)
    .use(markdownitSup)
    .use(markdownitSub)
    .use(markdownitAbbr);

// The blog's Rust blocks are WGSL, which highlight.js doesn't support (Rust is the closest match).
const languageLabels = {
    rust: "WGSL", js: "JavaScript", javascript: "JavaScript", css: "CSS", php: "PHP", c: "C",
    cs: "C#", latex: "LaTeX", markdown: "Markdown", vhdl: "VHDL", html: "HTML", python: "Python"
};
for (const rule of ["fence", "code_block"]) {
    const render = markdown.renderer.rules[rule];
    markdown.renderer.rules[rule] = (tokens, index, options, environment, renderer) => {
        const language = tokens[index].info?.trim().split(/\s+/)[0] || "";
        const text = environment.strings;
        return `<div class="reader-code"><div class="reader-code__bar"><span>${escapeHtml(languageLabels[language] || language)}</span>`
            + `<span class="reader-code__actions"><span class="reader-code__status" role="status"></span>`
            + `<button class="reader-code__theme" type="button" title="${text.codeTheme}" aria-label="${text.codeTheme}"><i class="fa-solid fa-circle-half-stroke" aria-hidden="true"></i></button>`
            + `<button class="reader-code__copy" type="button" title="${text.copy}" aria-label="${text.copy}"><i class="fa-regular fa-copy" aria-hidden="true"></i></button></span></div>`
            + `${render(tokens, index, options, environment, renderer)}</div>\n`;
    };
}

const originalBlogJSON = await files.readFile(blogPath, "utf8");
const blogJSON = JSON.parse(originalBlogJSON).sort((a, b) => dateValue(b.date) - dateValue(a.date));
if (JSON.stringify(JSON.parse(originalBlogJSON)) !== JSON.stringify(blogJSON)) {
    await files.writeFile(blogPath, JSON.stringify(blogJSON, null, 2), "utf8");
}

let blogCache = {};
try {
    blogCache = JSON.parse(await files.readFile(cachePath, "utf8"));
} catch (_) {
    // Build every post when the cache is absent or invalid.
}

let processed = 0;
let skipped = 0;
for (const post of blogJSON) {
    // Translations live next to the post, e.g. webgpu.es.md, with an optional "titles": {"es": "..."} in blog.json.
    const languages = Object.keys(strings).filter(code =>
        code === "en" || fs.existsSync(`../../content/blog/${post.file}.${code}.md`));
    for (const language of languages) {
        const name = language === "en" ? post.file : `${post.file}.${language}`;
        const source = await files.readFile(`../../content/blog/${name}.md`, "utf8");
        const mdHash = createHash("sha256").update(source).digest("hex");
        const meta = JSON.stringify({ ...post, languages });
        const previous = blogCache[name];
        const outputPath = `../../pages/blog/${name}.html`;
        if (previous?.mdHash === mdHash && previous.meta === meta
                && previous.renderSignature === renderSignature && fs.existsSync(outputPath)) {
            skipped += 1;
            continue;
        }

        await files.writeFile(outputPath, renderPost(post, source, language, languages), "utf8");
        blogCache[name] = { mdHash, meta, renderSignature };
        processed += 1;
    }
}
await files.writeFile(cachePath, JSON.stringify(blogCache, null, 2), "utf8");
console.log(`Finished blog generation (${blogJSON.length} posts): skipped ${skipped}, processed ${processed}.`);

function dateValue(value) {
    const [day, month, year] = value.split("/").map(Number);
    return Date.UTC(year, month - 1, day);
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
}

function headingText(inline) {
    const parts = (inline?.children || []).map(token => {
        if (token.type === "image") return token.content;
        if (["text", "code_inline", "emoji", "math_inline"].includes(token.type)) return token.content;
        return "";
    });
    return parts.join("").trim() || inline?.content.trim() || "Section";
}

function slugFor(label, used) {
    const base = label.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
        .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "section";
    let slug = base;
    for (let count = 2; used.has(slug); count += 1) slug = `${base}-${count}`;
    used.add(slug);
    return slug;
}

// A top-level heading that is only a link (e.g. "[**Try it yourself**](demo.html)")
// becomes a button instead of a large underlined heading. A following "---" is dropped.
function callToActionFrom(tokens, index) {
    const open = tokens[index];
    const inline = tokens[index + 1];
    if (open.type !== "heading_open" || open.level !== 0 || open.tag !== "h1"
            || inline?.type !== "inline" || tokens[index + 2]?.type !== "heading_close") return null;
    const children = (inline.children || []).filter(child => !(child.type === "text" && !child.content.trim()));
    if (children[0]?.type !== "link_open" || children.at(-1)?.type !== "link_close") return null;
    const inner = children.slice(1, -1);
    if (!inner.every(child => ["text", "strong_open", "strong_close", "em_open", "em_close"].includes(child.type))) return null;
    const label = inner.filter(child => child.type === "text").map(child => child.content).join("").trim();
    const href = children[0].attrGet("href");
    if (!label || !href) return null;
    return {
        end: index + 2,
        html: `<p class="blog-post-cta"><a class="blog-post-cta__button" href="${escapeHtml(href)}">`
            + `<i class="fa-solid fa-play" aria-hidden="true"></i>${escapeHtml(label)}`
            + `<i class="fa-solid fa-arrow-right" aria-hidden="true"></i></a></p>\n`
    };
}

// Splits a post into the sections shown one at a time. A new one starts at every top-level heading
// written with "#" up to `split` (default 2, i.e. "#" and "##"; set "split" in blog.json to change it for a post).
// A heading with nothing of its own before the next, deeper section becomes a group label.
function renderSections(source, split, text) {
    const environment = { strings: text };
    const tokens = markdown.parse(source.replaceAll("assets/", "../../content/blog/assets/"), environment);
    const used = new Set(["reader-drawer", "site-navigation"]);
    const sections = [{ level: 0, label: text.introduction, id: slugFor("introduction", used), tokens: [], subheadings: [] }];

    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        let section = sections.at(-1);
        const callToAction = callToActionFrom(tokens, index);
        if (callToAction) {
            const html = new token.constructor("html_block", "", 0);
            html.content = callToAction.html;
            section.tokens.push(html);
            index = callToAction.end;
            if (tokens[index + 1]?.type === "hr") index += 1;
            continue;
        }
        if (token.type === "paragraph_open" && token.level === 0
                && tokens[index + 1]?.type === "inline"
                && tokens[index + 1].content.trim() === "[toc]"
                && tokens[index + 2]?.type === "paragraph_close") {
            index += 2;
            continue;
        }
        if (token.type === "footnote_block_open") {
            section = { level: 1, label: text.footnotes, id: slugFor("footnotes", used), tokens: [], subheadings: [] };
            sections.push(section);
        }
        if (token.type === "heading_open" && token.level === 0) {
            const level = Number(token.tag[1]);
            const inline = tokens[index + 1];
            const label = headingText(inline);
            const id = slugFor(label, used);
            if (level <= split && token.markup.startsWith("#")) {
                sections.push({ level, label, id, inline, tokens: [], subheadings: [] });
                index += 2;
                continue;
            }
            token.attrSet("id", id);
            token.attrSet("tabindex", "-1");
            if (level <= 4) section.subheadings.push({ id, label, level });
        }
        section.tokens.push(token);
    }

    const result = [];
    let groups = [];
    sections.forEach((section, index) => {
        // Rules between sections are redundant now that sections are separate cards.
        while (section.tokens[0]?.type === "hr") section.tokens.shift();
        while (section.tokens.at(-1)?.type === "hr") section.tokens.pop();
        groups = groups.filter(group => group.level < section.level);
        if (!section.tokens.length) {
            if (section.level === 0) return;
            if (sections[index + 1]?.level > section.level) {
                groups.push(section);
                return;
            }
        }
        const content = markdown.renderer.render(section.tokens, markdown.options, environment)
            .replaceAll(">#rowspan=2 ", " rowspan=2>")
            .replaceAll(">#rowspan=3 ", " rowspan=3>")
            .replaceAll(">#rowspan=4 ", " rowspan=4>")
            .replaceAll(">#rowspan=5 ", " rowspan=5>")
            .replaceAll(">#colspan=2 ", " colspan=2>")
            .replaceAll(">#colspan=3 ", " colspan=3>")
            .replaceAll(">#colspan=4 ", " colspan=4>")
            .replaceAll(">#colspan=5 ", " colspan=5>")
            .replaceAll(/<td[^>]*>#remove<\/td>/g, "")
            .replaceAll("<iframe ", '<iframe loading="lazy" ');
        result.push({
            ...section,
            content,
            group: groups.map(group => group.label).join(" / "),
            heading: section.inline
                ? markdown.renderer.renderInline(section.inline.children, markdown.options, environment)
                : section.level ? escapeHtml(section.label) : "",
            words: section.tokens.reduce((count, token) =>
                count + (token.content.trim() ? token.content.trim().split(/\s+/).length : 0), 0)
        });
    });
    return result;
}

function renderMenu(sections, text) {
    let group = "";
    const items = sections.map((section, index) => {
        const label = section.group && section.group !== group
            ? `<span class="reader-menu__group">${escapeHtml(section.group)}</span>` : "";
        const leavesGroup = group && !section.group;
        group = section.group;
        const top = Math.min(...section.subheadings.map(heading => heading.level));
        const subheadings = section.subheadings.length
            ? `<ul class="reader-menu__sub">${section.subheadings.map(heading =>
                `<li${heading.level > top ? ' class="is-deep"' : ""}><a href="#${heading.id}">${escapeHtml(heading.label)}</a></li>`).join("")}</ul>` : "";
        return `<li class="reader-menu__item${index ? "" : " is-current"}${leavesGroup ? " is-after-group" : ""}">${label}<a class="reader-menu__link" href="#${section.id}">${escapeHtml(section.label)}</a>${subheadings}</li>`;
    });
    return `<nav aria-label="${text.sections}"><ol class="reader-menu">${items.join("")}</ol></nav>`;
}

function renderLanguageMenu(file, language, languages) {
    const label = `<i class="fa-solid fa-globe" aria-hidden="true"></i><span class="reader-language__name">${strings[language].language}</span>`
        + `<span class="reader-language__code">${language.toUpperCase()}</span>`;
    if (languages.length < 2) return `<span class="reader-language"><span class="reader-language__label">${label}</span></span>`;
    const links = languages.map(code => `<li><a lang="${code}" hreflang="${code}" href="${file}${code === "en" ? "" : `.${code}`}.html"`
        + `${code === language ? ' aria-current="true"' : ""}>${strings[code].language}</a></li>`).join("");
    return `<details class="reader-language"><summary class="reader-language__label">${label}<i class="fa-solid fa-caret-down" aria-hidden="true"></i></summary><ul>${links}</ul></details>`;
}

function renderPost(post, source, language, languages) {
    const text = strings[language];
    const sections = renderSections(source, post.split || 2, text);
    const title = escapeHtml(post.titles?.[language] || post.title);
    const readingTime = calculateReadingTime(source);
    const backHref = post.tag === "WIP" ? "../blog.html#wip" : "../blog.html";
    const several = sections.length > 1;
    const header = `<header class="reader-post-header"><p class="reader-eyebrow">${escapeHtml(post.tag)}</p><h1>${title}</h1>`
        + `<div class="reader-meta"><time datetime="${post.date.split("/").reverse().join("-")}">${escapeHtml(formatDatePost(post.date, language))}</time>`
        + `<span>${text.minRead.replace("{n}", readingTime)}</span></div></header>`;
    const steps = sections.map((section, index) =>
        `<section class="reader-step" id="${section.id}" data-words="${section.words}" aria-label="${escapeHtml(section.label)}"><div class="reader-step__card">`
        + (index === 0 ? header : "")
        + (section.group ? `<p class="reader-eyebrow">${escapeHtml(section.group)}</p>` : "")
        + (section.heading ? `<h2 class="reader-step__title">${several ? `${index + 1}. ` : ""}${section.heading}</h2>` : "")
        + `<div class="markdown-body">${section.content}</div></div></section>`).join("\n");
    const values = {
        HTMLtopbar: topbar,
        topbarTitle: title,
        topbarTime: text[several ? "minLeft" : "minRead"].replace("{n}", readingTime),
        firstStep: sections[0].id,
        languageMenu: renderLanguageMenu(post.file, language, languages),
        lang: language,
        title,
        readingTime: several ? readingTime : "",
        minLeft: text.minLeft,
        copied: text.copied,
        copyFailed: text.copyFailed,
        allPosts: text.allPosts,
        backHref,
        menu: several ? renderMenu(sections, text) : "",
        menuButton: several
            ? `<button class="reader-button" id="reader-drawer-toggle" type="button" aria-controls="reader-drawer" aria-expanded="false"><i class="fa-solid fa-list" aria-hidden="true"></i> ${text.sections}</button>` : "",
        controls: several
            ? `<div class="reader-controls"><button class="reader-button" id="reader-back" type="button" disabled><i class="fa-solid fa-arrow-left" aria-hidden="true"></i> ${text.back}</button>`
                + `<span class="reader-position" id="reader-position">1 / ${sections.length}</span>`
                + `<span><button class="reader-button reader-button--next" id="reader-next" type="button">${text.next} <i class="fa-solid fa-arrow-right" aria-hidden="true"></i></button>`
                + `<a class="reader-button" id="reader-finish" href="${backHref}" hidden>${text.allPosts}</a></span></div>` : "",
        alternates: languages.length > 1 ? languages.map(code =>
            `<link rel="alternate" hreflang="${code}" href="https://pabloarbelo.com/pages/blog/${post.file}${code === "en" ? "" : `.${code}`}.html">`).join("\n    ") : "",
        favicon,
        googleAnalytics,
        rootFolder: "../../"
    };
    // Post content goes in last so that text such as "{{title}}" or "$&" in a post is left alone.
    return Object.entries(values).reduce((html, [key, value]) =>
        html.replaceAll(`{{${key}}}`, () => String(value)), template).replace("{{steps}}", () => steps);
}

function formatDatePost(inputDate, language) {
    const [day, month, year] = inputDate.split("/").map(Number);
    if (language !== "en") {
        return new Intl.DateTimeFormat(language, { dateStyle: "long", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day)));
    }
    const monthName = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" })
        .format(new Date(Date.UTC(year, month - 1, day)));
    const suffix = [11, 12, 13].includes(day % 100) ? "th"
        : day % 10 === 1 ? "st" : day % 10 === 2 ? "nd" : day % 10 === 3 ? "rd" : "th";
    return `${monthName} ${day}${suffix}, ${year}`;
}

function calculateReadingTime(source) {
    return Math.max(1, Math.ceil(source.trim().split(/\s+/).length / 225));
}
