"""Builds the Letterboxd matcher fixture: a TMDB-like search index and 300 Letterboxd-style rows with known TMDB ids.

    python -m bench.build_letterboxd_fixture

Index = the model catalogue's films (TMDB ids, titles, years, popularity, votes) + original titles for foreign films
+ hand-added remakes, same-title films and foreign films. Rows = ~95 hand-written hard cases (remakes, same titles,
original-language titles, off-by-one years, missing years, films that aren't on TMDB at all) + ~205 catalogue films
with realistic perturbations (year ±1, missing year, punctuation/'&' variants, decomposed unicode).
No TMDB key needed and nothing derived from IMDb.
"""

from __future__ import annotations

import json
import random
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "api" / "tests" / "fixtures" / "letterboxd"

# original titles of foreign films that are already in the catalogue (TMDB id → original title)
ORIGINAL = {
    346: "七人の侍",
    129: "千と千尋の神隠し",
    496243: "기생충",
    429: "Il buono, il brutto, il cattivo",
    335: "C'era una volta il West",
    194: "Le Fabuleux Destin d'Amélie Poulain",
    1417: "El laberinto del fauno",
    670: "올드보이",
    128: "もののけ姫",
    8392: "となりのトトロ",
    548: "羅生門",
    18148: "東京物語",
    5156: "Ladri di biciclette",
    439: "La dolce vita",
    147: "Les Quatre Cents Coups",
    269: "À bout de souffle",
    372058: "君の名は。",
    531428: "Portrait de la jeune fille en feu",
    915935: "Anatomie d'une chute",
    3782: "生きる",
    14696: "雨月物語",
    405: "La strada",
    19426: "Le notti di Cabiria",
    11878: "用心棒",
    1628: "Jules et Jim",
    499: "Cléo de 5 à 7",
    266: "Le Mépris",
    1040: "Il Gattopardo",
    5967: "Les Parapluies de Cherbourg",
    16672: "砂の女",
    17295: "La battaglia di Algeri",
    426426: "Roma",
}

