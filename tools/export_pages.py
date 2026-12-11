"""Build the static, brain/retina-scoped snapshot from a Flash findings export."""

import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re
from shutil import copyfileobj
from tempfile import NamedTemporaryFile, TemporaryDirectory
import unicodedata


HERE = Path(__file__).resolve().parent
QUOTE_LIMIT = 300
SAFE_ID = re.compile(r"[a-z0-9][a-z0-9_-]*")
PASSAGE_ID = re.compile(r"[A-Za-z][A-Za-z0-9_-]{0,34}")
SOURCE_ID = re.compile(r"(?:pmid:[0-9]+|europepmc:[A-Za-z]+:[A-Za-z0-9_-]+)")
CONTACT_OR_PATH = re.compile(
    r"[\w.!#$%&'*+/=?^{}|~-]+@[\w.-]+\.[A-Za-z]{2,}"
    r"|(?<![\w/])[A-Za-z]:[\\/]|file://|(?<![\w/])/(?:home|Users|mnt|ptmp|scratch|tmp)/",
    flags=re.IGNORECASE,
)

# Preserve the previously reviewed normalization. The extra scope checks below
# select named neural and retinal sites for the public brain-browsing snapshot.
RETINAL_SECTION = re.compile(r"(?:transverse )?(?:\d+(?:\.\d+)? ?dpf )?retinal sections?\.?")
NEURAL_SITE = re.compile(
    r"\b(?:brains?|central nervous system|forebrain|midbrain|hindbrain|"
    r"retina[a-z]*|eyes?|eye field|optic (?:nerve|tract|chiasm|cup|vesicle|stalk)|"
    r"ciliary marginal zone|(?:inner|outer) (?:nuclear|plexiform) layer|ganglion cell layer|"
    r"pallium|subpallium|(?:di|tel|mes|met|rhomb)encephal[a-z]+|"
    r"hypothalam[a-z]+|(?:pre)?thalam[a-z]+|"
    r"(?:pre)?tect[a-z]+|tegment[a-z]+|cerebell[a-z]+|"
    r"rhombic lips?|rhombomeres?|(?:sub)?habenul[a-z]+|"
    r"epiphys[a-z]+|pineal (?:gland|complex)|hypophys[a-z]+|pituitar[a-z]+|"
    r"posterior tuberculum|locus coeruleus|medulla oblongata|"
    r"olfactory bulb|preoptic (?:region|area|nucleus)|"
    r"spinal cords?|neural (?:tube|plate|retina)|"
    r"(?:floor|roof) plate|neuroepitheli[a-z]+|ventricular zone|central canal)\b"
)
RETINAL_ABBREVIATIONS = frozenset({"cmz", "gcl", "inl", "ipl", "onl", "opl", "rpe"})
RETINAL_CONTEXT = re.compile(r"\b(?:retina[a-z]*|ciliary marginal zone|optic cup)\b")
NON_NEURAL_QUALIFIER = re.compile(
    r"\b(?:blood vessels?|vasculature|endotheli[a-z]+|"
    r"eye muscles?|extraocular muscles?|skin|pronephric ducts?|"
    r"heart|pancreas|liver|intestine|somites?|notochord|swim bladder)\b"
)


def normalize(text):
    return " ".join(unicodedata.normalize("NFC", text).casefold().split())


def str_value(value):
    return value.strip() if isinstance(value, str) else ""


def safe_public_text(value, max_length):
    text = str_value(value)
    if not text or len(text) > max_length or CONTACT_OR_PATH.search(text):
        return None
    return text


def load_json(path):
    with path.open(encoding="utf-8-sig") as file:
        return json.load(file)


def compact_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def safe_js_json(value):
    return (compact_json(value).replace("<", "\\u003c").replace(">", "\\u003e")
            .replace("\u2028", "\\u2028").replace("\u2029", "\\u2029"))


def hashed_id(prefix, payload):
    return prefix + sha256(compact_json(payload).encode("utf-8")).hexdigest()[:20]


