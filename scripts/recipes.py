import json
import hashlib
import argparse
import re
import unicodedata
from html import escape
from datetime import datetime
from pathlib import Path

try:
    from tqdm import tqdm
except ImportError:
    class tqdm:
        def __init__(self, iterable, **_kwargs):
            self.iterable = iterable

        def __iter__(self):
            return iter(self.iterable)

        def set_postfix_str(self, _message):
            pass

parser = argparse.ArgumentParser(description="Build recipe pages and their index")
parser.add_argument("--index-only", action="store_true", help="Rebuild the Recipes index and its data without touching detail pages or their cache")
args = parser.parse_args()

if not args.index_only:
    import pandas as pd

def categoryIcon(category):
    if category == "Appetizers": icon = None
    elif category == "Main courses": icon = '<i class="fas fa-drumstick-bite"></i>'
    elif category == "Side dishes": icon = '<i class="fas fa-carrot"></i>'
    elif category == "Desserts": icon = '<i class="fas fa-ice-cream"></i>'
    elif category == "Drinks": icon = '<i class="fa-solid fa-beer-mug-empty"></i>'
    elif category == "Other": icon = '<i class="fas fa-lemon"></i>'
    else: raise ValueError(f"Category {category} not found.")
    return icon

if not args.index_only:
    # Nutrition data is only needed when rendering detail pages.
    food_properties_path = Path("assets/data/recipes/foodProperties.xlsx")
    foodProperties = pd.read_excel(food_properties_path, skiprows=2).fillna(0)
    food_names = tuple(foodProperties["Ingredient"])
    food_emojis = dict(zip(foodProperties["Ingredient"], foodProperties["Emoji"]))
    def food_forms(food):
        forms = [food]
        if food.endswith("ies"):
            forms.append(food[:-3] + "y")
        elif food.endswith("s"):
            forms.append(food[:-1])
        elif food.endswith("y"):
            forms.append(food[:-1] + "ies")
        elif food.endswith("o"):
            forms.append(food + "es")
        else:
            forms.append(food + "s")
        return forms

    food_patterns = [
        (food, re.compile(r"(?<![a-z])(?:" + "|".join(re.escape(form) for form in food_forms(food)) + r")(?![a-z])", re.IGNORECASE))
        for food in sorted(food_names, key=len, reverse=True)
    ]
    nutrition_columns = [column for column in foodProperties.columns if column != "Emoji"]
    nutrient_columns = [column for column in nutrition_columns if column != "Ingredient"]
    with open("assets/data/recipes/specialFoods.json", "r") as file: specialFoods = json.load(file)
    with open("assets/data/recipes/dietaryReferenceIntakes.json", "r") as file: DRI = json.load(file)
    with open("assets/data/recipes/nutrientNames.json", "r") as file: nutrientNames = json.load(file)

# Shared layout snippets
with open("assets/templates/topbar.html", 'r', encoding='utf-8') as file:
    HTMLtopbar = file.read()
with open("assets/templates/favicon.html", 'r', encoding='utf-8') as file:
    favicon = file.read()
with open("assets/templates/googleAnalytics.html", 'r', encoding='utf-8') as file:
    googleAnalytics = file.read()
with open("assets/templates/topbar-reader.html", 'r', encoding='utf-8') as file:
    HTMLtopbarReader = file.read()
with open("assets/data/reader-strings.json", 'r', encoding='utf-8') as file:
    readerStrings = json.load(file)

def findFood(text):
    text = re.sub(r"<[^>]+>", "", text)
    return next((food for food, pattern in food_patterns if pattern.search(text)), "")


def detectFood(string):
    return findFood(string.split("(", 1)[0])


def detectEmojiFood(string, food):
    # A quantity is not needed for an emoji, but notes in parentheses should not
    # override the main ingredient. Some recipes put a note or quantity first.
    if food:
        return food
    text = re.sub(r"<[^>]+>", "", string)
    leading_parenthesis = re.match(r"^\s*\([^)]*\)\s*(.+)$", text)
    return findFood(leading_parenthesis.group(1).split("(", 1)[0]) if leading_parenthesis else ""