# extra index entries: (tmdb id, title, original title, year, popularity, votes)
EXTRA = [
    (27813, "Parasite", "Parasite", 1982, 3.1, 60),
    (87516, "Oldboy", "Oldboy", 2013, 14.0, 2900),
    (31417, "Breathless", "Breathless", 1983, 6.0, 230),
    (884, "Crash", "Crash", 1996, 15.0, 1500),
    (1640, "Crash", "Crash", 2004, 20.0, 4300),
    (1091, "The Thing", "The Thing", 1982, 40.0, 7000),
    (60935, "The Thing", "The Thing", 2011, 25.0, 3000),
    (10785, "The Thing from Another World", "The Thing from Another World", 1951, 7.0, 600),
    (841, "Dune", "Dune", 1984, 30.0, 3000),
    (438631, "Dune", "Dune", 2021, 120.0, 13000),
    (693134, "Dune: Part Two", "Dune: Part Two", 2024, 150.0, 6000),
    (22692, "A Star Is Born", "A Star Is Born", 1937, 4.0, 120),
    (3111, "A Star Is Born", "A Star Is Born", 1954, 7.0, 300),
    (25858, "A Star Is Born", "A Star Is Born", 1976, 6.5, 280),
    (332562, "A Star Is Born", "A Star Is Born", 2018, 45.0, 12000),
    (299, "Ocean's Eleven", "Ocean's Eleven", 1960, 9.0, 600),
    (161, "Ocean's Eleven", "Ocean's Eleven", 2001, 50.0, 12000),
    (539, "Psycho", "Psycho", 1960, 35.0, 10000),
    (11252, "Psycho", "Psycho", 1998, 9.0, 1100),
    (877, "Scarface", "Scarface", 1932, 8.0, 500),
    (111, "Scarface", "Scarface", 1983, 60.0, 11000),
    (17529, "True Grit", "True Grit", 1969, 12.0, 900),
    (44264, "True Grit", "True Grit", 2010, 30.0, 5000),
    (9587, "Little Women", "Little Women", 1994, 20.0, 2400),
    (331482, "Little Women", "Little Women", 2019, 35.0, 8000),
    (1725, "West Side Story", "West Side Story", 1961, 18.0, 2200),
    (511809, "West Side Story", "West Side Story", 2021, 22.0, 2500),
    (11906, "Suspiria", "Suspiria", 1977, 20.0, 2400),
    (361292, "Suspiria", "Suspiria", 2018, 17.0, 2100),
    (948, "Halloween", "Halloween", 1978, 45.0, 6000),
    (2082, "Halloween", "Halloween", 2007, 20.0, 2600),
    (424139, "Halloween", "Halloween", 2018, 35.0, 4800),
    (244, "King Kong", "King Kong", 1933, 15.0, 1500),
    (10730, "King Kong", "King Kong", 1976, 12.0, 900),
    (254, "King Kong", "King Kong", 2005, 40.0, 7500),
    (11349, "Cape Fear", "Cape Fear", 1962, 11.0, 800),
    (1598, "Cape Fear", "Cape Fear", 1991, 25.0, 3300),
    (11815, "The Fly", "The Fly", 1958, 9.0, 700),
    (9426, "The Fly", "The Fly", 1986, 30.0, 4500),
    (10234, "Funny Games", "Funny Games", 1997, 14.0, 1900),
    (8461, "Funny Games", "Funny Games", 2007, 16.0, 2500),
    (593, "Solaris", "Солярис", 1972, 14.0, 1700),
    (2103, "Solaris", "Solaris", 2002, 13.0, 1600),
    (12172, "Insomnia", "Insomnia", 1997, 5.0, 300),
    (320, "Insomnia", "Insomnia", 2002, 25.0, 4700),
    (13310, "Let the Right One In", "Låt den rätte komma in", 2008, 18.0, 3200),
    (41402, "Let Me In", "Let Me In", 2010, 14.0, 2300),
    (10775, "Infernal Affairs", "無間道", 2002, 18.0, 2000),
    (1422, "The Departed", "The Departed", 2006, 60.0, 15000),
    (204, "The Wages of Fear", "Le Salaire de la peur", 1953, 10.0, 800),
    (38985, "Sorcerer", "Sorcerer", 1977, 9.0, 600),
    (505192, "Shoplifters", "万引き家族", 2018, 18.0, 2700),
    (758866, "Drive My Car", "ドライブ・マイ・カー", 2021, 15.0, 1400),
    (491584, "Burning", "버닝", 2018, 16.0, 2100),
    (290098, "The Handmaiden", "아가씨", 2016, 30.0, 4500),
    (11423, "Memories of Murder", "살인의 추억", 2003, 20.0, 3000),
    (396535, "Train to Busan", "부산행", 2016, 40.0, 7500),
    (11216, "Cinema Paradiso", "Nuovo Cinema Paradiso", 1988, 30.0, 4300),
    (637, "Life Is Beautiful", "La vita è bella", 1997, 45.0, 12000),
    (598, "City of God", "Cidade de Deus", 2002, 40.0, 7000),
    (582, "The Lives of Others", "Das Leben der Anderen", 2006, 25.0, 4000),
    (613, "Downfall", "Der Untergang", 2004, 30.0, 4300),
    (104, "Run Lola Run", "Lola rennt", 1998, 15.0, 2000),
    (55, "Amores Perros", "Amores perros", 2000, 14.0, 2700),
    (1391, "Y Tu Mamá También", "Y tu mamá también", 2001, 15.0, 2200),
    (77338, "The Intouchables", "Intouchables", 2011, 50.0, 16000),
    (60243, "A Separation", "جدایی نادر از سیمین", 2011, 14.0, 2000),
    (614, "Wild Strawberries", "Smultronstället", 1957, 10.0, 900),
    (490, "The Seventh Seal", "Det sjunde inseglet", 1957, 14.0, 1900),
    (25237, "Come and See", "Иди и смотри", 1985, 18.0, 1600),
    (11645, "Ran", "乱", 1985, 15.0, 1500),
    (149, "Akira", "AKIRA", 1988, 35.0, 4000),
    (986280, "Fallen Leaves", "Kuolleet lehdet", 2023, 9.0, 500),
    (467244, "The Zone of Interest", "The Zone of Interest", 2023, 25.0, 2000),
    (13964, "Heat", "Heat", 1986, 5.0, 150),
    (949, "Heat", "Heat", 1995, 50.0, 7500),
    (348, "Alien", "Alien", 1979, 60.0, 15000),
    (679, "Aliens", "Aliens", 1986, 50.0, 10000),
    (8077, "Alien³", "Alien³", 1992, 30.0, 5300),
    (8078, "Alien Resurrection", "Alien Resurrection", 1997, 25.0, 4400),
]