def atlas_aliases(path):
    aliases = defaultdict(dict)
    for row in load_json(path)["regions"]:
        key, name = str(row["region_id"]), row["region_name"]
        aliases[normalize(name)][key] = name
        for alias in row["aliases"]:
            if alias["relation"] == "exact":
                aliases[normalize(alias["text"])][key] = name
    return {
        label: next(iter(matches.items()))
        for label, matches in aliases.items() if len(matches) == 1
    }


def evidence_context(row):
    quotes = (row.get("evidence") or {}).values()
    return normalize(" ".join(
        str_value(item.get("quote")) for item in quotes if isinstance(item, dict)
    ))


def region_for(row, anatomy, aliases):
    key, label = normalize(anatomy), anatomy
    if RETINAL_SECTION.fullmatch(key):
        key = label = "retina"
    exact = aliases.get(key)
    context = None
    if exact:
        atlas_id, name = exact
        # A bare short label such as "SO" needs its expanded name locally.
        short = re.fullmatch(r"[a-z0-9]{1,4}", key)
        if short:
            context = evidence_context(row)
            expanded = normalize(re.sub(r"\s*\([^)]*\)$", "", name))
            exact = expanded in context
        if exact:
            return {"id": "z" + atlas_id, "name": name, "group": "mapZebrain", "atlasId": atlas_id}

    # Keep unmatched named source locations as text. Never assign coordinates to
    # a structure inferred from a substring or silently split joint sites.
    if NON_NEURAL_QUALIFIER.search(key):
        return None
    has_site = NEURAL_SITE.search(key) is not None
    if key in RETINAL_ABBREVIATIONS:
        has_site = RETINAL_CONTEXT.search(context or evidence_context(row)) is not None
    if not has_site:
        return None
    return {"id": hashed_id("s", key), "name": label, "group": "Reported location", "atlasId": None}


def make_paper(row):
    source_id = str_value(row.get("source_id"))
    if not SOURCE_ID.fullmatch(source_id):
        return None
    title = safe_public_text(row.get("title"), 500)
    if not title:
        return None
    pmid = str_value(row.get("pmid"))
    if not re.fullmatch(r"\d{1,12}", pmid, re.ASCII):
        pmid = None
    doi = safe_public_text(row.get("doi"), 200)
    if doi and not re.fullmatch(r"10\.\d{4,9}/\S+", doi):
        doi = None
    return {
        "id": "p" + pmid if pmid else hashed_id("p", source_id),
        "title": title, "doi": doi, "pmid": pmid, "sourceId": source_id,
        "label": f"PMID {pmid}" if pmid else (f"DOI {doi}" if doi else source_id),
    }


def make_marker(row, registry):
    raw = str_value(row.get("marker_id"))
    if not re.fullmatch(r"\d{1,12}", raw, re.ASCII):
        return None
    name = safe_public_text(row.get("marker"), 180)
    if not name:
        return None
    entry = registry.get(raw, {})
    aliases = (
        alias for alias in entry.get("aliases", ())
        if safe_public_text(alias, 180) and normalize(alias) != normalize(name)
    )
    return {"id": "m" + raw, "name": name, "aliases": list(dict.fromkeys(aliases))}


def bounded_quote(row):
    passage = (row.get("evidence") or {}).get("observation")
    if not isinstance(passage, dict):
        return "missing_passage", None
    quote = passage.get("quote")
    start, end = passage.get("start"), passage.get("end")
    passage_id = str_value(passage.get("passage_id"))
    if (
        not isinstance(quote, str) or not quote.strip() or not PASSAGE_ID.fullmatch(passage_id)
        or type(start) is not int or type(end) is not int or start < 0 or end - start != len(quote)
    ):
        return "invalid_passage_locator", None
    if CONTACT_OR_PATH.search(quote):
        return "private_passage", None
    if len(quote) <= QUOTE_LIMIT:
        return None, (quote, passage_id, start, end)

    # Clip the source string itself, keeping its exact character range.
    anchors = [
        match.start() for label in (row.get("anatomy"), row.get("marker"))
        if str_value(label) and (match := re.search(re.escape(label), quote, re.IGNORECASE))
    ]
    first = max(0, min((min(anchors) if anchors else 0) - 70, len(quote) - QUOTE_LIMIT))
    last = first + QUOTE_LIMIT
    if first and not quote[first - 1].isspace() and not quote[first].isspace():
        next_space = re.search(r"\s", quote[first:last])
        if next_space and next_space.start() < 30:
            first += next_space.start() + 1
    if last < len(quote) and not quote[last - 1].isspace() and not quote[last].isspace():
        spaces = list(re.finditer(r"\s", quote[max(first, last - 30):last]))
        if spaces:
            last = max(first, last - 30) + spaces[-1].start()
    excerpt = quote[first:last]
    left = len(excerpt) - len(excerpt.lstrip())
    right = len(excerpt) - len(excerpt.rstrip())
    return None, (excerpt.strip(), passage_id, start + first + left, start + last - right)