def getNutrition(string, nutrition, food):
    ingredient = string.lower().split("(")[0]
    if "tsp" in ingredient or "tbsp" in ingredient: return nutrition
    quantity = ''.join(filter(str.isdigit, ingredient))
    if quantity == '': return nutrition
    else: quantity = float(quantity)
    # A measured ingredient must exist in the datasheet, or its nutrition would silently count as zero
    if not food: raise ValueError(string)

    # All foods in the datasheet are scaled per 100g
    factor = quantity/100
    # Some of them are assumed to be inputed as single units like an egg or so,
    # unless the quantity is explicitly given in grams
    if food in specialFoods and " g " not in f" {ingredient} ": factor *= specialFoods[food]

    try:
        # Load ingredient datasheet corresponding row
        entry = foodProperties.loc[foodProperties["Ingredient"] == food].iloc[0]
        # Adjust for used quantity, accumulating since the same food can appear in several groups
        amounts = [entry[column] * factor for column in nutrient_columns]
        if food in nutrition.index:
            amounts = [previous + amount for previous, amount in zip(nutrition.loc[food, nutrient_columns], amounts)]
        nutrition.loc[food,:] = [food, *amounts]
    except:
        raise ValueError(string)
    
    return nutrition

# Load the detail template only when detail pages are being rendered.
if not args.index_only:
    with open("assets/templates/recipes/recipe.html", "r", encoding="utf-8") as file:
        template = file.read()
    render_signature = hashlib.sha256(
        (template + HTMLtopbarReader + json.dumps(readerStrings) + favicon + googleAnalytics).encode("utf-8")
        + Path(__file__).read_bytes()
        + food_properties_path.read_bytes()
    ).hexdigest()

# List existing recipes
# Translations sit next to a recipe as e.g. pizza.es.json and only need the translated fields.
recipes = sorted(path for path in Path("content/recipes").glob("*.json") if "." not in path.stem)

def recipeLanguages(path):
    return [code for code in readerStrings if code == "en" or path.with_name(f"{path.stem}.{code}.json").exists()]


def pageName(stem, language):
    return stem if language == "en" else f"{stem}.{language}"


# Lightweight cache so we can avoid re-processing recipe
# JSON files whose size hasn't changed since the last run.
cache_path = Path("scripts/cache-recipes.json")
recipe_cache = {}
if not args.index_only and cache_path.exists():
    try:
        with cache_path.open('r', encoding='utf-8') as f:
            recipe_cache = json.load(f)
    except Exception:
        recipe_cache = {}


def should_skip_recipe(path: Path, cache: dict) -> bool:
    """Return True if the recipe JSON should be skipped based on size cache."""
    try:
        size = path.stat().st_size
        translations = [path.with_name(f"{path.stem}.{code}.json") for code in recipeLanguages(path) if code != "en"]
        if translations:
            size = "+".join(str(file.stat().st_size) for file in [path, *translations])
    except FileNotFoundError:
        # New or missing file: must process.
        return False

    key = str(path)
    prev = cache.get(key)
    outputs = [Path("pages/recipes") / f"{pageName(path.stem, code)}.html" for code in recipeLanguages(path)]
    if (prev is not None and prev.get("size") == size
            and prev.get("renderSignature") == render_signature
            and all(output.exists() for output in outputs)):
        return True

    cache[key] = {"size": size, "renderSignature": render_signature}
    return False

def slugFor(label, used):
    base = unicodedata.normalize("NFKD", label).encode("ascii", "ignore").decode().lower()
    base = re.sub(r"[^a-z0-9]+", "-", base).strip("-") or "section"
    slug, count = base, 2
    while slug in used:
        slug, count = f"{base}-{count}", count + 1
    used.add(slug)
    return slug


