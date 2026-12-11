# Knowledge Portfolio

Static study notes by Soumya Ranjan Panda. The site is plain HTML, CSS, JavaScript, and SVG images. It does not use a framework, a package manager, or a CDN.

The home page has ten topic cards:

- Architect Design Patterns
- System Design
- Business Domain Knowledge
- Cloud Fundamental
- Kubernetes
- AI / ML
- Microservices
- DevOps
- Case Study
- Learning Path

Each card opens a topic overview. Every subtopic is a separate HTML file and is linked from the left-hand navigation.

The Architecture library contains 300 generated HTML essays sourced from the Eidos MDX collection: 100 Basic, 100 Intermediate, and 100 Advanced. Additional essays live in `content/architecture/` and are merged into the same library.

The Business Domain Knowledge library uses the same left-hand topic panel as Architecture. It has four domains — Telecom, Healthcare, Insurance, and Finance — with eight individual HTML pages in each domain (32 essays). The editable source is `content/business-domain/`.

The complete text table of all 300 architecture topics is available at
`content/architecture-topics.md`, with each row linked to its generated HTML page.

The header includes five static tools, each a self-contained HTML/CSS/JavaScript page with no new libraries:

- **Blueprint Designer** (`site/blueprint/`) — architecture diagrams with the 1,698-icon library
- **Whiteboard** (`site/whiteboard/`) — freehand sketches, shapes, arrows, text, and sticky notes
- **Order Tree** (`site/product-order-tree/`) — TMF product order trees from JSON, with item and product relationships
- **Mind Map** (`site/mindmap/`) — idea trees with child/sibling nodes, collapse, and auto-layout
- **Markdown Viewer** (`site/markdown-viewer/`) — split-screen Markdown editor and read-only preview with draggable resizing and collapse/expand views

Whiteboard and Mind Map autosave in the browser and export PNG or JSON. Icon source terms for Blueprint Designer are in `site/blueprint/NOTICES.md`.

Published site: https://search4soumya.github.io/knowledge-portfolio/

## Preview locally

From the `site` directory:

```powershell
python -m http.server 8765
```

Open http://127.0.0.1:8765/

## Regenerate the Architecture library

After adding or editing MDX in `Eidos-Design-Pattern/src/content/topics`, run:

```powershell
cd C:\Users\spanda\Projects\knowledge-portfolio
python scripts\generate_architecture_pages.py --source C:\Users\spanda\Projects\Eidos-Design-Pattern\src\content\topics
```

The command also keeps the architecture page set current. Regenerate
`content/architecture-topics.md` from the same source when topic metadata or
titles change.

This rewrites `site/architecture/index.html` and all files under:

- `site/architecture/basic/`
- `site/architecture/intermediate/`
- `site/architecture/advanced/`

The generator includes only published MDX files and currently expects all 300 Eidos essays, then merges local extras from `content/architecture/`. If that MDX tree is not on disk, apply extras onto the existing HTML instead:

```powershell
python scripts\apply_architecture_extras.py
```

## Regenerate the Business Domain library

After adding or editing markdown in `content/business-domain/`, run:

```powershell
cd C:\Users\spanda\Projects\knowledge-portfolio
python scripts\build_business_domain.py
```

This rewrites `site/business-domain/index.html` and all files under:

- `site/business-domain/telecom/`
- `site/business-domain/healthcare/`
- `site/business-domain/insurance/`
- `site/business-domain/finance/`

The generator currently expects 32 published essays, eight in each domain.

## Edit a non-architecture subtopic

The editable source is `content/manual_topics.json`. Each tile has a title, deck, kicker, and a `sections` array. Each section has:

- `slug` — the HTML filename without `.html`
- `label` — the text in the left navigation
- `html` — the article body

After editing the JSON, regenerate:

```powershell
python scripts\generate_tile_pages.py
```

This writes one overview and one HTML file per subtopic for Cloud, Kubernetes, AI/ML, Microservices, DevOps, Case Study, Learning Path, and System Design.

System Design pages are generated from `scripts/build_system_design.py`. That script writes the 30 case studies into `content/manual_topics.json`, including a blueprint diagram, module explanations, and per-module core concepts. Run it before `generate_tile_pages.py` when those essays change.

Do not edit those generated HTML files directly; the next generator run will replace them.

## Add a home card

1. Add its `<a class="expertise-card">` block to `site/index.html`.
2. Add its source and generator configuration, or create a folder containing `index.html` and separate subtopic HTML files.
3. Link every subtopic from the overview's left navigation.
4. Preview, commit, and push.

Any new HTML file under `site/` is published on the next deploy, even before it is linked. Link it from the home page or from a topic navigation so people can find it.

## Deploy

Pushes to `main` run `.github/workflows/deploy.yml`. The workflow uploads the `site` directory and deploys it to GitHub Pages. You can also run **Deploy website** by hand from the Actions tab.

The site files have no third-party libraries. The workflow uses GitHub's own Pages actions (`actions/checkout`, `actions/upload-pages-artifact`, and `actions/deploy-pages`) because that is how GitHub publishes an Actions-based site.

Keep new pages self-contained. Do not add a script or stylesheet from a CDN.
