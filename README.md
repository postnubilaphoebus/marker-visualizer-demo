# Zebrafish Evidence Atlas

A static GitHub Pages site for reviewing zebrafish marker expression from the finished literature run. Browse by marker, anatomical site or paper, then open the excerpt and publication citation for an individual observation.

## Preview

Open `docs/index.html` in a browser. The browser loads indexes and evidence as you use them. You can also serve the site locally with `python -m http.server 8766 --bind 127.0.0.1 --directory docs`.

## Publish on GitHub Pages

1. Unzip the package into your repository and commit `docs/`, including `docs/.nojekyll`, along with this README and the exporter in `tools/`.
2. Push the commit to GitHub. Go to **Settings → Pages**, choose **Deploy from a branch**, select your branch and **/docs**, then save.
3. When deployment finishes, open the URL GitHub shows in the Pages settings.

[GitHub Pages publishing guide](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## Snapshot and evidence

The extraction screened 14,535 papers and saved 29,135 candidate findings. This site includes 11,981 positive candidate observations across 326 markers, 2,640 site labels and 2,596 papers. The exporter filters for named brain or retinal sites and deduplicates exact claims. It preserves the author's anatomical wording alongside an atlas label where the spelling or a documented exact alias matches. The headings and site lists organize the evidence for browsing.

The run ended with 539 unresolved requests. The site labels observations as model-reported candidates. Open the excerpt, age, assay and cohort details to review the claim against its source. Character offsets, when present, are Unicode indices in the normalized source text used for extraction.

The Pages directory contains a compact snapshot with short source excerpts and references. The full-text collection, raw responses and budget ledger remain in the extraction work directory.

## Refresh the snapshot

Build the static files from a later run's findings and summary.

```bash
python tools/export_pages.py --findings path/to/findings.jsonl --summary path/to/summary.json
```

Commit the regenerated `docs/data/` directory after checking the new snapshot.

The browsing layout is inspired by [Semeiron](https://postnubilaphoebus.github.io/Semeiron/).