# hand-written Letterboxd rows: (Name, Year, true TMDB id or None when the film isn't on TMDB)
HARD = [
    ("Parasite", 2019, 496243),
    ("Parasite", 1982, 27813),
    ("Oldboy", 2003, 670),
    ("Oldboy", 2013, 87516),
    ("Breathless", 1960, 269),
    ("Breathless", 1983, 31417),
    ("Crash", 2004, 1640),
    ("Crash", 1996, 884),
    ("The Thing", 1982, 1091),
    ("The Thing", 2011, 60935),
    ("The Thing from Another World", 1951, 10785),
    ("Dune", 2021, 438631),
    ("Dune", 1984, 841),
    ("Dune: Part Two", 2024, 693134),
    ("A Star Is Born", 2018, 332562),
    ("A Star Is Born", 1954, 3111),
    ("A Star Is Born", 1937, 22692),
    ("Ocean's Eleven", 1960, 299),
    ("Ocean's Eleven", 2001, 161),
    ("Psycho", 1960, 539),
    ("Psycho", 1998, 11252),
    ("Scarface", 1932, 877),
    ("Scarface", 1983, 111),
    ("True Grit", 1969, 17529),
    ("True Grit", 2010, 44264),
    ("Little Women", 2019, 331482),
    ("Little Women", 1994, 9587),
    ("West Side Story", 2021, 511809),
    ("West Side Story", 1961, 1725),
    ("Suspiria", 1977, 11906),
    ("Suspiria", 2018, 361292),
    ("Halloween", 1978, 948),
    ("Halloween", 2018, 424139),
    ("King Kong", 1976, 10730),
    ("King Kong", 2005, 254),
    ("Cape Fear", 1962, 11349),
    ("The Fly", 1986, 9426),
    ("The Fly", 1958, 11815),
    ("Funny Games", 2007, 8461),
    ("Funny Games", 1997, 10234),
    ("Solaris", 1972, 593),
    ("Solaris", 2002, 2103),
    ("Insomnia", 1997, 12172),
    ("Insomnia", 2002, 320),
    ("Let the Right One In", 2008, 13310),
    ("Let Me In", 2010, 41402),
    ("Infernal Affairs", 2002, 10775),
    ("The Wages of Fear", 1953, 204),
    ("Heat", 1995, 949),
    ("Heat", 1986, 13964),
    ("Alien", 1979, 348),
    ("Aliens", 1986, 679),
    ("Alien³", 1992, 8077),
    # original-language titles (users with Letterboxd's "original titles" setting)
    ("Låt den rätte komma in", 2008, 13310),
    ("Nuovo Cinema Paradiso", 1988, 11216),
    ("La vita è bella", 1997, 637),
    ("Cidade de Deus", 2002, 598),
    ("Das Leben der Anderen", 2006, 582),
    ("Der Untergang", 2004, 613),
    ("Lola rennt", 1998, 104),
    ("Smultronstället", 1957, 614),
    ("Det sjunde inseglet", 1957, 490),
    ("Иди и смотри", 1985, 25237),
    ("千と千尋の神隠し", 2001, 129),
    ("기생충", 2019, 496243),
    ("Le Fabuleux Destin d'Amélie Poulain", 2001, 194),
    ("El laberinto del fauno", 2006, 1417),
    ("Les Quatre Cents Coups", 1959, 147),
    ("À bout de souffle", 1960, 269),
    ("Intouchables", 2011, 77338),
    ("Le Salaire de la peur", 1953, 204),
    ("Kuolleet lehdet", 2023, 986280),
    # festival year vs release year
    ("Drive My Car", 2022, 758866),
    ("Burning", 2019, 491584),
    ("Shoplifters", 2019, 505192),
    ("The Zone of Interest", 2024, 467244),
    ("Fallen Leaves", 2024, 986280),
    # missing years: unique titles should still match; remakes must go to review (truth = the best-known one)
    ("The Handmaiden", None, 290098),
    ("Memories of Murder", None, 11423),
    ("Train to Busan", None, 396535),
    ("Come and See", None, 25237),
    ("Halloween", None, 948),
    ("Scarface", None, 111),
    # spelling variants
    ("Amores Perros", 2000, 55),
    ("Y Tu Mama Tambien", 2001, 1391),
    ("A Separation", 2011, 60243),
    ("Ran", 1985, 11645),
    ("AKIRA", 1988, 149),
    ("Wild Strawberries", 1957, 614),
    # not on TMDB at all (home videos, fan edits, obscure shorts)
    ("Parasite Island", 2021, None),
    ("Dune Messiah Fan Edit", 2022, None),
    ("The Godfather Rehearsal Tapes", 2020, None),
    ("My Cousin's Wedding", 2015, None),
    ("Alien Abduction Diaries", 2019, None),
    ("Untitled Short Film", None, None),
    ("Heat Wave in Ahmedabad", 2024, None),
    ("Scarface: The Musical", 2023, None),
]