def renderInstructions(lines):
    """Turn instruction lines into HTML: "- " lines are numbered steps, the rest paragraphs."""
    parts = []
    numbered_steps_open = False
    for line in lines:
        if line.startswith("- "):
            if not numbered_steps_open:
                parts.append("<ol>")
                numbered_steps_open = True
            parts.append(f"<li>{line[2:]}</li>")
            continue
        if numbered_steps_open:
            parts.append("</ol>")
            numbered_steps_open = False
        if line:
            parts.append(f"<p>{line}</p>")
    if numbered_steps_open:
        parts.append("</ol>")
    return "".join(parts)


def splitStages(lines, default_title):
    """Split instructions at "# " lines. Text before the first one stays with the first stage."""
    stages = [[default_title, []]]
    named = False
    for line in lines:
        if line.startswith("# "):
            if named:
                stages.append([line[2:], []])
            else:
                stages[0][0] = line[2:]
                named = True
        else:
            stages[-1][1].append(line)
    return named, stages


def renderLanguageMenu(stem, language, languages):
    label = (
        '<i class="fa-solid fa-globe" aria-hidden="true"></i>'
        f'<span class="reader-language__name">{readerStrings[language]["language"]}</span>'
        f'<span class="reader-language__code">{language.upper()}</span>'
    )
    if len(languages) < 2:
        return f'<span class="reader-language"><span class="reader-language__label">{label}</span></span>'
    links = "".join(
        f'<li><a lang="{code}" hreflang="{code}" href="{pageName(stem, code)}.html"'
        + (' aria-current="true"' if code == language else "")
        + f'>{readerStrings[code]["language"]}</a></li>'
        for code in languages
    )
    return (
        f'<details class="reader-language"><summary class="reader-language__label">{label}'
        f'<i class="fa-solid fa-caret-down" aria-hidden="true"></i></summary><ul>{links}</ul></details>'
    )


def renderSections(sections, text):
    """Build the left menu and the section cards, which the reader shows one at a time."""
    menu, cards, previous_group = "", "", ""
    for number, section in enumerate(sections, 1):
        group = section.get("group", "")
        label = f'<span class="reader-menu__group">{group}</span>' if group and group != previous_group else ""
        classes = "reader-menu__item"
        if number == 1: classes += " is-current"
        if previous_group and not group: classes += " is-after-group"
        previous_group = group
        menu += f'<li class="{classes}">{label}<a class="reader-menu__link" href="#{section["id"]}">{section["title"]}</a></li>'
        heading = "" if number == 1 else (
            (f'<p class="reader-eyebrow">{group}</p>' if group else "")
            + f'<h2 class="reader-step__title">{number}. {section["title"]}{section.get("note", "")}</h2>'
        )
        cards += (
            f'<section class="reader-step" id="{section["id"]}" aria-label="{escape(section["title"])}">'
            f'<div class="reader-step__card">{heading}{section["html"]}</div></section>\n'
        )
    return f'<nav aria-label="{text["sections"]}"><ol class="reader-menu">{menu}</ol></nav>', cards