def collect(findings, aliases, registry):
    excluded = Counter()
    seen = set()
    grouped = defaultdict(lambda: defaultdict(list))
    papers = {}
    markers = {}
    regions = {}
    input_count = 0
    with findings.open(encoding="utf-8-sig") as stream:
        for line in stream:
            if not line.strip():
                continue
            row = json.loads(line)
            input_count += 1
            if row.get("detection") not in {"present", "detected"}:
                excluded["notPositive"] += 1
                continue
            anatomy = safe_public_text(row.get("anatomy"), 250)
            region = region_for(row, anatomy, aliases) if anatomy else None
            if not region:
                excluded["outsideNamedBrainRetinalScope"] += 1
                continue
            paper = make_paper(row)
            marker = make_marker(row, registry)
            if not paper or not marker:
                excluded["missingPublicProvenance"] += 1
                continue
            error, detail = bounded_quote(row)
            if error:
                excluded[error] += 1
                continue
            excerpt, passage_id, start, end = detail
            age = safe_public_text(row.get("age"), 100)
            assay = safe_public_text(row.get("assay"), 180)
            cohort = safe_public_text(row.get("cohort"), 50) or "unknown"
            source_quote = row["evidence"]["observation"]
            identity = [
                marker["id"], region["id"], paper["sourceId"], row.get("text_sha256"),
                normalize(age or ""), normalize(assay or ""), cohort, row.get("intensity"),
                source_quote["start"], source_quote["end"], source_quote["quote"],
            ]
            id = hashed_id("o", identity)
            if id in seen:
                excluded["duplicate"] += 1
                continue
            seen.add(id)
            papers.setdefault(paper["id"], paper)
            markers.setdefault(marker["id"], marker)
            regions.setdefault(region["id"], region)
            observation = {
                "id": id, "paperId": paper["id"], "age": age, "assay": assay, "cohort": cohort,
                "excerpt": excerpt, "passageId": passage_id, "start": start, "end": end, "anatomy": anatomy,
            }
            grouped[marker["id"]][region["id"]].append(observation)

    return grouped, markers, regions, papers, input_count, excluded