def variants(rng: random.Random, f: dict) -> tuple[str, int | None]:
    name, year = f["t"], f["y"]
    r = rng.random()
    if r < 0.10:
        return name, year + rng.choice([-1, 1])
    if r < 0.17:
        return name, None
    if r < 0.25:
        v = name.replace("&", "and") if "&" in name else name.replace(":", "").replace("'", "’").replace(",", "")
        return (v.lower() if rng.random() < 0.3 else v), year
    if r < 0.30:
        return unicodedata.normalize("NFD", name), year
    return name, year


def main() -> None:
    cat = json.loads((ROOT / "model" / "fixtures" / "catalog.json").read_text(encoding="utf-8"))
    films = [c for c in cat if c["k"] == "movie" and c.get("tm") and c.get("y")]
    index: dict[int, dict] = {}
    for c in films:
        index[c["tm"]] = {
            "id": c["tm"],
            "title": c["t"],
            "original_title": ORIGINAL.get(c["tm"], c["t"]),
            "release_date": f"{c['y']}-06-01",
            "popularity": c.get("pop", 1.0),
            "vote_count": c.get("vc", 0),
        }
    for tid, t, o, y, pop, vc in EXTRA:
        e = index.setdefault(
            tid,
            {
                "id": tid,
                "title": t,
                "original_title": o,
                "release_date": f"{y}-06-01",
                "popularity": pop,
                "vote_count": vc,
            },
        )
        if o != t:
            e["original_title"] = o

    rows = [{"Name": n, "Year": y, "truth": t, "kind": "hard"} for n, y, t in HARD]
    rng = random.Random(7)
    hard_ids = {t for _, _, t in HARD if t}
    pool = [f for f in films if f["tm"] not in hard_ids]
    rng.shuffle(pool)
    for f in pool[: 300 - len(rows)]:
        n, y = variants(rng, f)
        rows.append({"Name": n, "Year": y, "truth": f["tm"], "kind": "catalogue"})
    for r in rows:
        assert r["truth"] is None or r["truth"] in index, r

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "index.json").write_text(
        json.dumps(sorted(index.values(), key=lambda e: e["id"]), ensure_ascii=False), encoding="utf-8"
    )
    (OUT / "films.json").write_text(json.dumps(rows, ensure_ascii=False, indent=0), encoding="utf-8")
    print(f"index {len(index)} films, {len(rows)} rows ({len(HARD)} hard)")


if __name__ == "__main__":
    main()