def renderRecipe(recipe, stem, language, languages):
    """Render one recipe page. `recipe` is the English source, which also drives icons and nutrition."""
    text = readerStrings[language]
    shown = recipe
    if language != "en":
        with open(f"content/recipes/{stem}.{language}.json", "r", encoding="utf-8") as file:
            shown = {**recipe, **json.load(file)}
    flags = recipe["flags"]
    total_time = flags["prepTime"] if flags["totalTime"] == "Idem" else flags["totalTime"]

    # Overview
    photo_path = Path("assets/img/recipes") / f"{stem}.jpg"
    if photo_path.exists():
        hero_media = f'<img src="../../assets/img/recipes/{stem}.jpg" alt="Photo of {escape(shown["name"])}">'
        backdrop = f'<div class="recipe-backdrop" style="background-image: url(\'../../assets/img/recipes/{stem}.jpg\')" aria-hidden="true"></div>'
        image_url = f'https://sp-droid.github.io/showtime/assets/img/recipes/{stem}.jpg'
        open_graph_image = (
            f'<meta name="image" property="og:image" content="{image_url}">\n'
            f'    <meta property="og:image:secure_url" content="{image_url}">\n'
            '    <meta property="og:image:type" content="image/jpg">\n'
            '    <meta property="og:image:width" content="1188">\n'
            '    <meta property="og:image:height" content="665">'
        )
    else:
        hero_media = '<div class="recipe-hero-placeholder" role="img" aria-label="Photo coming soon"><i class="fa-solid fa-utensils" aria-hidden="true"></i><span>Photo coming soon</span></div>'
        backdrop = ''
        open_graph_image = ''
    cuisine_image = Path("assets/img/icons") / f'cuisine{flags["cuisine"]}.png'
    cuisine_icon = (
        f'<img src="../../assets/img/icons/{cuisine_image.name}" alt="">'
        if cuisine_image.exists() else '<i class="fa-solid fa-globe" aria-hidden="true"></i>'
    )
    facts = "".join(
        f'<div class="recipe-fact{extra}"><span class="recipe-fact__icon">{icon}</span><strong>{text[key]}</strong><span>{value}</span></div>'
        for key, value, icon, extra in [
            ("difficulty", flags["difficulty"], f'<img src="../../assets/img/icons/difficulty{flags["difficulty"]}.png" alt="">', ""),
            ("cuisine", flags["cuisine"], cuisine_icon, ""),
            ("prepTime", flags["prepTime"], '<img src="../../assets/img/icons/prepTime.png" alt="">', " recipe-fact--time"),
            ("totalTime", total_time, '<img src="../../assets/img/icons/totalTime.png" alt="">', " recipe-fact--time"),
        ]
    )
    origin = shown["origin"].strip()
    origin_block = (
        f'<div class="recipe-origin"><span>{text["origin"]}</span><p>{origin}</p></div>'
        if origin and origin not in ("-", "No information") else ""
    )
    overview = (
        f'<div class="recipe-photo">{hero_media}</div><div class="recipe-facts">{facts}</div>'
        f'<div class="recipe-overview"><p class="reader-eyebrow">{categoryIcon(recipe["category"]) or ""} {recipe["category"]}</p>'
        f'<h1>{shown["name"]}</h1><p>{shown["description"]}</p>{origin_block}</div>'
    )

    # Ingredients. Nutrition and emojis always come from the English names, matched by position.
    nutrition = pd.DataFrame(columns=nutrition_columns)
    emojis = []
    for group in recipe["ingredients"].values():
        for ingredient in group:
            food = detectFood(ingredient)
            nutrition = getNutrition(ingredient, nutrition, food)
            emojis.append(food_emojis.get(detectEmojiFood(ingredient, food)))
    ingredients = ""
    position = 0
    for group, items in shown["ingredients"].items():
        if group:
            ingredients += f"<h3>{group}</h3>"
        ingredients += "<ul>"
        for ingredient in items:
            emoji = emojis[position] if position < len(emojis) else None
            position += 1
            prefix = f'<span aria-hidden="true">{emoji}</span> ' if isinstance(emoji, str) and emoji else ''
            ingredients += f"<li>{prefix}{ingredient}</li>"
        ingredients += "</ul>"
    portions = text["serving" if recipe["portions"] == 1 else "servings"].replace("{n}", str(recipe["portions"]))
    utensils = "".join(
        f'<div class="recipe-utensil"><img src="../../assets/img/icons/utensil{utensil}.png" alt=""><span>{utensil}</span></div>'
        for utensil in recipe["utensils"]
    )
    if utensils:
        utensils = f'<h3>{text["utensils"]}</h3><div class="recipe-utensils">{utensils}</div>'

    used = {"overview", "ingredients", "steps", "variations", "nutrition", "disqus_thread", "reader-drawer", "site-navigation"}
    sections = [
        {"id": "overview", "title": text["overview"], "html": overview},
        {"id": "ingredients", "title": text["ingredients"], "note": f" <small>{portions}</small>",
         "html": f'<div class="recipe-body">{ingredients}{utensils}</div>'},
    ]

    # Steps, one section per named stage, each with the ingredients at hand
    recall = (
        f'<details class="recipe-recall"><summary>{text["ingredients"]} <small>{portions}</small></summary>'
        f'<div class="recipe-body recipe-recall__list">{ingredients}</div></details>'
    )
    named, stages = splitStages(shown["instructions"], text["steps"])
    for number, (title, lines) in enumerate(stages):
        sections.append({
            "id": "steps" if number == 0 else slugFor(title, used),
            "title": title,
            "group": text["steps"] if named else "",
            "html": f'{recall}<div class="recipe-body">{renderInstructions(lines)}</div>',
        })

    if shown["variants"]:
        variants = "<ul><li>" + "</li><li>".join(str(elem) for elem in shown["variants"]) + "</li></ul>"
        sections.append({"id": "variations", "title": text["variations"], "html": f'<div class="recipe-body">{variants}</div>'})

    # Nutrition, tips and comments
    def nutritionRow(name, serving, total, unit, extra=""):
        return (
            f'<div class="recipe-nutrition__row{extra}"><span>{name}</span><span>'
            f'<span class="recipe-nutrition__value" data-serving="{serving}" data-total="{total}">{serving}</span>{unit}</span></div>'
        )

    main_nutrients = ["Calories", "Fat", "Carbohydrates", "Sugar", "Protein"]
    rows = ""
    for nutrient in main_nutrients:
        total = sum(nutrition[nutrient].values)
        extra = {"Calories": " recipe-nutrition__row--main", "Sugar": " recipe-nutrition__row--sub"}.get(nutrient, "")
        rows += nutritionRow(nutrient, int(total/recipe["portions"]), int(total), " kcal" if nutrient == "Calories" else " g", extra)
    for nutrient in [elem for elem in nutrient_columns if elem not in main_nutrients]:
        total = int(sum(nutrition[nutrient].values)/DRI[nutrient]*100)
        value = int(sum(nutrition[nutrient].values)/DRI[nutrient]/recipe["portions"]*100)
        if value < 5: continue
        rows += nutritionRow(nutrientNames[nutrient], value, total, "% DV")
    nutrition_card = (
        '<div class="recipe-nutrition"><div class="recipe-nutrition__head">'
        '<button type="button" class="recipe-nutrition__toggle" title="Switch between per serving and whole recipe">Per serving</button>'
        f'</div>{rows}</div>'
    )
    tips = "".join(
        f"<h3>{kind} tip</h3><p>{tip}</p>"
        for kind in ("culinary", "serving") for tip in shown["tips"][kind]
    )
    tips_card = f'<div class="recipe-tips">{tips}</div>' if tips else ""
    sections.append({
        "id": "nutrition",
        "title": text["nutritionTips" if tips else "nutrition"],
        "html": f'<div class="recipe-body recipe-end">{nutrition_card}{tips_card}</div>'
                f'<div class="recipe-comments" role="region" aria-label="{text["comments"]}"><div id="disqus_thread"></div></div>',
    })

    menu, steps = renderSections(sections, text)
    alternates = "" if len(languages) < 2 else "\n    ".join(
        f'<link rel="alternate" hreflang="{code}" href="https://pabloarbelo.com/pages/recipes/{pageName(stem, code)}.html">'
        for code in languages
    )
    values = {
        "HTMLtopbar": HTMLtopbarReader,
        "topbarTitle": escape(shown["name"]),
        "topbarTime": text["timeTotal"].replace("{t}", total_time),
        "firstStep": "overview",
        "languageMenu": renderLanguageMenu(stem, language, languages),
        "lang": language,
        "name": escape(shown["name"]),
        "description": escape(shown["description"]),
        "openGraphImage": open_graph_image,
        "alternates": alternates,
        "backdrop": backdrop,
        "menu": menu,
        "steps": steps,
        "stepCount": str(len(sections)),
        "favicon": favicon,
        "googleAnalytics": googleAnalytics,
        "rootFolder": "../../",
        **{key: text[key] for key in ("sections", "back", "next", "allRecipes")},
    }
    content = template
    for key, value in values.items():
        content = content.replace("{{" + key + "}}", value)
    return content

