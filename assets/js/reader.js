// Section-by-section reader shared by blog posts and recipe pages.
// Every section is in the HTML; this shows one at a time and keeps the URL, menu and time in sync.
(() => {
    const root = document.documentElement;
    const reader = document.querySelector(".reader");
    const steps = [...document.querySelectorAll(".reader-step")];
    if (!reader || !steps.length) return;

    const menuItems = [...document.querySelectorAll(".reader-menu__item")];
    const back = document.getElementById("reader-back");
    const next = document.getElementById("reader-next");
    const finish = document.getElementById("reader-finish");
    const position = document.getElementById("reader-position");
    const time = document.getElementById("reader-time");
    const drawer = document.getElementById("reader-drawer");
    const drawerToggle = document.getElementById("reader-drawer-toggle");
    const narrow = window.matchMedia("(max-width: 1000px)");
    // "until-found" keeps hidden sections reachable with Ctrl+F where supported.
    const hiddenValue = "onbeforematch" in root ? "until-found" : "";
    const words = steps.map(step => Number(step.dataset.words) || 0);
    const totalWords = words.reduce((sum, count) => sum + count, 0);
    let current = -1;

    function show(index) {
        const previous = current;
        if (index === previous) return;
        current = index;
        steps.forEach((step, i) => {
            step.classList.remove("is-from-right", "is-from-left");
            if (i === index) step.removeAttribute("hidden");
            else step.setAttribute("hidden", hiddenValue);
        });
        if (previous >= 0) {
            steps[index].classList.add(index > previous ? "is-from-right" : "is-from-left");
            // A playing video would keep sounding from a hidden section.
            steps[previous].querySelectorAll('iframe[src*="youtube"]').forEach(frame => frame.replaceWith(frame.cloneNode()));
        }

        menuItems.forEach((item, i) => {
            item.classList.toggle("is-done", i < index);
            item.classList.toggle("is-current", i === index);
            const link = item.querySelector(".reader-menu__link");
            if (i === index) {
                link.setAttribute("aria-current", "step");
                if (drawer && !narrow.matches) {
                    const box = item.getBoundingClientRect();
                    const frame = drawer.getBoundingClientRect();
                    if (box.top < frame.top || box.bottom > frame.bottom) {
                        drawer.scrollTop += box.top - frame.top - frame.height / 3;
                    }
                }
            } else link.removeAttribute("aria-current");
        });
        if (back) back.disabled = index === 0;
        if (next) next.hidden = index === steps.length - 1;
        if (finish) finish.hidden = index !== steps.length - 1;
        if (position) position.textContent = `${index + 1} / ${steps.length}`;
        if (reader.dataset.minutes && totalWords) {
            const left = words.slice(index).reduce((sum, count) => sum + count, 0);
            const minutes = Math.max(1, Math.ceil(Number(reader.dataset.minutes) * left / totalWords));
            time.textContent = reader.dataset.minLeft.replace("{n}", minutes);
        }
        // Embeds measured while hidden need a nudge to fit.
        window.dispatchEvent(new Event("resize"));
        steps[index].dispatchEvent(new CustomEvent("reader:show", { bubbles: true }));
    }

    function locate(hash) {
        let id = hash.replace(/^#/, "");
        try { id = decodeURIComponent(id); } catch (_) { /* keep the raw id */ }
        if (!id) return { index: 0, target: null };
        // Disqus links to single comments, which only exist once its thread has loaded.
        const target = document.getElementById(id.startsWith("comment-") ? "disqus_thread" : id);
        const index = steps.findIndex(step => step.contains(target));
        return index < 0 ? null : { index, target: target === steps[index] ? null : target };
    }

    function reveal({ index, target }, y = 0) {
        show(index);
        if (target) target.scrollIntoView();
        else window.scrollTo(0, y);
    }

    function go(place, hash) {
        const changesStep = place.index !== current;
        // Replace rather than push, so the browser's back button leaves the page instead of stepping through sections.
        history.replaceState({}, "", hash);
        setDrawer(false);
        reveal(place);
        if (changesStep || place.target) {
            const focus = place.target || steps[place.index].querySelector(".reader-step__title") || steps[place.index];
            if (!focus.matches("a, button, input, [tabindex]")) focus.tabIndex = -1;
            focus.focus({ preventScroll: true });
        }
    }

    function goTo(index) {
        if (index >= 0 && index < steps.length) go({ index, target: null }, `#${steps[index].id}`);
    }

    function setDrawer(open, returnFocus = false) {
        if (!drawerToggle) return;
        reader.classList.toggle("is-drawer-open", open);
        drawerToggle.setAttribute("aria-expanded", String(open));
        if (open) drawer.querySelector("[aria-current]")?.focus();
        else if (returnFocus) drawerToggle.focus();
    }

    document.addEventListener("click", event => {
        const link = event.target.closest?.('a[href^="#"]');
        if (!link || event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        const place = locate(link.hash);
        if (!place) return;
        event.preventDefault();
        go(place, link.hash || "#");
    });
    window.addEventListener("popstate", event => {
        const place = locate(location.hash);
        if (place) reveal(place, event.state?.y || 0);
    });
    window.addEventListener("pagehide", () => {
        history.replaceState({ ...history.state, y: window.scrollY }, "");
    });
    steps.forEach((step, index) => step.addEventListener("beforematch", () => {
        show(index);
        history.replaceState(history.state, "", `#${step.id}`);
    }));

    back?.addEventListener("click", () => goTo(current - 1));
    next?.addEventListener("click", () => goTo(current + 1));
    drawerToggle?.addEventListener("click", () => setDrawer(!reader.classList.contains("is-drawer-open")));
    document.getElementById("reader-scrim")?.addEventListener("click", () => setDrawer(false, true));
    narrow.addEventListener("change", () => setDrawer(false));

    const languageMenu = document.querySelector("details.reader-language");
    document.addEventListener("click", event => {
        if (languageMenu && !languageMenu.contains(event.target)) languageMenu.open = false;
    });

    document.addEventListener("keydown", event => {
        if (event.key === "Escape") {
            if (reader.classList.contains("is-drawer-open")) setDrawer(false, true);
            if (languageMenu) languageMenu.open = false;
            return;
        }
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        // Leave the arrows to fields and to anything that scrolls sideways.
        if (event.target.closest?.("input, textarea, select, [contenteditable], video, audio, pre, table, .katex-display")) return;
        event.preventDefault();
        goTo(current + (event.key === "ArrowRight" ? 1 : -1));
    });

    // Code blocks
    function storeCodeTheme(theme) {
        root.dataset.codeTheme = theme;
        try { localStorage.setItem("codeTheme", theme); } catch (_) { /* private mode */ }
    }
    async function copyText(text) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (_) {
            // Some in-app browsers block the clipboard API but still allow this.
            const field = document.createElement("textarea");
            field.value = text;
            field.style.cssText = "position: fixed; opacity: 0;";
            const focused = document.activeElement;
            document.body.append(field);
            field.select();
            const copied = document.execCommand("copy");
            field.remove();
            focused?.focus({ preventScroll: true });
            return copied;
        }
    }
    reader.addEventListener("click", async event => {
        if (event.target.closest(".reader-code__theme")) {
            storeCodeTheme(root.dataset.codeTheme === "light" ? "dark" : "light");
            return;
        }
        const button = event.target.closest(".reader-code__copy");
        if (!button) return;
        const block = button.closest(".reader-code");
        const status = block.querySelector(".reader-code__status");
        const copied = await copyText(block.querySelector("pre").textContent.replace(/\n$/, ""));
        status.textContent = copied ? reader.dataset.copied : reader.dataset.copyFailed;
        button.classList.toggle("is-copied", copied);
        clearTimeout(button.resetTimer);
        button.resetTimer = setTimeout(() => {
            status.textContent = "";
            button.classList.remove("is-copied");
        }, 1800);
    });

    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
    const start = locate(location.hash) || { index: 0, target: null };
    root.classList.remove("reader-loading");
    reveal(start, history.state?.y || 0);
})();
