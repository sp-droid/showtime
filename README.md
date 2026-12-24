# Link: https://pabloarbelo.com



Note to self for installation in new environments:

Python side:

- Version 3.12
- Use requirements file `pip install requirements.txt`

JavaScript side:

- Install node.js and verify with `node -v`
- cd to scripts/blog and install dependencies `npm install`

Execute init.py


Blog posts and recipe pages are shown one section at a time on wide screens and as one scrolling page on narrow ones (`assets/js/reader.js`, `assets/css/reader.css`):

- Posts: every `#` or `##` heading starts a section. Set `"split": 1` or `"split": 3` on the post in `content/blog.json` to split at `#` only, or down to `###`
- Translations: add `content/blog/<post>.es.md` or `content/recipes/<recipe>.es.json` (only the translated fields) and the language menu appears. Post titles go in `blog.json` as `"titles": {"es": "..."}`. Interface texts are in `assets/data/reader-strings.json`; add a language there to support it