def write_script(path, initial, target, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as file:
        file.write(initial + target + " = " + safe_js_json(payload) + ";\n")


def write_snapshot(draft, findings, summary_path, atlas, registry_path):
    summary = load_json(summary_path)
    registry = {str(entry["id"]): entry for entry in load_json(registry_path)["markers"]}
    grouped, markers, regions, papers, source_count, excluded = collect(
        findings, atlas_aliases(atlas), registry,
    )
    if summary["saved_findings"] != source_count:
        raise ValueError(f"Run summary counts {summary['saved_findings']} findings, input has {source_count}")
    region_counts, paper_counts = defaultdict(Counter), defaultdict(Counter)
    count_by_marker = []
    observed = 0
    for marker_id, groups in grouped.items():
        marker_papers = {}
        sites = []
        for region_id, rows in groups.items():
            observations = sorted(rows, key=lambda row: (row["paperId"], row["start"], row["id"]))
            for row in observations:
                paper_id = row["paperId"]
                marker_papers[paper_id] = papers[paper_id]
                paper_counts[paper_id][marker_id] += 1
            region_counts[region_id][marker_id] = len(rows)
            sites.append({**regions[region_id], "count": len(rows), "observations": observations})
        sites.sort(key=lambda site: (-site["count"], site["name"].casefold(), site["id"]))
        count = sum(site["count"] for site in sites)
        observed += count
        count_by_marker.append({
            **markers[marker_id], "count": count, "siteCount": len(sites), "paperCount": len(marker_papers),
        })
        write_script(
            draft / "markers" / f"{marker_id}.js",
            "window.ZF_SHARDS ||= {};\n",
            f"window.ZF_SHARDS[{safe_js_json(marker_id)}]",
            {"sites": sites, "papers": marker_papers},
        )

    def index(rows, counts):
        output = []
        for id, row in rows.items():
            links = sorted(counts[id].items(), key=lambda pair: (-pair[1], pair[0]))
            output.append({
                **row, "count": sum(value for _, value in links),
                "markers": [{"id": marker, "count": value} for marker, value in links],
            })
        return sorted(output, key=lambda row: (-row["count"], row["id"]))

    snapshot = {
        "papersScreened": summary["papers_screened"], "papersSkipped": summary["papers_skipped"],
        "requestsUnresolved": summary["unresolved_requests"], "sourceFindings": source_count,
        "observations": observed, "papers": len(papers), "markers": len(markers), "regions": len(regions),
        "recordType": "model-reported candidate",
        "exclusions": dict(sorted(excluded.items())),
    }
    assert observed + sum(excluded.values()) == source_count
    count_by_marker.sort(key=lambda row: (-row["count"], row["name"].casefold(), row["id"]))
    # Start with the same checked retinal observation as the small prototype, when present.
    example = next((
        (marker_id, region_id, row["id"]) for marker_id, sites in grouped.items() if markers[marker_id]["name"].casefold() == "gad2"
        for region_id, rows in sites.items() if regions[region_id]["name"].casefold() == "central retina"
        for row in rows if row.get("age") == "5 dpf" and "gad2+" in row["excerpt"].casefold()
    ), None)
    if example:
        first = next(i for i, marker in enumerate(count_by_marker) if marker["id"] == example[0])
        count_by_marker.insert(0, count_by_marker.pop(first))
    catalog = {
        "version": 1, "snapshot": snapshot, "markers": count_by_marker,
        "defaultMarker": count_by_marker[0]["id"] if count_by_marker else None,
        "defaultRegion": example[1] if example else None,
        "defaultObservation": example[2] if example else None,
    }
    write_script(draft / "catalog.js", "", "window.ZF_CATALOG", catalog)
    indexes = "window.ZF_INDEXES ||= {};\n"
    write_script(draft / "regions.js", indexes, "window.ZF_INDEXES.regions", index(regions, region_counts))
    write_script(draft / "papers.js", indexes, "window.ZF_INDEXES.papers", index(papers, paper_counts))
    return snapshot


def promote(path, destination):
    """Copy through a sibling file so the destination inherits its parent ACL."""
    temporary = None
    try:
        with NamedTemporaryFile(mode="wb", dir=destination.parent, delete=False) as target:
            temporary = Path(target.name)
            with path.open("rb") as source:
                copyfileobj(source, target)
        temporary.replace(destination)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def publish(draft, output):
    output.mkdir(parents=True, exist_ok=True)
    shards = output / "markers"
    shards.mkdir(exist_ok=True)
    expected = set()
    for path in (draft / "markers").glob("*.js"):
        if not SAFE_ID.fullmatch(path.stem):
            raise ValueError(f"Unsafe generated marker name: {path.name}")
        expected.add(path.name)
        promote(path, shards / path.name)
    for path in shards.glob("m[0-9]*.js"):
        if path.name not in expected and re.fullmatch(r"m[0-9]+", path.stem):
            path.unlink()
    for name in ("regions.js", "papers.js", "catalog.js"):
        promote(draft / name, output / name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--findings", type=Path, required=True)
    parser.add_argument("--summary", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=HERE.parent / "docs" / "data")
    parser.add_argument("--atlas-catalog", type=Path, default=HERE / "atlas_catalog.json")
    parser.add_argument("--marker-registry", type=Path, default=HERE / "marker_registry.json")
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output.parent) as temp:
        draft = Path(temp)
        snapshot = write_snapshot(draft, args.findings, args.summary, args.atlas_catalog, args.marker_registry)
        publish(draft, args.output)
    print(json.dumps(snapshot, ensure_ascii=True, indent=2))


if __name__ == "__main__":
    main()