# Load each file, edit the template accordingly and save as a new html
index_entries = []
atlas_entries = []
pbar = tqdm(recipes, disable=args.index_only)
skipped = 0
for recipePath in pbar:
    pbar.set_postfix_str(f"Current recipe: {recipePath.stem}, skipped: {skipped}")

    with open(recipePath, "r", encoding="utf-8") as file:
        recipe = json.load(file)

    flags = recipe["flags"]
    index_entries.append({
        "file": recipePath.stem,
        "name": recipe["name"],
        "category": recipe["category"],
        "cuisine": flags["cuisine"],
        "time": flags["prepTime"] if flags["totalTime"] == "Idem" else flags["totalTime"],
        "prepTime": flags["prepTime"],
        "difficulty": flags["difficulty"],
        "finished": flags["finished"],
        "lactoseFree": flags["lactoseFree"],
        "glutenFree": flags["glutenFree"],
        "vegetarian": flags["vegetarian"],
        "vegan": flags["vegan"],
        "origin": recipe["origin"],
        "description": recipe["description"],
        # Last edit of the source JSON, used to surface the newest recipe.
        "modified": datetime.fromtimestamp(recipePath.stat().st_mtime).isoformat(timespec="seconds"),
    })

    # Unfinished recipes stay off the atlas.
    if flags["finished"] and flags.get("originLat") is not None and flags.get("originLon") is not None:
        atlas_entries.append({
            "file": recipePath.stem,
            "name": recipe["name"],
            "cuisine": flags["cuisine"],
            "category": recipe["category"],
            "lat": flags["originLat"],
            "lon": flags["originLon"],
        })

    if args.index_only:
        continue

    # Only regenerate the per-recipe HTML page when the
    # underlying JSON file changed size since last run.
    if should_skip_recipe(recipePath, recipe_cache): 
        skipped += 1
        pbar.set_postfix_str(f"Current recipe: {recipePath.stem}, skipped: {skipped}")
        continue

    languages = recipeLanguages(recipePath)
    for language in languages:
        content = renderRecipe(recipe, recipePath.stem, language, languages)
        with open(f"pages/recipes/{pageName(recipePath.stem, language)}.html", "w", encoding="utf-8") as file:
            file.write("\n".join(line.rstrip() for line in content.split("\n")))

with open("assets/templates/recipes.html", "r", encoding="utf-8") as file:
    content = file.read()

index_data_path = Path("content/recipes-index.json")
index_data_path.write_text(
    json.dumps(index_entries, ensure_ascii=False, indent=2) + "\n",
    encoding="utf-8",
)

# Inject shared layout fragments for the recipes index.
# recipes.html lives directly under pages/, so its
# rootFolder is "./" relative to site root.
rootFolder_index = "../"
content = content.replace("{{HTMLtopbar}}", HTMLtopbar)
content = content.replace("{{favicon}}", favicon)
content = content.replace("{{googleAnalytics}}", googleAnalytics)
content = content.replace("{{rootFolder}}", rootFolder_index)
# Pin data for the globe view, inlined so the atlas needs no extra request.
# "</" is escaped so recipe text can never close the script tag.
atlas_json = json.dumps(atlas_entries, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
content = content.replace("{{atlasData}}", atlas_json)

with open(f"pages/recipes.html", "w", encoding="utf-8") as file:
    file.write(content)

# Persist updated recipe cache at the end
if not args.index_only:
    try:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        with cache_path.open('w', encoding='utf-8') as f:
            json.dump(recipe_cache, f, indent=2)
    except Exception:
        pass
