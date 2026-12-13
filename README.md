# Diffusion Canvas

A vector drawing tool for **diffusion curves** that runs entirely in your browser. Each curve carries color on its left and right sides, and the colors spread smoothly until they meet other curves, so a handful of curves gives soft, painterly shading.

Each side of a curve can be:
- a **color ramp** along the curve;
- a **gradient fill** (linear, radial or angular), placed with two handles on the canvas;
- a **texture** (built-in procedural textures or your own image), positioned and scaled with two handles.

Sides also have an **influence** weight (0 turns a side into a barrier) and **transparency**, which lets curves behind show through.

Rendering is GPU ray tracing with WebGPU, following J. C. Bowers, J. Leahey and R. Wang, *A Ray Tracing Approach to Diffusion Curves*, Computer Graphics Forum 30(4), 2011 ([DOI](https://doi.org/10.1111/j.1467-8659.2011.01994.x)). Each pixel gathers color from the curves it can see along stochastic rays. The image refines progressively and stays sharp at any zoom. Nothing is uploaded: drawings autosave in your browser's local storage, and **Save** downloads a `.dcurves.json` file.

## Running it

It's a static site with no build step. Serve the folder with any static web server. WebGPU needs a secure context, which `localhost` counts as:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

### Hosting on GitHub Pages
Push this folder to a repository, then go to **Settings → Pages → Deploy from a branch → `main` / root**. No build step is needed.

## Browser support
WebGPU is required:
- Chrome or Edge 113+ (Windows, macOS, ChromeOS, Android 12+);
- Safari 26+ (macOS, iOS, iPadOS);
- Firefox 141+ (Windows) and 145+ (Apple Silicon Macs).

Without WebGPU, you can still draw and edit curves, but the colors are not rendered.

## Shortcuts
| Key | Action |
|---|---|
| V / A / P / H | Select / Edit points / Pen / Hand |
| Space (hold) | Pan |
| Enter, Esc | Finish the curve being drawn |
| ⌫ | Delete selected point (Edit points tool) or curve |
| X | Swap left and right sides |
| C | Show or hide curve outlines |
| ⌘/Ctrl Z, ⇧⌘/Ctrl Z | Undo, redo |
| ⌘/Ctrl D | Duplicate curve |
| ⌘/Ctrl S, O, E | Save, open, export PNG |
| ⌘/Ctrl 0, 1 | Fit to window, 100% |
| ⌘/Ctrl + scroll, pinch | Zoom |

## Code map
| File | What it does |
|---|---|
| `js/main.js` | App state, tools, keyboard, files, dialogs |
| `js/inspector.js` | Right panel: document settings and the side, gradient and texture builders |
| `js/overlay.js` | SVG overlay (curves, handles, markers) and hit testing |
| `js/renderer.js` | WebGPU setup, progressive rendering, PNG export |
| `js/shaders.js` | WGSL: grid traversal, side shaders, transparency |
| `js/doc.js` | Document model, Bézier flattening, GPU packing, undo history |
| `js/textures.js` | Procedural texture presets and uploaded images |
| `js/sample.js` | The example drawing |

## License
MIT. See [LICENSE](LICENSE).
